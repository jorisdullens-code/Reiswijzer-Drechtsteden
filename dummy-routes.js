// Voorbeeldtrajecten voor OV, waterbus, P+R en deelfiets uit de dummydataset (data/dummy/reisplanner.json).
// De dataset bevat vaste trajecten tussen vaste punten. Hier zoeken we de trajecten die passen bij het
// vertrek en de bestemming van de reiziger en vullen we het stuk ervoor en erna aan (lopen, of rijden naar de P+R).
// Alles wat hieruit komt is voorbeelddata: de site toont het altijd met het label "Voorbeelddata".
const fs = require('node:fs');
const path = require('node:path');

const DATA_FILE = path.join(__dirname, 'data', 'dummy', 'reisplanner.json');
const MAX_WALK_KM = 1.6; // hemelsbreed, ongeveer 25 minuten lopen
const MAX_DRIVE_KM = 25; // hemelsbreed naar een P+R
const WALK_KMH = 4.8;
const DETOUR = 1.3; // lopen gaat niet in een rechte lijn

const LABELS = {
  trein: 'Trein', bus: 'Bus', waterbus: 'Waterbus', pr: 'P+R-bus',
  trein_deelfiets: 'Trein + deelfiets', bus_deelfiets: 'Bus + deelfiets', pr_deelfiets: 'P+R + deelfiets',
};
const LEG_MODES = { wandelen: 'walk', overstap: 'transfer', deelfiets: 'bike', trein: 'train', bus: 'bus', waterbus: 'water' };

let cache = null;
function load() {
  const stat = fs.statSync(DATA_FILE);
  if (cache?.mtime === stat.mtimeMs) return cache;
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const places = new Map(data.locations.map((location) => [location.id, location]));
  for (const hub of data.bike_hubs || []) {
    const at = places.get(hub.location_id);
    if (at) places.set(hub.id, { ...hub, lat: at.lat, lon: at.lon });
  }
  cache = { mtime: stat.mtimeMs, data, places };
  return cache;
}

function km([lon1, lat1], [lon2, lat2]) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

const walkMinutes = (distanceKm) => Math.max(1, Math.round(((distanceKm * DETOUR) / WALK_KMH) * 60));
const point = (place) => ({ name: place.name.replace(/ \((Waterbus)\)$/, ''), coordinates: [place.lon, place.lat] });

