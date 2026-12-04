const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { URL } = require('node:url');
const prTrain = require('./pr-train.js');
const transit = require('./transit.js');
const dummyRoutes = require('./dummy-routes.js');
const { createAssistant } = require('./ask-ai.js');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const NDW_PLANNED_WORKS_URL = 'https://opendata.ndw.nu/planningsfeed_wegwerkzaamheden_en_evenementen.xml.gz';
const NDW_MEASUREMENT_GEOJSON_URL = 'https://maps.ndw.nu/api/v1/mst/1539/geojson/pointRecord.geojson';
const DONKEY_GBFS_DISCOVERY_URL = 'https://stables.donkey.bike/api/public/gbfs/3.0/donkey_dordrecht/gbfs.json';
const DRECHTSTEDEN_BOUNDS = { west: 4.54, east: 4.92, south: 51.68, north: 51.90 };
const DRECHTSTEDEN_PLACES = [
  { name: 'Dordrecht', lat: 51.813, lon: 4.669 }, { name: 'Zwijndrecht', lat: 51.817, lon: 4.633 },
  { name: 'Papendrecht', lat: 51.833, lon: 4.688 }, { name: 'Sliedrecht', lat: 51.824, lon: 4.776 },
  { name: 'Alblasserdam', lat: 51.865, lon: 4.662 }, { name: 'Hendrik-Ido-Ambacht', lat: 51.844, lon: 4.639 },
  { name: 'Hardinxveld-Giessendam', lat: 51.829, lon: 4.835 },
];
let roadworksCache = { fetchedAt: 0, items: [] };
let measurementSitesCache = { fetchedAt: 0, items: [] };
let donkeyStationsCache = { fetchedAt: 0, updatedAt: null, stations: [] };
const reverseRoadCache = new Map();
const historicSiteMappings = JSON.parse(fs.readFileSync(path.join(ROOT, 'historical-sites.json'), 'utf8'));
const historicalTrafficProfilesPath = path.join(ROOT, 'historical-traffic-profiles.json');
const historicalTrafficProfiles = fs.existsSync(historicalTrafficProfilesPath)
  ? JSON.parse(fs.readFileSync(historicalTrafficProfilesPath, 'utf8'))
  : { sourceYears: [], sites: {} };

// Drukteforecast (voertuigen per uur) uit forecast/forecast_<periode>.json.
// De periode in de bestandsnaam verandert bij een update, dus we zoeken het nieuwste forecast_*.json.
const FORECAST_DIR = path.join(ROOT, 'forecast');
let demandForecastCache = { file: null, mtimeMs: 0, body: null };

function findDemandForecastFile() {
  if (!fs.existsSync(FORECAST_DIR)) return null;
  const files = fs.readdirSync(FORECAST_DIR).filter((name) => /^forecast_.+\.json$/i.test(name)).sort();
  return files.length ? path.join(FORECAST_DIR, files[files.length - 1]) : null;
}

function getDemandForecast() {
  const file = findDemandForecastFile();
  if (!file) return null;
  const { mtimeMs } = fs.statSync(file);
  if (demandForecastCache.file === file && demandForecastCache.mtimeMs === mtimeMs) return demandForecastCache.body;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sites = {};
  for (const row of raw.forecast || []) {
    const site = sites[row.id_meetlocatie] || (sites[row.id_meetlocatie] = { name: row.locatie_naam, hours: Array(168).fill(null) });
    const day = Number(row.dag);
    const hour = Number(row.uur);
    if (!(day >= 0 && day < 7 && hour >= 0 && hour < 24)) continue;
    // Compact: [voorspelling, laag_p10, hoog_p90, drukte_index, aantal_waarnemingen]
    site.hours[day * 24 + hour] = [row.voorspelling_voertuigen_per_uur, row.laag_p10, row.hoog_p90, row.drukte_index, row.aantal_waarnemingen];
  }
  const body = { file: path.basename(file), meta: raw.meta || {}, sites };
  demandForecastCache = { file, mtimeMs, body };
  return body;
}

// --------------------------------------------------------------------------- //
// Data-import (pagina data.html): nieuwe Smart Delta-data uploaden en de forecast
// herberekenen met forecast/smart_delta_forecast.py (ForecastStore in de map forecast/).
// --------------------------------------------------------------------------- //
const { spawn } = require('node:child_process');
const UPLOAD_DIR = path.join(FORECAST_DIR, 'uploads');
const IMPORT_LOG = path.join(FORECAST_DIR, 'imports.json');
const HISTORY_FILE = path.join(FORECAST_DIR, 'history_hourly.csv.gz');
const MAX_UPLOAD_BYTES = 2 * 1024 ** 3;
const ALLOWED_UPLOAD_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
let importJob = null;

function pythonExecutable() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = process.platform === 'win32'
    ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT, '.venv', 'bin', 'python');
  return fs.existsSync(venv) ? venv : 'python';
}

function readImportLog() {
  try { return JSON.parse(fs.readFileSync(IMPORT_LOG, 'utf8')); } catch { return []; }
}

function forecastSummary() {
  const forecast = getDemandForecast();
  const meta = forecast?.meta || {};
  return {
    file: forecast?.file || null,
    generatedAt: meta.gegenereerd_op || null,
    dataFrom: meta.data_van || null,
    dataUntil: meta.data_tot || null,
    locations: meta.aantal_locaties ?? (forecast ? Object.keys(forecast.sites).length : 0),
    hourValues: meta.aantal_uurwaarden ?? null,
    growth: meta.trendcorrectie || null,
  };
}

function publicImportJob() {
  if (!importJob) return null;
  const { process: _child, uploadPath: _upload, ...rest } = importJob;
  return { ...rest, log: rest.log.slice(-200) };
}

function importStatus() {
  return {
    job: publicImportJob(),
    forecast: forecastSummary(),
    historyAvailable: fs.existsSync(HISTORY_FILE),
    history: readImportLog().slice(-20).reverse(),
  };
}

function finishImportJob(status, error) {
  if (!importJob || importJob.status === 'done' || importJob.status === 'error') return;
  importJob.status = status;
  importJob.error = error || null;
  importJob.finishedAt = new Date().toISOString();
  importJob.step = status === 'done' ? 'Klaar: de forecast is bijgewerkt.' : 'Import mislukt.';
  importJob.after = status === 'done' ? forecastSummary() : null;
  fs.rm(importJob.uploadPath, { force: true }, () => {});
  const entry = {
    at: importJob.startedAt, finishedAt: importJob.finishedAt, file: importJob.fileName, sizeBytes: importJob.sizeBytes,
    status, error: importJob.error, ingest: importJob.ingest, before: importJob.before, after: importJob.after,
  };
  fs.writeFileSync(IMPORT_LOG, JSON.stringify([...readImportLog(), entry], null, 1));
}

function startImportProcess() {
  const job = importJob;
  job.status = 'processing';
  job.step = 'Bestand inlezen…';
  const args = ['-u', path.join(FORECAST_DIR, 'smart_delta_forecast.py'), '--data', FORECAST_DIR, 'update', job.uploadPath];
  const child = spawn(pythonExecutable(), args, { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONWARNINGS: 'ignore' }, windowsHide: true });
  job.process = child;
  const onLine = (line) => {
    if (!line.trim()) return;
    job.log.push(line);
    const sheet = /tabblad (.+?) lezen/.exec(line);
    if (sheet) { job.sheetsRead += 1; job.step = `Tabblad ‘${sheet[1]}’ inlezen (${job.sheetsRead})…`; }
    const info = /'uurwaarden_nieuw_bestand': (\d+), 'uurwaarden_totaal': (\d+), 'toegevoegd': (-?\d+), 'locaties': (\d+), 'periode': \['([^']+)', '([^']+)'\]/.exec(line);
    if (info) {
      job.ingest = { hourValuesInFile: +info[1], hourValuesTotal: +info[2], added: +info[3], locations: +info[4], period: [info[5], info[6]] };
      job.step = 'Forecast herberekenen…';
    }
  };
  const attach = (stream) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      lines.forEach(onLine);
    });
    stream.on('end', () => onLine(buffer));
  };
  attach(child.stdout);
  attach(child.stderr);
  child.on('error', (error) => finishImportJob('error', `Python kon niet worden gestart (${error.message}). Staat de map .venv in het project?`));
  child.on('close', (code) => {
    if (code === 0) return finishImportJob('done');
    const lastError = [...job.log].reverse().find((line) => /Error|Exception/.test(line)) || '';
    const missingColumn = /KeyError: '([^']+)'/.exec(lastError) || /not in index|Usecols do not match columns/.exec(lastError);
    const message = missingColumn
      ? `Het bestand mist ${missingColumn[1] ? `de kolom ‘${missingColumn[1]}’` : 'een vereiste kolom'}. Nodig zijn: id_meetlocatie, start_meetperiode, eind_meetperiode en gem_intensiteit. Er is niets gewijzigd.`
      : lastError.startsWith('ValueError: ')
        ? `${lastError.slice(12)} Er is niets gewijzigd.`
        : lastError || `Het forecastmodel stopte met foutcode ${code}.`;
    finishImportJob('error', message);
  });
}

