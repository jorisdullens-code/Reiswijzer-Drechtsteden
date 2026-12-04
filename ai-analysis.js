// Analyses van de historische meetdata voor de AI-assistent (ask-ai.js), op dezelfde manier als het
// Power BI-dashboard van het project: gemiddelden op werkdagen, per weekdag, per jaar en het aandeel file.
//
// Bronnen:
// - forecast/history_hourly.csv.gz: voertuigen per uur per meetpunt (alleen geldige uren), 2022–2026.
// - ai-speed-stats.json (build-ai-speed-stats.ps1): per meetpunt, jaar, weekdag en uur de gemiddelde snelheid
//   en het aantal kwartieren onder 50 km/u ("file").
// De server rekent alles zelf uit; het taalmodel krijgt alleen de uitkomsten en hoeft niet te rekenen.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = __dirname;
const HISTORY_FILE = path.join(ROOT, 'forecast', 'history_hourly.csv.gz');
const LOCATIONS_FILE = path.join(ROOT, 'forecast', 'locations.csv');
const SPEED_FILE = path.join(ROOT, 'ai-speed-stats.json');
// Zelfde periode als het Power BI-dashboard: volledige jaren 2022 t/m 2024.
const YEARS = (process.env.AI_ANALYSE_JAREN || '2022,2023,2024').split(',').map(Number).filter(Number.isFinite);
const WEEKDAYS = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
const WORKDAYS = [1, 2, 3, 4, 5];
const SLOW_KMH = 50;

