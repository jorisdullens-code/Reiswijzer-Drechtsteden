// P+R + trein: koppeling tussen P+R-terreinen en treinstations (dataset van Mik, school-prototype 2026-11-09).
// De dataset levert alleen P+R ↔ station met berekende looproute. Treinritten, vertrektijden en de totale
// reistijd komen uit de eigen OV-planner (transit.js, zie planTrainJourney).
const fs = require('node:fs');
const path = require('node:path');

const transit = require('./transit.js');
const DATA_FILE = path.join(__dirname, 'data', 'pr-train', 'pr_train_connections.json');
const MAX_CANDIDATES = 3;
const SHORTLIST_SIZE = 5;

let dataset = null;

function loadDataset() {
  if (dataset) return dataset;
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  // Alleen de geselecteerde prototypekandidaten; uitgesloten verbindingen zitten bewust niet in dit bestand.
  const connections = (raw.connections || []).filter((item) => item.prototype_eligible === true && item.connection_type === 'walk_to_train'
    && [item.pr_lat, item.pr_lon, item.station_lat, item.station_lon, item.walking_duration_s].every(Number.isFinite));
  const byId = new Map(connections.map((item) => [item.pr_id, item]));
  dataset = { metadata: raw.metadata || {}, connections, byId, stationService: raw.station_service || {} };
  return dataset;
}

function prototypeEnabled() {
  return String(process.env.PR_TRAIN_PROTOTYPE_ENABLED ?? 'true').toLowerCase() !== 'false';
}

function ovProviderStatus() {
  const provider = (process.env.OV_PROVIDER || 'none').toLowerCase();
  const configured = provider !== 'none' && Boolean(process.env.OV_API_KEY);
  return { provider, configured };
}