function handleImportUpload(request, response, requestUrl) {
  if (importJob && (importJob.status === 'uploading' || importJob.status === 'processing')) {
    return sendJson(response, 409, { error: 'Er loopt al een import. Wacht tot die klaar is.' });
  }
  const originalName = path.basename(requestUrl.searchParams.get('name') || '');
  const extension = path.extname(originalName).toLowerCase();
  if (!ALLOWED_UPLOAD_EXT.has(extension)) {
    return sendJson(response, 400, { error: 'Alleen .xlsx-, .xlsm- of .csv-bestanden kunnen worden geïmporteerd.' });
  }
  const declaredSize = Number(request.headers['content-length'] || 0);
  if (declaredSize > MAX_UPLOAD_BYTES) return sendJson(response, 413, { error: 'Het bestand is groter dan 2 GB.' });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const safeName = originalName.replace(/[^\w.\- ]+/g, '_');
  const uploadPath = path.join(UPLOAD_DIR, `${Date.now()}_${safeName}`);
  importJob = {
    id: Date.now().toString(36), status: 'uploading', step: 'Bestand ontvangen…', fileName: originalName, sizeBytes: 0,
    startedAt: new Date().toISOString(), finishedAt: null, sheetsRead: 0, ingest: null, before: forecastSummary(), after: null,
    error: null, log: [], uploadPath,
  };
  const job = importJob;
  const output = fs.createWriteStream(uploadPath);
  let failed = false;
  const fail = (status, message) => {
    if (failed) return;
    failed = true;
    output.destroy();
    fs.rm(uploadPath, { force: true }, () => {});
    importJob = null;
    sendJson(response, status, { error: message });
  };
  request.on('data', (chunk) => {
    job.sizeBytes += chunk.length;
    if (job.sizeBytes > MAX_UPLOAD_BYTES) { request.destroy(); fail(413, 'Het bestand is groter dan 2 GB.'); }
  });
  request.on('aborted', () => fail(400, 'Het uploaden is afgebroken.'));
  output.on('error', (error) => fail(500, `Opslaan van de upload is mislukt: ${error.message}`));
  output.on('finish', () => {
    if (failed) return;
    if (!job.sizeBytes) return fail(400, 'Het bestand is leeg.');
    startImportProcess();
    sendJson(response, 202, importStatus());
  });
  request.pipe(output);
}

// --------------------------------------------------------------------------- //
// Beheerderslogin: één gedeeld wachtwoord, als scrypt-hash in .env (ADMIN_PASSWORD_HASH).
// Instellen met: node set-admin-password.js
// --------------------------------------------------------------------------- //
const crypto = require('node:crypto');
const SESSION_COOKIE = 'rw_admin';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const adminSessions = new Map(); // token -> verloopt-op (ms)
const loginFailures = new Map(); // ip -> { count, lockedUntil }

function adminPasswordHash() {
  return process.env.ADMIN_PASSWORD_HASH || '';
}

function verifyAdminPassword(password) {
  const [scheme, salt, expected] = adminPasswordHash().split('$');
  if (scheme !== 'scrypt' || !salt || !expected || typeof password !== 'string' || !password) return false;
  const expectedBuffer = Buffer.from(expected, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'hex'), expectedBuffer.length);
  return crypto.timingSafeEqual(actual, expectedBuffer);
}

function parseCookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').map((part) => part.trim().split('=')).filter(([key]) => key).map(([key, ...value]) => [key, decodeURIComponent(value.join('='))]));
}

function isAdmin(request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  const expires = token && adminSessions.get(token);
  if (!expires) return false;
  if (expires < Date.now()) { adminSessions.delete(token); return false; }
  return true;
}

function sessionCookie(token, maxAgeSeconds, request) {
  const secure = request.headers['x-forwarded-proto'] === 'https' || request.socket.encrypted ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

// Extra bescherming tegen verzoeken vanaf andere websites: POST moet van dezelfde host komen.
function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === request.headers.host; } catch { return false; }
}

async function handleAdminLogin(request, response) {
  const ip = request.socket.remoteAddress || 'onbekend';
  const record = loginFailures.get(ip) || { count: 0, lockedUntil: 0 };
  if (record.lockedUntil > Date.now()) {
    const minutes = Math.ceil((record.lockedUntil - Date.now()) / 60000);
    return sendJson(response, 429, { error: `Te veel mislukte pogingen. Probeer het over ${minutes} ${minutes === 1 ? 'minuut' : 'minuten'} opnieuw.` });
  }
  if (!adminPasswordHash()) {
    return sendJson(response, 503, { error: 'Er is nog geen beheerderswachtwoord ingesteld. Voer op de server “node set-admin-password.js” uit.' });
  }
  let payload = {};
  try { payload = await readJson(request); } catch { /* ongeldig verzoek telt als fout wachtwoord */ }
  if (!verifyAdminPassword(payload.password)) {
    record.count += 1;
    if (record.count >= LOGIN_MAX_FAILURES) { record.count = 0; record.lockedUntil = Date.now() + LOGIN_LOCK_MS; }
    loginFailures.set(ip, record);
    const left = LOGIN_MAX_FAILURES - record.count;
    return sendJson(response, 401, { error: record.lockedUntil > Date.now()
      ? 'Te veel mislukte pogingen. Inloggen is 15 minuten geblokkeerd.'
      : `Onjuist wachtwoord. Nog ${left} ${left === 1 ? 'poging' : 'pogingen'}.` });
  }
  loginFailures.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, Date.now() + SESSION_TTL_MS);
  response.setHeader('Set-Cookie', sessionCookie(token, SESSION_TTL_MS / 1000, request));
  return sendJson(response, 200, { loggedIn: true });
}

function handleAdminLogout(request, response) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) adminSessions.delete(token);
  response.setHeader('Set-Cookie', sessionCookie('', 0, request));
  return sendJson(response, 200, { loggedIn: false });
}

function readLocalEnvironment() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function getApiKey() {
  return process.env.ORS_API_KEY || '';
}

async function readJson(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error('De routeaanvraag is te groot.');
  }
  return JSON.parse(body || '{}');
}

async function proxyGeocode(response, query) {
  if (!getApiKey()) return sendJson(response, 503, { error: 'Voeg eerst je gratis ORS_API_KEY toe aan .env.' });
  const endpoint = new URL('https://api.heigit.org/pelias/v1/autocomplete');
  endpoint.searchParams.set('text', query);
  endpoint.searchParams.set('boundary.country', 'NL');
  // Voorkeur voor resultaten in en rond de Drechtsteden (centrum ongeveer Dordrecht/Papendrecht).
  endpoint.searchParams.set('focus.point.lat', '51.82');
  endpoint.searchParams.set('focus.point.lon', '4.70');
  endpoint.searchParams.set('size', '5');
  const upstream = await fetch(endpoint, { headers: { Authorization: getApiKey(), Accept: 'application/json' } });
  const result = await upstream.json();
  if (!upstream.ok) return sendJson(response, upstream.status, { error: result.error?.message || result.message || 'Adresdienst is tijdelijk niet beschikbaar.' });
  const features = (result.features || []).map((feature) => {
    const properties = feature.properties || {};
    return {
      label: (properties.label || [properties.name, properties.locality].filter(Boolean).join(', ')).replace(/(, [A-Z]{2})?, (Netherlands|Nederland)$/, ''),
      coordinates: feature.geometry?.coordinates,
    };
  }).filter((feature) => feature.label && Array.isArray(feature.coordinates));
  // HeiGIT/Pelias kent geen Nederlandse postcodes (bijv. "3311 JA" of "3311JA 12"). Vind die niets,
  // dan zoeken we in de PDOK Locatieserver (BAG-adressen, gratis en zonder sleutel).
  if (!features.length) features.push(...await searchPdok(query).catch(() => []));
  sendJson(response, 200, { features });
}