// Zoekt de voorbeeldtrajecten bij een reis. driveSummary(from, to) geeft { durationS, distanceM } (ORS).
async function matchRoutes({ origin, destination, driveSummary }) {
  const { data, places } = load();
  const tripKm = km(origin, destination);
  const found = [];
  for (const route of data.routes) {
    const start = places.get(route.from);
    const end = places.get(route.to);
    if (!start || !end) continue;
    const startXY = [start.lon, start.lat];
    const endXY = [end.lon, end.lat];
    const egressKm = km(endXY, destination);
    // P+R aan het begin (heenreis: rijden naar de P+R) of aan het eind (terugreis: van de P+R naar huis rijden).
    const parkLast = route.category === 'pr_deelfiets' && route.to.startsWith('PR-');
    const parkFirst = route.category === 'pr_deelfiets' && !parkLast;
    if (parkLast) {
      // De P+R moet ongeveer onderweg liggen en je rijdt minstens 1 km naar je bestemming.
      if (egressKm < 1 || egressKm > MAX_DRIVE_KM || km(origin, endXY) + egressKm > tripKm * 1.6 + 3) continue;
    } else if (egressKm > MAX_WALK_KM) continue;
    const accessKm = km(origin, startXY);
    let access = null;
    if (parkFirst) {
      // Je rijdt naar de P+R. Die moet ongeveer onderweg liggen, niet de andere kant op.
      // Sta je al bij de P+R (binnen 1 km), dan is een P+R-reis geen zinnige keuze.
      if (accessKm < 1 || accessKm > MAX_DRIVE_KM || accessKm + km(startXY, destination) > tripKm * 1.6 + 3) continue;
      {
        try {
          const drive = await driveSummary(origin, startXY);
          access = { mode: 'car', minutes: Math.max(1, Math.round(drive.durationS / 60)), distanceKm: drive.distanceM / 1000, from: { name: 'Je vertrekpunt', coordinates: origin }, to: point(start) };
        } catch { continue; }
      }
    } else {
      if (accessKm > MAX_WALK_KM) continue;
      if (accessKm >= 0.15) access = { mode: 'walk', minutes: walkMinutes(accessKm), distanceKm: accessKm * DETOUR, from: { name: 'Je vertrekpunt', coordinates: origin }, to: point(start) };
    }
    // Een traject dat je de verkeerde kant op stuurt (verder van je bestemming dan je begon) slaan we over.
    if (km(startXY, destination) > tripKm + 1.5 && !parkFirst && !parkLast) continue;
    let egress = null;
    if (parkLast) {
      try {
        const drive = await driveSummary(endXY, destination);
        egress = { mode: 'car', minutes: Math.max(1, Math.round(drive.durationS / 60)), distanceKm: drive.distanceM / 1000, from: point(end), to: { name: 'Je bestemming', coordinates: destination } };
      } catch { continue; }
    } else if (egressKm >= 0.15) {
      egress = { mode: 'walk', minutes: walkMinutes(egressKm), distanceKm: egressKm * DETOUR, from: point(end), to: { name: 'Je bestemming', coordinates: destination } };
    }
    const steps = [];
    if (access) steps.push(access);
    for (const leg of route.legs) {
      const from = places.get(leg.from);
      const to = places.get(leg.to);
      steps.push({
        mode: LEG_MODES[leg.mode] || 'other',
        minutes: leg.duration_min,
        line: leg.line || null,
        note: leg.note || null,
        via: [].concat(leg.via || []).map((id) => places.get(id)?.name).filter(Boolean).join(', ') || null,
        distanceKm: Number.isFinite(leg.distance_km) ? leg.distance_km : Number.isFinite(leg.distance_m) ? leg.distance_m / 1000 : null,
        bikes: leg.bikes_at_pickup || null,
        from: from ? point(from) : null,
        to: to ? point(to) : null,
      });
    }
    if (egress) steps.push(egress);
    const extra = (access?.minutes || 0) + (egress?.minutes || 0);
    // De voorbeeldvertrektijden horen bij de eerste rit met trein, bus of waterbus. Tot daar ben je zoveel minuten onderweg.
    const firstRide = route.legs.findIndex((leg) => ['trein', 'bus', 'waterbus'].includes(leg.mode));
    const toFirstRide = firstRide < 0 ? null : (access?.minutes || 0) + route.legs.slice(0, firstRide).reduce((sum, leg) => sum + (leg.duration_min || 0), 0);
    const core = route.avg_duration_min ?? route.total_duration_min;
    const range = Array.isArray(route.duration_range_min) ? route.duration_range_min.map((value) => value + extra) : null;
    const usesTrain = route.legs.some((leg) => leg.mode === 'trein');
    found.push({
      id: route.id,
      category: route.category,
      label: parkLast ? (usesTrain ? 'Deelfiets + trein + P+R' : 'Deelfiets + P+R') : route.category === 'pr_deelfiets' && usesTrain ? 'P+R + trein + deelfiets' : LABELS[route.category] || 'Voorbeeldreis',
      title: route.title,
      minutes: core + extra,
      range,
      frequencyPerHour: route.frequency_per_hour ?? null,
      departures: firstRide < 0 ? [] : route.sample_departures || [],
      toFirstRide,
      note: route.note || null,
      addedBy: route.added_by || null,
      // Staat (een deel van) het traject op de weg? Alleen dan telt de spits (zie minutesAt op de site).
      roadLegs: route.legs.some((leg) => leg.mode === 'bus'),
      steps,
      bikes: route.bike_availability || (route.bike_hub_at_destination ? [route.bike_hub_at_destination] : []),
      destination: !parkLast && end.employees_estimate ? { name: end.name, employees: end.employees_estimate, note: end.employer_note || null } : null,
      // Alleen trein of bus: dat kan de echte OV-planner ook. Dan gaat de echte reis voor.
      overlapsTransit: ['trein', 'bus', 'pr'].includes(route.category),
      waterbus: route.category === 'waterbus',
    });
  }
  // Per soort de snelste, en hoogstens vier ketens plus één waterbus.
  const best = new Map();
  for (const option of found.sort((a, b) => a.minutes - b.minutes)) if (!best.has(option.label)) best.set(option.label, option);
  const list = [...best.values()];
  const waterbus = list.find((option) => option.waterbus) || null;
  return {
    enabled: true,
    disclaimer: data.meta?.disclaimer || 'Voorbeelddata',
    version: data.meta?.version || null,
    options: list.filter((option) => !option.waterbus).slice(0, 4),
    waterbus,
  };
}

module.exports = { matchRoutes };