const fmt = (value, digits = 0) => Number(value).toLocaleString('nl-NL', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`;
const pct = (value) => `${fmt(value * 100)}%`;
const niceName = (name) => String(name).replace(/\s*->\s*/g, ' richting ').replace('Dordecht', 'Dordrecht');

let cache = null;

function loadIntensity() {
  const { mtimeMs } = fs.statSync(HISTORY_FILE);
  if (cache && cache.mtimeMs === mtimeMs) return cache;
  const names = {};
  for (const line of fs.readFileSync(LOCATIONS_FILE, 'utf8').split(/\r?\n/).slice(1)) {
    const [id, ...rest] = line.split(',');
    if (id) names[id] = rest.join(',').trim();
  }
  // Per meetpunt: per jaar 168 vakjes (weekdag 0 = zondag, * 24 + uur) met [som, aantal uren], plus de tijdstempels voor gaten.
  const sites = {};
  const text = zlib.gunzipSync(fs.readFileSync(HISTORY_FILE)).toString('utf8');
  let start = text.indexOf('\n') + 1;
  while (start > 0 && start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    const [id, stamp, value] = line.split(',');
    const vehicles = Number(value);
    if (!id || !stamp || !Number.isFinite(vehicles)) continue;
    const year = Number(stamp.slice(0, 4));
    const time = Date.UTC(year, Number(stamp.slice(5, 7)) - 1, Number(stamp.slice(8, 10)), Number(stamp.slice(11, 13)));
    const date = new Date(time);
    const site = sites[id] || (sites[id] = { id, name: names[id] || id, years: {}, last: 0, gaps: [] });
    const cells = site.years[year] || (site.years[year] = { slots: Array.from({ length: 168 }, () => [0, 0]), hours: 0, sum: 0 });
    const slot = cells.slots[date.getUTCDay() * 24 + date.getUTCHours()];
    slot[0] += vehicles; slot[1] += 1;
    cells.hours += 1; cells.sum += vehicles;
    if (site.last && time - site.last > 7 * 86_400_000) site.gaps.push([site.last + 3_600_000, time]);
    site.last = time;
  }
  let speeds = null;
  try { speeds = JSON.parse(fs.readFileSync(SPEED_FILE, 'utf8')); } catch { /* zonder snelheden */ }
  cache = { mtimeMs, sites: Object.values(sites), speeds };
  return cache;
}

const hoursInYear = (year) => ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365) * 24;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const nlDate = (ms) => new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(ms));

// Gemiddelde voertuigen per uur voor een meetpunt over YEARS, voor gekozen weekdagen en uren.
function averageVehicles(site, days, hours) {
  let sum = 0; let count = 0;
  for (const year of YEARS) {
    const cells = site.years[year];
    if (!cells) continue;
    for (const day of days) for (const hour of hours) { const [s, c] = cells.slots[day * 24 + hour]; sum += s; count += c; }
  }
  return count ? sum / count : null;
}

// Snelheid en aandeel file voor een meetpunt over YEARS, voor gekozen weekdagen en één uur.
function speedAt(speeds, siteId, days, hour) {
  const site = speeds?.sites?.[siteId];
  if (!site) return null;
  let speedSum = 0; let quarters = 0; let slow = 0;
  for (const year of YEARS) {
    const cells = site[year];
    if (!cells) continue;
    for (const day of days) {
      const cell = cells[day * 24 + hour];
      if (!cell) continue;
      speedSum += cell[0] * cell[1]; quarters += cell[1]; slow += cell[2];
    }
  }
  return quarters ? { speed: speedSum / quarters, slowShare: slow / quarters, quarters } : null;
}

// Meetpunt herkennen in een vraag: wegnummer, plaats ("bij Sliedrecht", "van Sliedrecht") en richting ("richting Gorinchem").
function matchSite(sites, question) {
  const text = question.toLowerCase().replace('dordecht', 'dordrecht');
  const road = text.match(/\b([an][0-9]{1,3})\b/)?.[1]?.toUpperCase() || '';
  const direction = text.match(/(?:richting|naar)\s+([a-zÀ-ſ\-' ]+?)(?:[?.,!]|\s+(?:op|om|tussen|in|aan|bij|van|elke|en)\b|$)/)?.[1]?.trim() || '';
  let best = null;
  for (const site of sites) {
    const name = site.name.toLowerCase().replace('dordecht', 'dordrecht');
    const [fromPart, toPart = ''] = name.split('->').map((part) => part.trim());
    const fromPlace = fromPart.replace(/^[an][0-9]{1,3}\s*/, '');
    let score = 0;
    if (road && name.startsWith(road.toLowerCase() + ' ')) score += 3;
    else if (road) score -= 5;
    if (fromPlace && text.includes(fromPlace)) score += 3;
    if (direction && toPart && (toPart.startsWith(direction) || direction.startsWith(toPart.split(/[ /]/)[0]))) score += 4;
    else if (toPart && text.includes(toPart.split(/[ /]/)[0])) score += 2;
    if (!best || score > best.score) best = { site, score };
  }
  return best && best.score >= 5 ? best.site : null;
}

const period = () => `${YEARS[0]}–${YEARS[YEARS.length - 1]}`;

const analyses = {
  // Op welk meetpunt rijden op werkdagen de meeste voertuigen, en op welk uur?
  drukste_meetpunt({ sites }) {
    const rows = [];
    for (const site of sites) for (let hour = 0; hour < 24; hour += 1) {
      const value = averageVehicles(site, WORKDAYS, [hour]);
      if (value !== null) rows.push({ site, hour, value });
    }
    rows.sort((a, b) => b.value - a.value);
    const [top] = rows;
    return {
      conclusie: `Op werkdagen rijden de meeste voertuigen op de ${niceName(top.site.name)}, tussen ${hourLabel(top.hour)} en ${hourLabel(top.hour + 1)}: gemiddeld ${fmt(top.value)} voertuigen per uur.`,
      daarna: rows.filter((row) => row.site !== top.site).slice(0, 2).map((row) => `${niceName(row.site.name)} om ${hourLabel(row.hour)}: ${fmt(row.value)} per uur`),
    };
  },

  // Wanneer is het op werkdagen het drukst op één meetpunt: meeste voertuigen en meeste file.
  meetpunt_drukte({ site, speeds }) {
    const perHour = Array.from({ length: 24 }, (_, hour) => ({ hour, vehicles: averageVehicles(site, WORKDAYS, [hour]), speed: speedAt(speeds, site.id, WORKDAYS, hour) }));
    const busiest = perHour.filter((row) => row.vehicles !== null).sort((a, b) => b.vehicles - a.vehicles)[0];
    const result = { meetpunt: niceName(site.name), conclusie_voertuigen: `De meeste voertuigen rijden om ${hourLabel(busiest.hour)}: gemiddeld ${fmt(busiest.vehicles)} per uur op werkdagen.` };
    const withSpeed = perHour.filter((row) => row.speed);
    if (withSpeed.length) {
      const jam = [...withSpeed].sort((a, b) => b.speed.slowShare - a.speed.slowShare)[0];
      result.conclusie_file = jam.speed.slowShare >= 0.1
        ? `De file staat tussen ${hourLabel(jam.hour)} en ${hourLabel(jam.hour + 1)}: gemiddeld ${fmt(jam.speed.speed)} km/u en ${pct(jam.speed.slowShare)} van de kwartieren onder ${SLOW_KMH} km/u.`
        : `Er staat op werkdagen zelden file (nooit meer dan ${pct(jam.speed.slowShare)} van de kwartieren onder ${SLOW_KMH} km/u).`;
      if (jam.hour !== busiest.hour && jam.speed.slowShare >= 0.1) result.let_op = 'Het uur met de meeste voertuigen is niet het uur met de meeste file: bij file rijden er juist minder auto\'s langs het meetpunt.';
    } else result.file = 'Voor dit meetpunt zijn geen snelheidsmetingen beschikbaar.';
    return result;
  },

  // Is het verkeer op één meetpunt toe- of afgenomen?
  meetpunt_jaren({ site }) {
    const years = YEARS.map((year) => {
      const cells = site.years[year];
      const share = cells ? cells.hours / hoursInYear(year) : 0;
      return { year, share, mean: cells && cells.hours ? cells.sum / cells.hours : null };
    });
    const bad = years.filter((row) => row.share < 0.5);
    const gap = site.gaps.filter(([from, to]) => to - from > 30 * 86_400_000).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
    const result = { meetpunt: niceName(site.name) };
    if (bad.length) {
      // Geen gemiddelde tonen voor jaren met te weinig metingen: dat getal zegt niets en leidt tot verkeerde conclusies.
      const good = years.filter((row) => row.share >= 0.1);
      const tiny = years.filter((row) => row.share < 0.1);
      const share = (value) => value < 0.1 ? `${fmt(value * 100, 1)}%` : pct(value);
      result.conclusie = `Een afname is niet aan te tonen, want het meetpunt is ${gap ? `vanaf ${nlDate(gap[0])} afgekeurd` : 'grotendeels afgekeurd'}. Geldige metingen: ${good.map((row) => `${fmt(row.mean)} voertuigen per uur in ${row.year}`).join(' en ')}.${tiny.length ? ` In ${tiny.map((row) => `${row.year} is maar ${share(row.share)}`).join(' en ')} van de metingen geldig.` : ''}`;
      return result;
    }
    result.per_jaar = years.map((row) => `${row.year}: ${fmt(row.mean)} voertuigen per uur`);
    {
      const first = years[0]; const last = years[years.length - 1];
      const change = (last.mean / first.mean - 1) * 100;
      result.conclusie = `Van ${first.year} tot ${last.year} is het verkeer ${change >= 0 ? 'toegenomen' : 'afgenomen'} met ${fmt(Math.abs(change), 1)}% (${fmt(first.mean)} naar ${fmt(last.mean)} voertuigen per uur).`;
    }
    return result;
  },

  // Op welke dag van de week is het het drukst, per weg (A15, A16, N3)?
  drukste_dag({ sites, roads }) {
    const out = {};
    for (const road of roads) {
      const onRoad = sites.filter((site) => site.name.startsWith(`${road} `));
      if (!onRoad.length) continue;
      const days = WEEKDAYS.map((_, day) => {
        let sum = 0; let count = 0;
        for (const site of onRoad) for (const year of YEARS) {
          const cells = site.years[year];
          if (!cells) continue;
          for (let hour = 0; hour < 24; hour += 1) { const [s, c] = cells.slots[day * 24 + hour]; sum += s; count += c; }
        }
        return { day, value: count ? sum / count : 0 };
      });
      const sorted = [...days].sort((a, b) => b.value - a.value);
      // Korte, losse zinnen: een klein model haalt anders de dagen door elkaar.
      const close = sorted[1].value / sorted[0].value > 0.995 ? ` ${WEEKDAYS[sorted[1].day][0].toUpperCase()}${WEEKDAYS[sorted[1].day].slice(1)} is bijna even druk (${fmt(sorted[1].value)}).` : '';
      out[road] = `Drukste dag op de ${road}: ${WEEKDAYS[sorted[0].day]} (${fmt(sorted[0].value)} voertuigen per uur).${close}`;
      out[`${road}_rustig`] = `Rustigste dag op de ${road}: ${WEEKDAYS[sorted[sorted.length - 1].day]}.`;
    }
    return { conclusie: Object.values(out), uitleg: `gemiddelde over alle uren en alle meetpunten op die weg, ${period()}` };
  },

  // Is het verkeer in de regio gegroeid? Alleen meetpunten met een volledige reeks tellen mee.
  regio_jaren({ sites }) {
    const first = YEARS[0]; const last = YEARS[YEARS.length - 1];
    const full = sites.filter((site) => YEARS.every((year) => (site.years[year]?.hours || 0) / hoursInYear(year) >= 0.9));
    const mean = (site, year) => site.years[year].sum / site.years[year].hours;
    const change = (list, a, b) => (list.reduce((s, site) => s + mean(site, b), 0) / list.reduce((s, site) => s + mean(site, a), 0) - 1) * 100;
    const perSite = full.map((site) => ({ site, change: (mean(site, last) / mean(site, first) - 1) * 100 }));
    // Een meetpunt dat sterk afwijkt (bijvoorbeeld door een omleiding of een andere meetopstelling) vertekent het regiocijfer.
    const outliers = perSite.filter((row) => Math.abs(row.change) > 25);
    const kept = full.filter((site) => !outliers.some((row) => row.site === site));
    const perYear = YEARS.map((year) => `${year}: ${fmt(kept.reduce((s, site) => s + mean(site, year), 0) / kept.length)} voertuigen per uur gemiddeld`);
    const byRoad = {};
    for (const row of perSite.filter((r) => !outliers.includes(r))) (byRoad[row.site.name.split(' ')[0]] ||= []).push(row.change);
    const fastest = Object.entries(byRoad).map(([road, list]) => ({ road, min: Math.min(...list), max: Math.max(...list), avg: list.reduce((a, b) => a + b, 0) / list.length })).sort((a, b) => b.avg - a.avg)[0];
    return {
      conclusie: `Van ${first} tot ${last} is het verkeer ${change(kept, first, last) >= 0 ? 'gegroeid' : 'gedaald'} met ${fmt(change(kept, first, last), 1)}% op de ${kept.length} meetpunten met een volledige reeks.`,
      per_jaar: perYear,
      hardste_groei: fastest ? `De ${fastest.road} groeit het hardst: +${fmt(fastest.min)} tot +${fmt(fastest.max)}%.` : '',
      niet_meegeteld: [
        ...sites.filter((site) => !full.includes(site)).map((site) => `${niceName(site.name)} (te weinig geldige metingen)`),
        ...outliers.map((row) => `${niceName(row.site.name)} (wijkt sterk af: ${fmt(row.change)}%)`),
      ],
    };
  },

  // Beste vertrekmoment op een meetpunt rond de spits, op werkdagen.
  vertrekadvies({ site, speeds, fromHour = 12, toHour = 21 }) {
    const hours = [];
    for (let hour = fromHour; hour <= toHour; hour += 1) {
      const value = speedAt(speeds, site.id, WORKDAYS, hour);
      if (value) hours.push({ hour, share: value.slowShare, speed: value.speed });
    }
    if (!hours.length) return { meetpunt: niceName(site.name), fout: 'Voor dit meetpunt zijn geen snelheidsmetingen beschikbaar.' };
    const peak = [...hours].sort((a, b) => b.share - a.share)[0];
    // Vóór de spits: het laatste uur met nog weinig file (< 25%); na de spits: het eerste uur met bijna geen file (< 5%).
    const before = hours.filter((row) => row.hour < peak.hour && row.share < 0.25).pop();
    const after = hours.find((row) => row.hour > peak.hour && row.share < 0.05);
    return {
      meetpunt: niceName(site.name),
      conclusie: `Vertrek ${after ? `na ${hourLabel(after.hour)} (${pct(after.share)} file)` : 'na de avondspits'}${before ? ` of vóór ${hourLabel(before.hour + 1)}` : ''}. Aandeel file per uur: ${hours.filter((row) => row.hour > (before ? before.hour + 1 : peak.hour - 2) && (row.share >= 0.05 || row === after)).map((row) => `${hourLabel(row.hour)} ${pct(row.share)}`).join(', ')}.`,
    };
  },
};

// Welke analyse past bij de vraag? Geeft null als geen enkele past.
function analyse(question) {
  const text = question.toLowerCase();
  let data;
  try { data = loadIntensity(); } catch { return null; }
  const { sites, speeds } = data;
  const site = matchSite(sites, question);
  const roads = [...new Set((text.match(/\b[an][0-9]{1,3}\b/g) || []).map((road) => road.toUpperCase()))];
  const base = { periode: `metingen ${period()}, werkdagen = maandag t/m vrijdag`, bron: 'NDW-meetpunten van Smart Delta (zelfde data als het Power BI-dashboard)' };
  const trend = /gegroeid|groei|afgenomen|toegenomen|afname|toename|gedaald|gestegen|tussen 20[0-9]{2} en 20[0-9]{2}|per jaar|over de jaren/.test(text);
  if (trend) return { ...base, ...(site ? analyses.meetpunt_jaren({ site }) : analyses.regio_jaren({ sites })) };
  if (/welke dag|drukste dag|dag van de week|welke weekdag/.test(text)) return { ...base, ...analyses.drukste_dag({ sites, roads: roads.length ? roads : ['A15', 'A16', 'N3'] }) };
  if (site && /vertrek|beste moment|advies|wanneer kan ik|wanneer moet ik|rijd .*richting/.test(text)) return { ...base, ...analyses.vertrekadvies({ site, speeds }) };
  if (!site && /welk meetpunt|meeste voertuigen|drukste meetpunt|drukste plek|waar is het het drukst/.test(text)) return { ...base, ...analyses.drukste_meetpunt({ sites }) };
  if (site && /druk|file|spits|voertuigen|wanneer/.test(text)) return { ...base, ...analyses.meetpunt_drukte({ site, speeds }) };
  return null;
}

// Leesbaar antwoord van een analyse, zonder dat een taalmodel de cijfers herschrijft (een klein model haalt
// uren en dagen dan door elkaar). Volgorde: conclusies, aanvullende lijsten, bron.
function toText(result) {
  const lines = [];
  const add = (value) => { if (Array.isArray(value)) value.forEach(add); else if (value) lines.push(String(value)); };
  add(result.meetpunt && !String(result.conclusie || '').includes(result.meetpunt) ? `**${result.meetpunt}**` : '');
  add(result.conclusie); add(result.conclusie_voertuigen); add(result.conclusie_file); add(result.let_op); add(result.file); add(result.fout);
  add(result.hardste_groei);
  const list = (title, items) => { if (items?.length) lines.push(`${title}\n${items.map((item) => `- ${item}`).join('\n')}`); };
  list('Daarna het drukst:', result.daarna);
  list('Per jaar:', result.per_jaar);
  list('Niet meegeteld:', result.niet_meegeteld);
  lines.push(`Bron: NDW-meetpunten van Smart Delta, ${result.periode}. Dit zijn historische metingen, geen live verkeer.`);
  return lines.join('\n\n');
}

module.exports = { analyse, toText, matchSite, loadIntensity, YEARS };