async function pdokQuery(params) {
  const endpoint = new URL('https://api.pdok.nl/bzk/locatieserver/search/v3_1/free');
  endpoint.searchParams.set('rows', '5');
  endpoint.searchParams.set('fl', 'weergavenaam,centroide_ll');
  Object.entries(params).forEach(([key, value]) => endpoint.searchParams.set(key, value));
  const upstream = await fetch(endpoint, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!upstream.ok) return [];
  const docs = (await upstream.json()).response?.docs || [];
  return docs.map((doc) => {
    const match = /POINT\(([-\d.]+) ([-\d.]+)\)/.exec(doc.centroide_ll || '');
    return match ? { label: doc.weergavenaam, coordinates: [Number(match[1]), Number(match[2])] } : null;
  }).filter((feature) => feature?.label);
}

async function searchPdok(query) {
  // Postcode (+ huisnummer en toevoeging) exact opzoeken: "3311 JA", "3311JA 12", "3311 ja 72a".
  const postcode = /^\s*(\d{4})\s*([a-z]{2})\b\s*(\d+)?\s*-?\s*([a-z0-9]{0,4})\s*$/i.exec(query);
  if (!postcode) {
    // Voorkeur voor de Drechtsteden, zoals bij de HeiGIT-zoekopdracht.
    return pdokQuery({ q: query, fq: 'type:(adres OR postcode OR weg OR woonplaats)', lat: '51.82', lon: '4.70' });
  }
  const [, digits, letters, number, suffix] = postcode;
  const code = `postcode:${digits}${letters.toUpperCase()}`;
  if (number) {
    const extra = suffix ? ` AND (huisletter:${suffix.toUpperCase()} OR huisnummertoevoeging:${suffix})` : '';
    const addresses = await pdokQuery({ q: `${code} AND huisnummer:${number}${extra}`, fq: 'type:adres', sort: 'huisletter asc, huisnummertoevoeging asc' });
    if (addresses.length) return addresses;
  }
  // Huisnummer bestaat niet (of niet opgegeven): toon dan de postcode zelf.
  return pdokQuery({ q: code, fq: 'type:postcode' });
}

async function proxyRoute(response, payload) {
  if (!getApiKey()) return sendJson(response, 503, { error: 'Voeg eerst je gratis ORS_API_KEY toe aan .env.' });
  const validCoordinates = (value) => Array.isArray(value) && value.length === 2 && value.every((part) => Array.isArray(part) && part.length === 2 && part.every(Number.isFinite));
  if (!validCoordinates([payload.origin, payload.destination])) return sendJson(response, 400, { error: 'Kies een vertrekadres en bestemming uit de adresuggesties.' });
  const supportedProfiles = new Set(['driving-car', 'cycling-regular']);
  const profile = supportedProfiles.has(payload.profile) ? payload.profile : 'driving-car';
  if (Array.isArray(payload.avoidPoints) && payload.avoidPoints.length && profile !== 'driving-car') {
    return sendJson(response, 400, { error: 'Omleidingen bij wegafsluitingen zijn alleen beschikbaar voor autoroutes.' });
  }
  const routeRequest = { coordinates: [payload.origin, payload.destination], instructions: false };
  if (Array.isArray(payload.avoidPoints) && payload.avoidPoints.length) {
    if (payload.avoidPoints.length > 8 || !payload.avoidPoints.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) {
      return sendJson(response, 400, { error: 'De afsluitingen voor de omleiding bevatten ongeldige locaties.' });
    }
    const uniquePoints = [];
    for (const point of payload.avoidPoints) {
      if (point[0] < DRECHTSTEDEN_BOUNDS.west - 0.05 || point[0] > DRECHTSTEDEN_BOUNDS.east + 0.05 || point[1] < DRECHTSTEDEN_BOUNDS.south - 0.05 || point[1] > DRECHTSTEDEN_BOUNDS.north + 0.05) continue;
      if (uniquePoints.some((existing) => distanceKm(existing, point) < 0.18)) continue;
      uniquePoints.push(point);
    }
    if (!uniquePoints.length) return sendJson(response, 400, { error: 'Er zijn geen afsluitingen waarvoor een omleiding kan worden berekend.' });
    const rings = uniquePoints.map(([lon, lat]) => {
      const latScale = 111_320;
      const lonScale = 111_320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
      const ring = [];
      for (let index = 0; index <= 16; index += 1) {
        const angle = index / 16 * Math.PI * 2;
        ring.push([lon + Math.cos(angle) * 90 / lonScale, lat + Math.sin(angle) * 90 / latScale]);
      }
      return [ring];
    });
    routeRequest.options = { avoid_polygons: { type: 'MultiPolygon', coordinates: rings } };
  }
  const upstream = await fetch(`https://api.heigit.org/openrouteservice/v2/directions/${profile}/geojson`, {
    method: 'POST',
    headers: { Authorization: getApiKey(), 'Content-Type': 'application/json', Accept: 'application/geo+json' },
    body: JSON.stringify(routeRequest),
  });
  const result = await upstream.json();
  if (!upstream.ok) return sendJson(response, upstream.status, { error: result.error?.message || result.message || 'Routeberekening is tijdelijk niet beschikbaar.' });
  const feature = result.features?.[0];
  if (!feature?.geometry || !feature?.properties?.summary) return sendJson(response, 502, { error: 'De routeprovider gaf geen route terug.' });
  sendJson(response, 200, { feature: { type: 'Feature', geometry: feature.geometry, summary: feature.properties.summary } });
}

// Rijtijd naar een P+R via dezelfde HeiGIT-autorouter, met een korte cache om de API-limiet te sparen.
const driveSummaryCache = new Map();
async function orsDriveSummary(from, to) {
  const key = [...from, ...to].map((value) => value.toFixed(4)).join(',');
  const cached = driveSummaryCache.get(key);
  if (cached && Date.now() - cached.at < 15 * 60 * 1000) return cached.value;
  const upstream = await fetch('https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson', {
    method: 'POST',
    headers: { Authorization: getApiKey(), 'Content-Type': 'application/json', Accept: 'application/geo+json' },
    body: JSON.stringify({ coordinates: [from, to], instructions: false }),
    signal: AbortSignal.timeout(15000),
  });
  if (!upstream.ok) throw new Error(`Autorouter gaf status ${upstream.status}`);
  const summary = (await upstream.json()).features?.[0]?.properties?.summary;
  if (!Number.isFinite(summary?.duration)) throw new Error('Autorouter gaf geen rijtijd terug');
  const value = { durationS: summary.duration, distanceM: summary.distance };
  driveSummaryCache.set(key, { at: Date.now(), value });
  if (driveSummaryCache.size > 500) driveSummaryCache.delete(driveSummaryCache.keys().next().value);
  return value;
}

async function handleParkAndRideCandidates(response, params) {
  if (!prTrain.prototypeEnabled()) return sendJson(response, 200, { enabled: false, candidates: [] });
  if (!getApiKey()) return sendJson(response, 503, { error: 'Voeg eerst je gratis ORS_API_KEY toe aan .env.' });
  const numbers = ['olon', 'olat', 'dlon', 'dlat'].map((name) => Number(params.get(name)));
  if (!numbers.every(Number.isFinite) || Math.abs(numbers[1]) > 90 || Math.abs(numbers[3]) > 90) {
    return sendJson(response, 400, { error: 'Kies een vertrekadres en bestemming uit de adresuggesties.' });
  }
  const date = params.get('date') || '';
  const candidates = await prTrain.findCandidates({
    origin: numbers.slice(0, 2), destination: numbers.slice(2, 4), date, time: params.get('time') || '', arrive: params.get('modus') === 'aankomst', driveSummary: orsDriveSummary,
  });
  const ovStatus = candidates.some((candidate) => candidate.train?.status === 'ok') ? 'ok' : candidates[0]?.train?.status || 'not_requested';
  sendJson(response, 200, { enabled: true, dataset: prTrain.summary(), ov: { status: ovStatus }, date, candidates });
}

function distanceKm(a, b) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const lat1 = radians(a[1]); const lat2 = radians(b[1]);
  const deltaLat = lat2 - lat1; const deltaLon = radians(b[0] - a[0]);
  const haversine = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
}

function gbfsUpdatedAt(value) {
  const timestamp = typeof value === 'number' ? value * 1000 : Date.parse(value || '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString();
}

async function fetchGbfsJson(url) {
  const upstream = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!upstream.ok) throw new Error(`Donkey Republic gaf HTTP ${upstream.status} terug.`);
  return upstream.json();
}

function gbfsFeedUrl(discovery, name) {
  const data = discovery?.data || {};
  const sections = Array.isArray(data.feeds) ? [data] : Object.values(data);
  for (const section of sections) {
    const feed = (section?.feeds || []).find((item) => item.name === name);
    if (feed?.url) return feed.url;
  }
  return '';
}