function distanceKm(a, b) {
  const rad = (deg) => deg * Math.PI / 180;
  const dLat = rad(b[1] - a[1]); const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

// Bediening op dagniveau uit de snapshot. Bewijst geen trein op het gewenste tijdstip of naar de bestemming.
function serviceStatus(stationId, date) {
  const { metadata, stationService } = loadDataset();
  const from = metadata.service_checked_from; const until = metadata.service_checked_until;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { status: 'unknown', label: 'Geen reisdatum gekozen' };
  if (date < from || date > until) return { status: 'unknown', label: 'Bediening onbekend: reisdatum valt buiten de gecontroleerde periode' };
  const boarding = stationService[stationId]?.regular_boarding_dates;
  if (!Array.isArray(boarding)) return { status: 'unknown', label: 'Geen dienstregelingsgegevens voor dit station' };
  return boarding.includes(date)
    ? { status: 'scheduled', label: 'Volgens de dienstregeling stoppen er die dag treinen' }
    : { status: 'no_regular_boarding', label: 'Volgens de dienstregeling geen reguliere instap op deze dag' };
}

// Grove geografische voorselectie: P+R's die ongeveer op weg liggen en waar de trein nog een stuk moet rijden.
function shortlist(origin, destination) {
  const direct = distanceKm(origin, destination);
  return loadDataset().connections.map((item) => {
    const pr = [item.pr_lon, item.pr_lat];
    const toPr = distanceKm(origin, pr);
    const prToDestination = distanceKm(pr, destination);
    return { item, toPr, prToDestination, detour: toPr + prToDestination - direct };
  }).filter(({ toPr, prToDestination, detour }) => toPr <= 40 && toPr < direct && prToDestination >= 3 && detour <= Math.max(4, direct * 0.2))
    .sort((a, b) => a.detour - b.detour || a.toPr - b.toPr)
    .slice(0, SHORTLIST_SIZE);
}

function publicConnection(item) {
  return {
    prId: item.pr_id,
    prName: item.pr_name,
    prCoordinates: [item.pr_lon, item.pr_lat],
    stationName: item.station_name,
    stationCoordinates: [item.station_lon, item.station_lat],
    walkingDistanceM: item.walking_distance_m,
    walkingDurationS: item.walking_duration_s,
    qualityStatus: item.quality_status,
    qualityFlag: item.quality_flag,
    websiteApproved: item.website_approved,
  };
}

// driveSummary(from, to) => { durationS, distanceM } via de bestaande autorouter (server.js).
async function findCandidates({ origin, destination, date, time, arrive, driveSummary }) {
  const list = shortlist(origin, destination);
  const routed = await Promise.all(list.map(async ({ item, detour }) => {
    try {
      const drive = await driveSummary(origin, [item.pr_lon, item.pr_lat]);
      return { ...publicConnection(item), driveDurationS: drive.durationS, driveDistanceM: drive.distanceM, detourKm: Math.round(detour * 10) / 10, service: serviceStatus(item.station_id, date) };
    } catch {
      return null;
    }
  }));
  // Volgorde: eerst hoe goed de P+R op de route ligt (omweg), bij gelijke ligging de kortste rijtijd.
  // Dit zegt niets over de snelste complete reis; daarvoor is een OV-planner nodig.
  const candidates = routed.filter(Boolean)
    .sort((a, b) => Math.round(a.detourKm) - Math.round(b.detourKm) || a.driveDurationS - b.driveDurationS)
    .slice(0, MAX_CANDIDATES);
  if (!/^[0-9]{2}:[0-9]{2}$/.test(time || '')) return candidates;
  // Treindeel per P+R uit de eigen OV-planner. Met een complete reis telt de totale reistijd; zonder blijft de oude volgorde.
  await Promise.all(candidates.map(async (candidate) => {
    candidate.train = await planTrainJourney({ candidate, destination, date, time, arrive });
  }));
  const complete = candidates.filter((candidate) => candidate.train.status === 'ok').sort((a, b) => a.train.totalMinutes - b.train.totalMinutes);
  return [...complete, ...candidates.filter((candidate) => candidate.train.status !== 'ok')];
}

// Marge tussen aankomst op de P+R en weglopen: een plek zoeken en de auto afsluiten. Een aanname, geen meting.
const PARK_MARGIN_MIN = 3;

// Het OV-deel van de ketenreis, van het station naar de bestemming, uit de eigen OV-planner (transit.js).
// Vertrekken om: de eerste reis die je haalt na rijden, parkeren en lopen. Aankomen om: de laatste reis die op tijd
// aankomt; de vertrektijd thuis wordt daaruit teruggerekend.
// → { status: 'ok', totalMinutes, waitMinutes, marginMinutes, times: { depart, park, station, arrive }, itinerary }
//   of { status: 'offline' | 'no_journey' | 'walk_only' | 'error' }
async function planTrainJourney({ candidate, destination, date, time, arrive }) {
  const requestedIso = transit.amsterdamIso(date, time);
  if (!requestedIso) return { status: 'error' };
  const requested = new Date(requestedIso).getTime();
  const driveMs = candidate.driveDurationS * 1000;
  const toStationMs = driveMs + PARK_MARGIN_MIN * 60_000 + candidate.walkingDurationS * 1000;
  const plan = await transit.planTransit({
    origin: candidate.stationCoordinates, destination, date, arrive,
    moment: arrive ? requestedIso : new Date(requested + toStationMs).toISOString(),
  });
  if (plan.status !== 'ok') return { status: plan.status };
  const itinerary = plan.itineraries[0];
  const trainStart = new Date(itinerary.departIso).getTime();
  const end = new Date(itinerary.arriveIso).getTime();
  const depart = arrive ? trainStart - toStationMs : requested;
  // Wachten: van aankomst op het station tot het eerste voertuig vertrekt (lopen naar het perron hoort daarbij).
  const firstRide = itinerary.legs.find((leg) => leg.mode !== 'walk');
  const boarding = firstRide ? new Date(firstRide.startIso).getTime() : trainStart;
  const at = (ms) => transit.clock(new Date(ms).toISOString());
  return {
    status: 'ok',
    totalMinutes: Math.round((end - depart) / 60_000),
    waitMinutes: Math.max(0, Math.round((boarding - depart - toStationMs) / 60_000)),
    marginMinutes: PARK_MARGIN_MIN,
    times: { depart: at(depart), park: at(depart + driveMs), station: at(depart + toStationMs), arrive: itinerary.arrive },
    itinerary,
  };
}

function summary() {
  const { metadata, connections } = loadDataset();
  return {
    release: metadata.release,
    connectionCount: connections.length,
    serviceCheckedFrom: metadata.service_checked_from,
    serviceCheckedUntil: metadata.service_checked_until,
    attribution: 'P+R: RDW · dienstregeling: OVapi/GTFS · looproutes: Geoapify / OpenStreetMap-bijdragers',
  };
}

module.exports = { loadDataset, prototypeEnabled, ovProviderStatus, serviceStatus, findCandidates, planTrainJourney, summary };
