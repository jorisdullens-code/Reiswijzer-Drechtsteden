// OV-reisadvies uit de eigen OpenTripPlanner (map otp/), op de open dienstregeling van OVapi.
// De planner draait los van deze server op 127.0.0.1:8090 (OTP_URL). Staat hij uit, dan meldt
// planTransit dat netjes en valt de site terug op de links naar Google Maps en 9292.

const OTP_URL = () => (process.env.OTP_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const ZONE = 'Europe/Amsterdam';

const QUERY = `query($o: PlanLabeledLocationInput!, $d: PlanLabeledLocationInput!, $t: PlanDateTimeInput!) {
  planConnection(origin: $o, destination: $d, dateTime: $t, first: 6) {
    edges { node {
      start end numberOfTransfers
      legs {
        mode duration distance realTime headsign
        from { name stop { platformCode } }
        to { name stop { platformCode } }
        start { scheduledTime estimated { time delay } }
        end { scheduledTime estimated { time } }
        route { shortName longName agency { name } }
        legGeometry { points }
        alerts { alertHeaderText }
      }
    } }
  }
}`;

// Lokale tijd in Nederland (datum + HH:MM) als ISO-moment met de juiste zomer- of wintertijd.
function amsterdamIso(date, time) {
  for (const offset of ['+01:00', '+02:00']) {
    const iso = `${date}T${time}:00${offset}`;
    const moment = new Date(iso);
    if (!Number.isFinite(moment.getTime())) return null;
    const local = new Intl.DateTimeFormat('nl-NL', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(moment);
    if (local === time) return iso;
  }
  return `${date}T${time}:00+01:00`;
}

const clock = (iso) => new Intl.DateTimeFormat('nl-NL', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const dayKey = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(iso));

// Google-polyline (precisie 5) naar [[lat, lon], …].
function decodePolyline(text) {
  const points = [];
  let index = 0; let lat = 0; let lon = 0;
  while (index < text.length) {
    for (const axis of [0, 1]) {
      let shift = 0; let result = 0; let byte;
      do { byte = text.charCodeAt(index) - 63; index += 1; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < text.length);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta; else lon += delta;
    }
    points.push([lat / 1e5, lon / 1e5]);
  }
  return points;
}

// Houd lange lijnen klein voor de browser: hooguit ongeveer 250 punten per deel.
function thin(points) {
  if (points.length <= 250) return points;
  const step = Math.ceil(points.length / 250);
  const kept = points.filter((_, index) => index % step === 0);
  kept.push(points[points.length - 1]);
  return kept;
}

const MODES = { WALK: 'walk', RAIL: 'rail', BUS: 'bus', TRAM: 'tram', SUBWAY: 'subway', FERRY: 'ferry', COACH: 'bus', TROLLEYBUS: 'bus' };
const durationMinutes = (value) => { const m = /^(-)?PT(?:(\d+)H)?(?:(\d+)M)?/.exec(value || ''); return m ? (m[1] ? -1 : 1) * (Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0; };
const stopName = (place) => (place?.name === 'Origin' ? 'Vertrek' : place?.name === 'Destination' ? 'Bestemming' : place?.name || '');

function publicLeg(leg) {
  const start = leg.start.estimated?.time || leg.start.scheduledTime;
  const end = leg.end.estimated?.time || leg.end.scheduledTime;
  return {
    mode: MODES[leg.mode] || 'other',
    minutes: Math.max(leg.mode === 'WALK' ? 0 : 1, Math.round(leg.duration / 60)),
    distanceM: Math.round(leg.distance || 0),
    from: stopName(leg.from),
    to: stopName(leg.to),
    fromPlatform: leg.from?.stop?.platformCode || '',
    toPlatform: leg.to?.stop?.platformCode || '',
    start: clock(start),
    startIso: start,
    end: clock(end),
    line: leg.route?.shortName || '',
    lineName: leg.route?.longName || '',
    agency: leg.route?.agency?.name || '',
    headsign: leg.headsign || '',
    realTime: Boolean(leg.realTime),
    delayMinutes: leg.realTime ? durationMinutes(leg.start.estimated?.delay) : null,
    alerts: [...new Set((leg.alerts || []).map((alert) => alert.alertHeaderText).filter(Boolean))].slice(0, 2),
    path: leg.legGeometry?.points ? thin(decodePolyline(leg.legGeometry.points)) : [],
  };
}

function publicItinerary(node, requestedDate) {
  const legs = node.legs.map(publicLeg);
  return {
    depart: clock(node.start),
    arrive: clock(node.end),
    departIso: node.start,
    arriveIso: node.end,
    otherDay: dayKey(node.end) !== requestedDate || dayKey(node.start) !== requestedDate,
    minutes: Math.max(1, Math.round((new Date(node.end) - new Date(node.start)) / 60000)),
    transfers: node.numberOfTransfers,
    walkMinutes: legs.filter((leg) => leg.mode === 'walk').reduce((sum, leg) => sum + leg.minutes, 0),
    legs,
  };
}

// planTransit({ origin: [lon, lat], destination: [lon, lat], date: 'JJJJ-MM-DD', time: 'UU:MM', arrive: bool })
// Met moment (ISO) in plaats van time kun je een al verschoven tijdstip meegeven; date blijft de gevraagde reisdag.
//   → { status: 'ok', itineraries: [...] }
//   of { status: 'offline' | 'no_journey' | 'walk_only' | 'error', itineraries: [] }
async function planTransit({ origin, destination, date, time, arrive, moment: givenMoment }) {
  const moment = givenMoment || amsterdamIso(date, time);
  if (!moment) return { status: 'error', itineraries: [] };
  const place = ([lon, lat]) => ({ location: { coordinate: { latitude: lat, longitude: lon } } });
  const body = { query: QUERY, variables: { o: place(origin), d: place(destination), t: arrive ? { latestArrival: moment } : { earliestDeparture: moment } } };
  let json;
  try {
    const response = await fetch(`${OTP_URL()}/otp/gtfs/v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { status: 'error', itineraries: [] };
    json = await response.json();
  } catch {
    return { status: 'offline', itineraries: [] };
  }
  if (json.errors?.length || !json.data?.planConnection) return { status: 'error', itineraries: [] };
  const all = json.data.planConnection.edges.map((edge) => publicItinerary(edge.node, date));
  const itineraries = all.filter((itinerary) => itinerary.legs.some((leg) => leg.mode !== 'walk'));
  if (!itineraries.length) {
    const walk = all[0];
    return walk ? { status: 'walk_only', walkMinutes: walk.minutes, itineraries: [] } : { status: 'no_journey', itineraries: [] };
  }
  // Vertrekken om: vroegste aankomst eerst. Aankomen om: laatste vertrek eerst.
  itineraries.sort((a, b) => (arrive ? new Date(b.departIso) - new Date(a.departIso) : new Date(a.arriveIso) - new Date(b.arriveIso)) || a.minutes - b.minutes);
  return { status: 'ok', itineraries: itineraries.slice(0, 3) };
}

module.exports = { planTransit, amsterdamIso, clock };