function bikeCountFromStationStatus(status, bikeTypeIds) {
  if (!status || status.is_renting === false) return 0;
  const directCount = Number(status.num_bikes_available);
  if (Number.isFinite(directCount) && directCount >= 0) return Math.floor(directCount);
  const availableTypes = status.vehicle_types_available;
  if (Array.isArray(availableTypes)) {
    return availableTypes.reduce((total, item) => {
      const typeId = String(item.vehicle_type_id || '');
      const isBike = !bikeTypeIds.size || bikeTypeIds.has(typeId);
      const count = Number(item.count);
      return isBike && Number.isFinite(count) && count > 0 ? total + Math.floor(count) : total;
    }, 0);
  }
  const vehicleCount = Number(status.num_vehicles_available);
  return Number.isFinite(vehicleCount) && vehicleCount >= 0 ? Math.floor(vehicleCount) : null;
}

async function loadDonkeyStations() {
  if (donkeyStationsCache.stations.length && Date.now() - donkeyStationsCache.fetchedAt < 45_000) return donkeyStationsCache;
  const discovery = await fetchGbfsJson(DONKEY_GBFS_DISCOVERY_URL);
  const stationInformationUrl = gbfsFeedUrl(discovery, 'station_information');
  const stationStatusUrl = gbfsFeedUrl(discovery, 'station_status');
  if (!stationInformationUrl || !stationStatusUrl) throw new Error('De Donkey Republic-feed bevat geen stationinformatie of actuele beschikbaarheid.');
  const vehicleTypesUrl = gbfsFeedUrl(discovery, 'vehicle_types');
  const vehicleStatusUrl = gbfsFeedUrl(discovery, 'vehicle_status');
  const requests = [fetchGbfsJson(stationInformationUrl), fetchGbfsJson(stationStatusUrl)];
  if (vehicleTypesUrl) requests.push(fetchGbfsJson(vehicleTypesUrl)); else requests.push(Promise.resolve(null));
  if (vehicleStatusUrl) requests.push(fetchGbfsJson(vehicleStatusUrl)); else requests.push(Promise.resolve(null));
  const [information, availability, vehicleTypes, vehicleStatus] = await Promise.all(requests);
  const typeList = vehicleTypes?.data?.vehicle_types || [];
  const bikeTypeIds = new Set(typeList
    .filter((type) => String(type.form_factor || '').toUpperCase().includes('BICYCLE'))
    .map((type) => String(type.vehicle_type_id || '')));
  const statuses = new Map((availability?.data?.stations || []).map((station) => [String(station.station_id), station]));
  const fallbackCounts = new Map();
  if (vehicleStatus?.data?.vehicles) {
    for (const vehicle of vehicleStatus.data.vehicles) {
      if (vehicle.is_reserved || vehicle.is_disabled) continue;
      const typeId = String(vehicle.vehicle_type_id || '');
      if (bikeTypeIds.size && typeId && !bikeTypeIds.has(typeId)) continue;
      const stationId = String(vehicle.home_station_id || vehicle.station_id || '');
      if (stationId) fallbackCounts.set(stationId, (fallbackCounts.get(stationId) || 0) + 1);
    }
  }
  const stations = (information?.data?.stations || []).map((station) => {
    const id = String(station.station_id);
    const name = Array.isArray(station.name)
      ? (station.name.find((entry) => entry.language === 'nl') || station.name[0])?.text
      : station.name;
    const status = statuses.get(id);
    const statusCount = bikeCountFromStationStatus(status, bikeTypeIds);
    return {
      id,
      name: String(name || `Donkey-hub ${id}`).trim(),
      lat: Number(station.lat),
      lon: Number(station.lon),
      bikesAvailable: statusCount === null ? (fallbackCounts.get(id) ?? null) : statusCount,
      rentalUrl: `https://dnky.bike/deeplink_hubs?hub_id=${encodeURIComponent(id)}`,
    };
  }).filter((station) => Number.isFinite(station.lat) && Number.isFinite(station.lon));
  donkeyStationsCache = {
    fetchedAt: Date.now(),
    updatedAt: gbfsUpdatedAt(availability?.last_updated || discovery.last_updated),
    stations,
  };
  return donkeyStationsCache;
}

async function getDonkeyAvailability(lat, lon) {
  const cache = await loadDonkeyStations();
  const destination = [lon, lat];
  const nearby = cache.stations.map((station) => ({
    ...station,
    distanceMeters: Math.round(distanceKm(destination, [station.lon, station.lat]) * 1000),
  })).filter((station) => station.distanceMeters <= 1500)
    .sort((first, second) => first.distanceMeters - second.distanceMeters);
  const withinOneKm = nearby.filter((station) => station.distanceMeters <= 1000);
  return {
    source: 'Donkey Republic',
    fetchedAt: cache.updatedAt,
    radiusMeters: 1500,
    availableWithinOneKm: withinOneKm.reduce((sum, station) => sum + (station.bikesAvailable || 0), 0),
    hubsWithinOneKm: withinOneKm.length,
    hubs: nearby.slice(0, 5),
  };
}

function projectPointToRoute(point, coordinates, cumulative) {
  let nearest = { distanceKm: Infinity, alongKm: 0 };
  for (let index = 0; index < coordinates.length - 1; index += 1) {
    const start = coordinates[index]; const end = coordinates[index + 1];
    const meanLatitude = (start[1] + end[1] + point[1]) / 3;
    const lonScale = 111.32 * Math.cos(meanLatitude * Math.PI / 180);
    const dx = (end[0] - start[0]) * lonScale; const dy = (end[1] - start[1]) * 111.32;
    const px = (point[0] - start[0]) * lonScale; const py = (point[1] - start[1]) * 111.32;
    const lengthSquared = dx * dx + dy * dy;
    const fraction = lengthSquared ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared)) : 0;
    const lateralDistance = Math.hypot(px - fraction * dx, py - fraction * dy);
    if (lateralDistance < nearest.distanceKm) {
      nearest = { distanceKm: lateralDistance, alongKm: cumulative[index] + fraction * (cumulative[index + 1] - cumulative[index]) };
    }
  }
  return nearest;
}

function historicalValueForSlot(dayProfile, slot) {
  if (!dayProfile?.slots) return null;
  const direct = dayProfile.slots[slot];
  if (direct?.speedKmh > 0 && direct.sampleDays >= 5) return direct;
  for (let offset = 1; offset <= 2; offset += 1) {
    const before = dayProfile.slots[Math.max(0, slot - offset)];
    const after = dayProfile.slots[Math.min(95, slot + offset)];
    if (before?.speedKmh > 0 && before.sampleDays >= 5 && after?.speedKmh > 0 && after.sampleDays >= 5) {
      return { speedKmh: (before.speedKmh + after.speedKmh) / 2, sampleDays: Math.min(before.sampleDays, after.sampleDays) };
    }
    if (before?.speedKmh > 0 && before.sampleDays >= 5) return before;
    if (after?.speedKmh > 0 && after.sampleDays >= 5) return after;
  }
  return null;
}

async function getHistoricalRouteForecast(payload) {
  if (!historicalTrafficProfiles.sourceYears?.length) throw new Error('De historische verkeersbestanden zijn nog niet verwerkt.');
  const coordinates = payload.feature?.geometry?.coordinates;
  const baseDurationMinutes = Number(payload.feature?.summary?.duration) / 60;
  if (!Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > 50_000 || !Number.isFinite(baseDurationMinutes) || baseDurationMinutes <= 0) {
    throw new Error('De route bevat geen geldige lijn of reistijd. Bereken de route opnieuw.');
  }
  if (!coordinates.every((point) => Array.isArray(point) && point.length >= 2 && point.slice(0, 2).every(Number.isFinite))) {
    throw new Error('De route bevat ongeldige kaartcoördinaten.');
  }
  const dateMatch = String(payload.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(payload.time || '').match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch || !timeMatch) throw new Error('Kies een geldige vertrekdatum en tijd.');
  const year = Number(dateMatch[1]); const month = Number(dateMatch[2]); const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]); const minute = Number(timeMatch[2]);
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 || checkDate.getUTCDate() !== day || hour > 23 || minute > 59) {
    throw new Error('Kies een geldige vertrekdatum en tijd.');
  }
  const weekday = checkDate.getUTCDay();
  const selectedSlot = hour * 4 + Math.floor(minute / 15);
  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index += 1) cumulative.push(cumulative[index - 1] + distanceKm(coordinates[index - 1], coordinates[index]));
  const routeDistanceKm = cumulative[cumulative.length - 1];
  const sites = await getHistoricalMeasurementSites();
  const candidates = [];
  for (const site of sites) {
    const profile = historicalTrafficProfiles.sites[site.id];
    if (!profile || !site.point) continue;
    const projection = projectPointToRoute([site.point.lon, site.point.lat], coordinates, cumulative);
    if (projection.distanceKm > 0.22) continue;
    candidates.push({ ...projection, site, dayProfile: profile[weekday], weekProfiles: profile });
  }
  candidates.sort((a, b) => a.alongKm - b.alongKm || a.distanceKm - b.distanceKm);
  const anchors = [];
  for (const candidate of candidates) {
    const duplicateIndex = anchors.findIndex((anchor) => Math.abs(anchor.alongKm - candidate.alongKm) < 0.35);
    if (duplicateIndex < 0) anchors.push(candidate);
    else if (candidate.distanceKm < anchors[duplicateIndex].distanceKm) anchors[duplicateIndex] = candidate;
  }
  anchors.sort((a, b) => a.alongKm - b.alongKm);
  anchors.forEach((anchor, index) => {
    const previousMidpoint = index ? (anchors[index - 1].alongKm + anchor.alongKm) / 2 : anchor.alongKm - 2;
    const nextMidpoint = index < anchors.length - 1 ? (anchor.alongKm + anchors[index + 1].alongKm) / 2 : anchor.alongKm + 2;
    anchor.startKm = Math.max(0, anchor.alongKm - 2, previousMidpoint);
    anchor.endKm = Math.min(routeDistanceKm, anchor.alongKm + 2, nextMidpoint);
    anchor.coverageKm = Math.max(0, anchor.endKm - anchor.startKm);
  });

  const expectedAtSlot = (slot) => {
    let extraMinutes = 0;
    let coveredKm = 0;
    let expectedMinutes = 0;
    const sampleDays = [];
    const siteDetails = [];
    for (const anchor of anchors) {
      const profile = historicalValueForSlot(anchor.dayProfile, slot);
      const baselineKmh = Number(anchor.dayProfile?.baselineKmh);
      if (!profile || !Number.isFinite(baselineKmh) || baselineKmh <= 0 || anchor.coverageKm <= 0) continue;
      coveredKm += anchor.coverageKm;
      expectedMinutes += anchor.coverageKm * 60 / profile.speedKmh;
      sampleDays.push(profile.sampleDays);
      extraMinutes += anchor.coverageKm * 60 * Math.max(0, (1 / profile.speedKmh) - (1 / baselineKmh));
      siteDetails.push({ id: anchor.site.id, name: anchor.site.name, distanceKm: Number(anchor.distanceKm.toFixed(2)), coveredKm: Number(anchor.coverageKm.toFixed(2)), startKm: Number(anchor.startKm.toFixed(3)), endKm: Number(anchor.endKm.toFixed(3)), speedKmh: Number(profile.speedKmh.toFixed(1)), baselineKmh: Number(baselineKmh.toFixed(1)), sampleDays: profile.sampleDays });
    }
    const averageSpeedKmh = expectedMinutes > 0 ? coveredKm * 60 / expectedMinutes : null;
    return { extraMinutes, coveredKm, expectedMinutes, averageSpeedKmh, sampleDays, siteDetails };
  };

  // Dezelfde route op elke weekdag (0 = zondag): extra minuten op het gekozen tijdstip en per uur.
  // Zo kan de site de hele week naast elkaar zetten zonder zeven keer een route op te vragen.
  const extraOn = (dayIndex, slot) => {
    let extra = 0; let covered = 0;
    for (const anchor of anchors) {
      const dayProfile = anchor.weekProfiles?.[dayIndex];
      const profile = historicalValueForSlot(dayProfile, slot);
      const baselineKmh = Number(dayProfile?.baselineKmh);
      if (!profile || !Number.isFinite(baselineKmh) || baselineKmh <= 0 || anchor.coverageKm <= 0) continue;
      covered += anchor.coverageKm;
      extra += anchor.coverageKm * 60 * Math.max(0, (1 / profile.speedKmh) - (1 / baselineKmh));
    }
    return covered > 0 ? extra : null;
  };
  const week = Array.from({ length: 7 }, (_, dayIndex) => {
    const atSlot = extraOn(dayIndex, selectedSlot);
    const hourly = Array.from({ length: 24 }, (_, hour) => {
      const quarters = [0, 1, 2, 3].map((quarter) => extraOn(dayIndex, hour * 4 + quarter)).filter((value) => value !== null);
      return quarters.length ? Number((quarters.reduce((sum, value) => sum + value, 0) / quarters.length).toFixed(1)) : null;
    });
    return { weekday: dayIndex, extraMinutes: atSlot === null ? null : Number(atSlot.toFixed(2)), hourly };
  });

  const quarterDay = Array.from({ length: 96 }, (_, slot) => expectedAtSlot(slot));
  const selected = quarterDay[selectedSlot];
  if (!selected.siteDetails.length || !selected.coveredKm) {
    return { available: false, baseDurationMinutes: Math.round(baseDurationMinutes), distanceKm: Number(routeDistanceKm.toFixed(1)), matchedSiteCount: 0, coveragePercent: 0, sourceYears: historicalTrafficProfiles.sourceYears };
  }
  const curve = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const quarterHours = quarterDay.slice(hour * 4, hour * 4 + 4);
    const measured = quarterHours.filter((point) => point.coveredKm > 0);
    const measuredKm = measured.reduce((sum, point) => sum + point.coveredKm, 0);
    const siteHours = new Map();
    for (const quarter of measured) {
      for (const site of quarter.siteDetails) {
        const entry = siteHours.get(site.id) || { ...site, speedSum: 0, samples: 0, minSampleDays: site.sampleDays };
        entry.speedSum += site.speedKmh;
        entry.samples += 1;
        entry.minSampleDays = Math.min(entry.minSampleDays, site.sampleDays);
        siteHours.set(site.id, entry);
      }
    }
    curve.push({
      hour,
      minuteOfDay: hour * 60,
      extraMinutes: measured.length
        ? Number((measured.reduce((sum, point) => sum + point.extraMinutes, 0) / measured.length).toFixed(2))
        : null,
      averageSpeedKmh: measuredKm
        ? Number((measured.reduce((sum, point) => sum + point.averageSpeedKmh * point.coveredKm, 0) / measuredKm).toFixed(1))
        : null,
      siteSpeeds: [...siteHours.values()].map((site) => ({
        id: site.id,
        name: site.name,
        distanceKm: site.distanceKm,
        coveredKm: site.coveredKm,
        speedKmh: Number((site.speedSum / site.samples).toFixed(1)),
        baselineKmh: site.baselineKmh,
        sampleDays: site.minSampleDays,
      })),
    });
  }
  const dailySpeeds = curve.map((point) => point.averageSpeedKmh).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = (ratio) => dailySpeeds[Math.round((dailySpeeds.length - 1) * ratio)];
  const lowerSpeed = dailySpeeds.length ? percentile(0.1) : 0;
  const upperSpeed = dailySpeeds.length ? percentile(0.9) : 0;
  const speedRange = Math.max(upperSpeed - lowerSpeed, 1);
  curve.forEach((point) => {
    point.trafficIndex = Number.isFinite(point.averageSpeedKmh)
      ? Math.max(0, Math.min(100, Math.round(((upperSpeed - point.averageSpeedKmh) / speedRange) * 100)))
      : null;
  });
  const coveragePercent = Math.min(100, Math.round((selected.coveredKm / Math.max(routeDistanceKm, 0.01)) * 100));
  const extraMinutes = Number(selected.extraMinutes.toFixed(2));
  return {
    available: true,
    date: payload.date,
    time: payload.time,
    baseDurationMinutes: Math.round(baseDurationMinutes),
    expectedDurationMinutes: Math.round(baseDurationMinutes + extraMinutes),
    extraMinutes,
    distanceKm: Number(routeDistanceKm.toFixed(1)),
    matchedSiteCount: selected.siteDetails.length,
    coveragePercent,
    sampleDays: Math.min(...selected.sampleDays),
    sourceYears: historicalTrafficProfiles.sourceYears,
    curve,
    week,
    sites: selected.siteDetails,
  };
}

async function proxyHistoricalRouteForecast(response, payload) {
  try { return sendJson(response, 200, await getHistoricalRouteForecast(payload)); }
  catch (error) { return sendJson(response, 400, { error: error.message || 'De historische voorspelling kon niet worden berekend.' }); }
}

function xmlText(record, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = record.match(new RegExp(`<(?:(?:[\\w.-]+):)?${escaped}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[\\w.-]+):)?${escaped}\\s*>`, 'i'));
  if (!match) return '';
  return match[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

function parseMeasurementGeojson(geojson) {
  const knownSites = new Map(historicSiteMappings.map((site) => [site.id, site]));
  const found = new Map();
  for (const feature of geojson.features || []) {
    const properties = feature.properties || {};
    const candidates = [feature.id, ...Object.values(properties)].filter((value) => value !== null && value !== undefined).map(String);
    const id = candidates.find((value) => knownSites.has(value));
    if (!id) continue;
    const mapping = knownSites.get(id);
    const [lon, lat] = feature.geometry?.coordinates || [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const inRegion = lat >= DRECHTSTEDEN_BOUNDS.south && lat <= DRECHTSTEDEN_BOUNDS.north && lon >= DRECHTSTEDEN_BOUNDS.west && lon <= DRECHTSTEDEN_BOUNDS.east;
    found.set(id, { ...mapping, point: { lat, lon }, inRegion });
  }
  return historicSiteMappings.map((site) => found.get(site.id) || { ...site, point: null, inRegion: false });
}

async function getHistoricalMeasurementSites() {
  if (measurementSitesCache.fetchedAt > Date.now() - 24 * 60 * 60 * 1000) return measurementSitesCache.items;
  const geoResponse = await fetch(NDW_MEASUREMENT_GEOJSON_URL, { signal: AbortSignal.timeout(30_000), headers: { Accept: 'application/geo+json, application/json' } });
  if (!geoResponse.ok) throw new Error('De NDW-meetlocatietabel is tijdelijk niet beschikbaar.');
  const items = parseMeasurementGeojson(await geoResponse.json());
  if (!items.some((site) => site.point)) throw new Error('De NDW-meetlocatietabel bevat geen coördinaten voor deze historische meetpunten.');
  measurementSitesCache = { fetchedAt: Date.now(), items };
  return items;
}

function parseRoadworks(xml) {
  const now = Date.now();
  const twoWeeksFromNow = now + 14 * 24 * 60 * 60 * 1000;
  const items = [];
  const seen = new Set();
  const recordPattern = /<((?:[\w.-]+:)?situationRecord)\b[\s\S]*?<\/\1>/gi;
  const worksById = new Map();
  for (const match of xml.matchAll(recordPattern)) {
    const record = match[0];
    const id = record.match(/\bid=["']([^"']+)["']/i)?.[1] || '';
    if (!id.includes('_MAIN_ROADWORKS_')) continue;
    const baseId = id.replace(/_MAIN_ROADWORKS_.*$/i, '');
    worksById.set(baseId, xmlText(record, 'subjectTypeOfWorks'));
  }
  for (const match of xml.matchAll(recordPattern)) {
    const record = match[0];
    const type = record.match(/(?:xsi:)?type=["'][^"']*:(\w+)["']/i)?.[1] || '';
    if (type !== 'RoadOrCarriagewayOrLaneManagement') continue;
    const restriction = xmlText(record, 'roadOrCarriagewayOrLaneManagementType');
    if (!/clos/i.test(restriction)) continue;
    const start = xmlText(record, 'overallStartTime');
    const end = xmlText(record, 'overallEndTime');
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < now || startMs > twoWeeksFromNow) continue;
    const posLists = [...record.matchAll(/<(?:[\w.-]+:)?posList\b[^>]*>([\d.\s-]+)<\/(?:[\w.-]+:)?posList\s*>/gi)];
    const positions = [];
    for (const posList of posLists) {
      const values = posList[1].trim().split(/\s+/).map(Number);
      for (let index = 0; index + 1 < values.length; index += 2) positions.push({ lat: values[index], lon: values[index + 1] });
    }
    const localPositions = positions.filter(({ lat, lon }) => lat >= DRECHTSTEDEN_BOUNDS.south && lat <= DRECHTSTEDEN_BOUNDS.north && lon >= DRECHTSTEDEN_BOUNDS.west && lon <= DRECHTSTEDEN_BOUNDS.east);
    const point = localPositions[0];
    if (!point) continue;
    const road = xmlText(record, 'roadOrJunctionNumber') || xmlText(record, 'roadName') || '';
    const id = record.match(/\bid=["']([^"']+)["']/i)?.[1] || '';
    const baseId = id.replace(/_(?:CLOSED_LANES|SHUTDOWN|JUNCTION_CLOSURE|REROUTING|SPEED_MANAGEMENT).*$/i, '');
    const workType = worksById.get(baseId) || '';
    const key = `${road.toLocaleLowerCase('nl')}|${start}|${end}|${Math.round(point.lat * 1000)}|${Math.round(point.lon * 1000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const full = /carriagewayClosures|roadClosures|roadClosed/i.test(restriction);
    const place = DRECHTSTEDEN_PLACES.reduce((closest, town) => {
      const distance = (town.lat - point.lat) ** 2 + (town.lon - point.lon) ** 2;
      return !closest || distance < closest.distance ? { name: town.name, distance } : closest;
    }, null)?.name || 'Drechtsteden';
    items.push({ id, road, place, workType, start, end, full, restriction, point, positions: localPositions.slice(0, 100) });
  }
  return items.sort((a, b) => {
    const aStart = Date.parse(a.start); const bStart = Date.parse(b.start);
    const aActive = aStart <= now; const bActive = bStart <= now;
    if (aActive !== bActive) return aActive ? -1 : 1;
    return aActive ? Date.parse(a.end) - Date.parse(b.end) : aStart - bStart;
  }).slice(0, 100);
}

async function getPlannedRoadworks() {
  if (String(process.env.ROADWORKS_ENABLED || 'true').toLowerCase() === 'false') return []; // Uit op kleine servers: de NDW-feed vraagt veel geheugen.
  if (roadworksCache.fetchedAt > Date.now() - 15 * 60 * 1000) return roadworksCache.items;
  const upstream = await fetch(NDW_PLANNED_WORKS_URL, { signal: AbortSignal.timeout(30_000), headers: { Accept: 'application/xml' } });
  if (!upstream.ok) throw new Error('De NDW-feed is tijdelijk niet beschikbaar.');
  const compressed = Buffer.from(await upstream.arrayBuffer());
  const xml = zlib.gunzipSync(compressed, { maxOutputLength: 500 * 1024 * 1024 }).toString('utf8');
  const items = parseRoadworks(xml);
  // Straatnaam per melding via de PDOK Locatieserver (gratis, zonder sleutel), zodat een reiziger kan
  // beoordelen om welke weg het gaat. In groepjes, met cache, om PDOK niet te overvragen.
  const unnamed = items.filter((item) => !item.road);
  for (let index = 0; index < unnamed.length; index += 8) {
    await Promise.all(unnamed.slice(index, index + 8).map(async (item) => {
      const cacheKey = `${item.point.lat.toFixed(4)},${item.point.lon.toFixed(4)}`;
      if (reverseRoadCache.has(cacheKey)) { item.road = reverseRoadCache.get(cacheKey); return; }
      try {
        const reverseUrl = new URL('https://api.pdok.nl/bzk/locatieserver/search/v3_1/reverse');
        reverseUrl.searchParams.set('lat', item.point.lat);
        reverseUrl.searchParams.set('lon', item.point.lon);
        reverseUrl.searchParams.set('type', 'weg');
        reverseUrl.searchParams.set('rows', '1');
        reverseUrl.searchParams.set('distance', '60');
        reverseUrl.searchParams.set('fl', 'straatnaam,afstand');
        const reverseResponse = await fetch(reverseUrl, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
        if (!reverseResponse.ok) return;
        const roadName = (await reverseResponse.json()).response?.docs?.[0]?.straatnaam || '';
        reverseRoadCache.set(cacheKey, roadName);
        if (roadName) item.road = roadName;
      } catch { /* Zonder straatnaam tonen we de plaats. */ }
    }));
  }
  roadworksCache = { fetchedAt: Date.now(), items };
  return items;
}

// ---------- Vraag het de AI (ask-ai.js) ----------
// Eerste adres bij een zoekterm: HeiGIT (als er een sleutel is), anders of daarna PDOK.
async function searchPlace(query) {
  if (getApiKey()) {
    try {
      const endpoint = new URL('https://api.heigit.org/pelias/v1/search');
      endpoint.searchParams.set('text', query);
      endpoint.searchParams.set('boundary.country', 'NL');
      endpoint.searchParams.set('focus.point.lat', '51.82');
      endpoint.searchParams.set('focus.point.lon', '4.70');
      endpoint.searchParams.set('size', '1');
      const upstream = await fetch(endpoint, { headers: { Authorization: getApiKey(), Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (upstream.ok) {
        const feature = (await upstream.json()).features?.[0];
        if (feature?.geometry?.coordinates) return [{ label: (feature.properties?.label || query).replace(/, (Netherlands|Nederland)$/, ''), coordinates: feature.geometry.coordinates }];
      }
    } catch { /* val terug op PDOK */ }
  }
  return searchPdok(query);
}

// Autorit met historische drukte, zoals de site die toont (voor het hulpmiddel "autorit").
async function carTripForAssistant(origin, destination, date, time) {
  if (!getApiKey()) throw new Error('De autorouter heeft geen sleutel.');
  const upstream = await fetch('https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson', {
    method: 'POST',
    headers: { Authorization: getApiKey(), 'Content-Type': 'application/json', Accept: 'application/geo+json' },
    body: JSON.stringify({ coordinates: [origin, destination], instructions: false }),
    signal: AbortSignal.timeout(15000),
  });
  if (!upstream.ok) throw new Error('De autorouter vond geen route.');
  const feature = (await upstream.json()).features?.[0];
  if (!feature?.geometry || !feature?.properties?.summary) throw new Error('De autorouter vond geen route.');
  const summary = feature.properties.summary;
  let forecast = null;
  try { forecast = await getHistoricalRouteForecast({ feature: { geometry: feature.geometry, summary }, date, time }); } catch { /* zonder drukte */ }
  return { durationS: summary.duration, distanceM: summary.distance, forecast };
}

const assistant = createAssistant({
  searchPlace,
  getPlannedRoadworks,
  getDemandForecast,
  carTrip: carTripForAssistant,
  planTransit: transit.planTransit,
});
// De laptop niet overbelasten: per IP 8 vragen per minuut en 60 per dag, en voor de hele site 400 per dag. Alleen in het geheugen.
const askRate = new Map(); // ip -> { minuteStart, minute, dayCount }
let askDay = { day: '', count: 0 };
const ASK_SITE_DAILY_LIMIT = Number(process.env.ASK_DAILY_LIMIT || 400);
function askAllowed(ip) {
  const now = Date.now();
  const today = usageDay();
  if (askDay.day !== today) { askDay = { day: today, count: 0 }; askRate.clear(); }
  if (askDay.count >= ASK_SITE_DAILY_LIMIT) return 'De AI-assistent heeft vandaag zijn maximum aantal vragen bereikt. Probeer het morgen opnieuw.';
  const rate = askRate.get(ip) || { minuteStart: now, minute: 0, dayCount: 0 };
  if (now - rate.minuteStart > 60_000) { rate.minuteStart = now; rate.minute = 0; }
  if (rate.minute >= 8) return 'Even rustig aan: wacht een minuut voor je volgende vraag.';
  if (rate.dayCount >= 60) return 'Je hebt vandaag al veel vragen gesteld. Probeer het morgen opnieuw.';
  rate.minute += 1; rate.dayCount += 1; askDay.count += 1;
  askRate.set(ip, rate);
  return '';
}

async function handleAsk(request, response) {
  const ready = await assistant.status();
  if (!ready.configured) { request.resume(); return sendJson(response, 503, { error: `De AI-assistent is niet beschikbaar: ${ready.reason}` }); }
  let body;
  try { body = await readJson(request); } catch { return sendJson(response, 400, { error: 'Ongeldige vraag.' }); }
  const question = String(body.question || '').trim();
  if (question.length < 2) return sendJson(response, 400, { error: 'Typ eerst een vraag.' });
  if (question.length > 600) return sendJson(response, 400, { error: 'Je vraag is te lang (maximaal 600 tekens).' });
  const history = (Array.isArray(body.history) ? body.history : []).slice(-10)
    .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.text === 'string' && turn.text.trim())
    .map((turn) => ({ role: turn.role, text: turn.text.slice(0, 2500) }));
  const context = typeof body.context === 'string' ? body.context.slice(0, 1500) : '';
  const limit = askAllowed(request.socket.remoteAddress || 'onbekend');
  if (limit) return sendJson(response, 429, { error: limit });
  try {
    return sendJson(response, 200, await assistant.ask({ question, history, context }));
  } catch (error) {
    // Geen vraag of sleutel in het log, alleen de soort fout.
    console.error('AI-assistent:', error.status || '', error.name === 'TimeoutError' ? 'time-out' : (error.message || '').slice(0, 200));
    const message = error.name === 'TimeoutError' ? 'Het antwoord duurde te lang. Probeer het opnieuw of stel een kortere vraag.'
      : error.cause ? 'De AI (Ollama) is niet bereikbaar. Start Ollama en probeer het opnieuw.'
        : 'De AI-assistent kon nu geen antwoord geven. Probeer het later opnieuw.';
    return sendJson(response, 502, { error: message });
  }
}

// ---------- Gebruikstelling ----------
// Alleen aantallen per dag en per bekeken reisoptie. Geen adressen, IP-adressen of andere persoonsgegevens.
const USAGE_FILE = path.join(ROOT, 'data', 'gebruik.json');
const USAGE_MODES = new Set(['car', 'bike', 'park', 'transit', 'ferry', 'voorbeeld']);
const usageDay = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(date);
const usage = (() => {
  try {
    const data = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    return { since: data.since || usageDay(), days: data.days || {}, modes: data.modes || {} };
  } catch {
    return { since: usageDay(), days: {}, modes: {} };
  }
})();
let usageSaveTimer = null;
const usageRate = new Map(); // ip -> { start, count }, alleen in het geheugen tegen misbruik
function saveUsageSoon() {
  clearTimeout(usageSaveTimer);
  usageSaveTimer = setTimeout(() => {
    fs.mkdir(path.dirname(USAGE_FILE), { recursive: true }, () => {
      fs.writeFile(USAGE_FILE, JSON.stringify(usage, null, 1), (error) => { if (error) console.error('Gebruikstelling opslaan mislukt:', error.message); });
    });
  }, 1500);
}
function usageSummary() {
  const perDay = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = usageDay(new Date(Date.now() - offset * 86_400_000));
    perDay.push({ date, trips: usage.days[date] || 0 });
  }
  return {
    since: usage.since,
    total: Object.values(usage.days).reduce((sum, value) => sum + value, 0),
    today: usage.days[usageDay()] || 0,
    week: perDay.slice(-7).reduce((sum, day) => sum + day.trips, 0),
    perDay,
    modes: usage.modes,
  };
}

async function handle(request, response) {
  const requestUrl = new URL(request.url, `http://127.0.0.1:${PORT}`);
  if (requestUrl.pathname === '/api/usage' && request.method === 'GET') {
    return sendJson(response, 200, usageSummary());
  }
  if (requestUrl.pathname === '/api/usage' && request.method === 'POST') {
    const ip = request.socket.remoteAddress || 'onbekend';
    const now = Date.now();
    const rate = usageRate.get(ip);
    if (!rate || now - rate.start > 60_000) usageRate.set(ip, { start: now, count: 1 });
    else if (++rate.count > 30) return sendJson(response, 429, { error: 'Te veel tellingen achter elkaar.' });
    let body;
    try { body = await readJson(request); } catch { return sendJson(response, 400, { error: 'Ongeldige telling.' }); }
    if (body.type === 'trip') {
      const day = usageDay();
      usage.days[day] = (usage.days[day] || 0) + 1;
    } else if (body.type === 'mode' && USAGE_MODES.has(body.mode)) {
      usage.modes[body.mode] = (usage.modes[body.mode] || 0) + 1;
    } else {
      return sendJson(response, 400, { error: 'Onbekende telling.' });
    }
    saveUsageSoon();
    return sendJson(response, 200, { ok: true });
  }
  if (requestUrl.pathname === '/api/ask/status' && request.method === 'GET') {
    return sendJson(response, 200, await assistant.status());
  }
  if (requestUrl.pathname === '/api/status' && request.method === 'GET') {
    return sendJson(response, 200, { configured: Boolean(getApiKey()) });
  }
  if (requestUrl.pathname === '/api/historical-sites' && request.method === 'GET') {
    try { return sendJson(response, 200, { items: await getHistoricalMeasurementSites(), fetchedAt: new Date(measurementSitesCache.fetchedAt).toISOString() }); }
    catch (error) { return sendJson(response, 502, { error: error.message || 'Meetlocaties ophalen is niet gelukt.' }); }
  }
  // Adres bij een punt (voor 'Gebruik mijn locatie'). De locatie wordt niet bewaard of gelogd.
  if (requestUrl.pathname === '/api/reverse' && request.method === 'GET') {
    const lat = Number(requestUrl.searchParams.get('lat'));
    const lon = Number(requestUrl.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return sendJson(response, 400, { error: 'Ongeldige locatie.' });
    try {
      const reverseUrl = new URL('https://api.pdok.nl/bzk/locatieserver/search/v3_1/reverse');
      reverseUrl.searchParams.set('lat', lat);
      reverseUrl.searchParams.set('lon', lon);
      reverseUrl.searchParams.set('type', 'adres');
      reverseUrl.searchParams.set('rows', '1');
      reverseUrl.searchParams.set('distance', '200');
      reverseUrl.searchParams.set('fl', 'weergavenaam,afstand');
      const reverseResponse = await fetch(reverseUrl, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
      if (!reverseResponse.ok) throw new Error('PDOK gaf geen antwoord.');
      const label = (await reverseResponse.json()).response?.docs?.[0]?.weergavenaam || '';
      return sendJson(response, 200, { label });
    } catch (error) {
      return sendJson(response, 502, { error: 'Het adres bij je locatie kon niet worden opgezocht.' });
    }
  }
  if (requestUrl.pathname === '/api/geocode' && request.method === 'GET') {
    const query = requestUrl.searchParams.get('q')?.trim() || '';
    if (query.length < 3) return sendJson(response, 200, { features: [] });
    try { return await proxyGeocode(response, query); }
    catch (error) { return sendJson(response, 502, { error: error.message || 'Adres zoeken is niet gelukt.' }); }
  }
  if (requestUrl.pathname === '/api/route' && request.method === 'POST') {
    try { return await proxyRoute(response, await readJson(request)); }
    catch (error) { return sendJson(response, 502, { error: error.message || 'Route berekenen is niet gelukt.' }); }
  }
  if (requestUrl.pathname === '/api/demand-forecast' && request.method === 'GET') {
    try {
      const forecast = getDemandForecast();
      if (!forecast) return sendJson(response, 404, { error: 'Er staat nog geen drukteforecast in de map forecast/.' });
      return sendJson(response, 200, forecast);
    } catch (error) { return sendJson(response, 500, { error: error.message || 'De drukteforecast kon niet worden gelezen.' }); }
  }
  if (request.method === 'POST' && requestUrl.pathname.startsWith('/api/') && !isSameOrigin(request)) {
    return sendJson(response, 403, { error: 'Verzoek van een andere website geweigerd.' });
  }
  if (requestUrl.pathname === '/api/ask' && request.method === 'POST') {
    return handleAsk(request, response);
  }
  if (requestUrl.pathname === '/api/admin/session' && request.method === 'GET') {
    return sendJson(response, 200, { loggedIn: isAdmin(request), configured: Boolean(adminPasswordHash()) });
  }
  if (requestUrl.pathname === '/api/admin/login' && request.method === 'POST') {
    return handleAdminLogin(request, response);
  }
  if (requestUrl.pathname === '/api/admin/logout' && request.method === 'POST') {
    return handleAdminLogout(request, response);
  }
  if (requestUrl.pathname.startsWith('/api/import') && !isAdmin(request)) {
    request.resume();
    return sendJson(response, 401, { error: 'Log eerst in als beheerder.', loginRequired: true });
  }
  if (requestUrl.pathname === '/api/import/status' && request.method === 'GET') {
    return sendJson(response, 200, importStatus());
  }
  if (requestUrl.pathname === '/api/import' && request.method === 'POST') {
    return handleImportUpload(request, response, requestUrl);
  }
  if (requestUrl.pathname === '/data.html' && !isAdmin(request)) {
    response.writeHead(302, { Location: '/login.html', 'Cache-Control': 'no-store' });
    return response.end();
  }
  if (requestUrl.pathname === '/api/traffic-forecast' && request.method === 'POST') {
    return proxyHistoricalRouteForecast(response, await readJson(request));
  }
  if (requestUrl.pathname === '/api/roadworks' && request.method === 'GET') {
    try { return sendJson(response, 200, { items: await getPlannedRoadworks(), fetchedAt: new Date(roadworksCache.fetchedAt).toISOString() }); }
    catch (error) { return sendJson(response, 502, { error: error.message || 'Geplande afsluitingen ophalen is niet gelukt.' }); }
  }
  if (requestUrl.pathname === '/api/pr-train/candidates' && request.method === 'GET') {
    try { return await handleParkAndRideCandidates(response, requestUrl.searchParams); }
    catch (error) { return sendJson(response, 502, { error: 'P+R-opties ophalen is niet gelukt.' }); }
  }
  if (requestUrl.pathname === '/api/transit' && request.method === 'GET') {
    const query = requestUrl.searchParams;
    const point = (lonKey, latKey) => [Number(query.get(lonKey)), Number(query.get(latKey))];
    const valid = ([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    const origin = point('olon', 'olat');
    const destination = point('dlon', 'dlat');
    const date = query.get('date') || '';
    const time = query.get('time') || '';
    if (!valid(origin) || !valid(destination) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
      return sendJson(response, 400, { error: 'Vertrek, bestemming, datum of tijd ontbreekt of klopt niet.' });
    }
    return sendJson(response, 200, await transit.planTransit({ origin, destination, date, time, arrive: query.get('modus') === 'aankomst' }));
  }
  if (requestUrl.pathname === '/api/dummy-routes' && request.method === 'GET') {
    // Voorbeeldtrajecten (OV, waterbus, P+R, deelfiets) uit de dummydataset in de reisplanner. Standaard uit:
    // de voorbeelden staan op hun eigen tabblad (voorbeelden.html). Aanzetten met DUMMY_DATA_ENABLED=true.
    // Met voorbeeld=1 (voorbeeldmodus vanaf het tabblad Voorbeeldreizen) altijd aan.
    if (requestUrl.searchParams.get('voorbeeld') !== '1' && String(process.env.DUMMY_DATA_ENABLED || 'false').toLowerCase() !== 'true') return sendJson(response, 200, { enabled: false, options: [], waterbus: null });
    const query = requestUrl.searchParams;
    const origin = [Number(query.get('olon')), Number(query.get('olat'))];
    const destination = [Number(query.get('dlon')), Number(query.get('dlat'))];
    const valid = ([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    if (!valid(origin) || !valid(destination)) return sendJson(response, 400, { error: 'Vertrek of bestemming ontbreekt of klopt niet.' });
    try { return sendJson(response, 200, await dummyRoutes.matchRoutes({ origin, destination, driveSummary: orsDriveSummary })); }
    catch (error) { return sendJson(response, 500, { error: 'Voorbeeldtrajecten laden is niet gelukt.' }); }
  }
  if (requestUrl.pathname === '/api/donkey-availability' && request.method === 'GET') {
    const lat = Number(requestUrl.searchParams.get('lat'));
    const lon = Number(requestUrl.searchParams.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return sendJson(response, 400, { error: 'De bestemming bevat geen geldige kaartlocatie.' });
    }
    try { return sendJson(response, 200, await getDonkeyAvailability(lat, lon)); }
    catch (error) { return sendJson(response, 502, { error: error.message || 'Donkey-fietsstatus ophalen is niet gelukt.' }); }
  }

  const requestedPath = requestUrl.pathname === '/' ? '/index.html' : decodeURIComponent(requestUrl.pathname);
  const resolved = path.resolve(ROOT, `.${requestedPath}`);
  const relativeParts = path.relative(ROOT, resolved).split(path.sep);
  const isPrivate = relativeParts.some((part) => part.startsWith('.')) || (relativeParts[0] === 'forecast' && relativeParts.length > 1 && /^(uploads|history_hourly|lanes|locations|imports)/.test(relativeParts[1]));
  if (!resolved.startsWith(`${ROOT}${path.sep}`) || isPrivate) {
    response.writeHead(404); response.end('Not found'); return;
  }
  fs.readFile(resolved, (error, content) => {
    if (error) { response.writeHead(404); response.end('Not found'); return; }
    const headers = { 'Content-Type': MIME_TYPES[path.extname(resolved)] || 'application/octet-stream' };
    if (path.basename(resolved) === 'data.html') headers['Cache-Control'] = 'no-store';
    response.writeHead(200, headers);
    response.end(content);
  });
}

readLocalEnvironment();
prTrain.loadDataset();
http.createServer((request, response) => { void handle(request, response); })
  .listen(PORT, process.env.HOST || '127.0.0.1', () => {
    console.log(`Reiswijzer draait op http://127.0.0.1:${PORT}`);
    console.log(`P+R + trein: ${prTrain.prototypeEnabled() ? `${prTrain.summary().connectionCount} verbindingen (prototype)` : 'uitgeschakeld'} · OV-provider ingesteld: ${prTrain.ovProviderStatus().configured ? 'ja' : 'nee'}`);
  });
