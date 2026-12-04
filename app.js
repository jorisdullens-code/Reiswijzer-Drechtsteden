const places = [
  { name: 'Dordrecht', x: 194, y: 246 },
  { name: 'Zwijndrecht', x: 125, y: 232 },
  { name: 'Papendrecht', x: 351, y: 245 },
  { name: 'Sliedrecht', x: 500, y: 264 },
  { name: 'Alblasserdam', x: 287, y: 210 },
  { name: 'Hendrik-Ido-Ambacht', x: 230, y: 200 },
  { name: 'Hardinxveld-Giessendam', x: 606, y: 260 },
];

const originInput = document.querySelector('#origin');
const destinationInput = document.querySelector('#destination');
const travelDate = document.querySelector('#travelDate');
const travelTime = document.querySelector('#travelTime');
const toast = document.querySelector('#toast');
let toastTimer;
let mapsProvider = { enabled: false };
const suggestionTimers = new Map();
let routePreviewTimer;
let routePreviewSequence = 0;
let lastPlannedRouteFeature = null;
let activeForecast = null;
let plannedClosures = null;
let closuresLoadPromise = null;
let alternativeRouteVisible = false;
let activeMode = 'car';
let hasPlannedJourney = false;
let carBaseMinutes = null;
let carClosure = null; // { count, detourMinutes, detourKm }: afsluitingen die echt op de autoroute liggen
let hasCarForecast = false;
let hasCarDelay = false;
let hasCarRouteClosure = false;
let donkeyAvailabilitySequence = 0;
let latestDonkeyAvailability = null;
const carRouteBlue = '#2869a8';
const carRouteRed = '#e64132';

// Drukte per stuk route, uit de historische verwachting per meetpunt.
// Klopt met de status: bij minder dan 3 min extra is alles groen. Anders bepaalt de snelheid
// ten opzichte van normaal de kleur: < 60% druk (rood), < 85% drukker (oranje), anders rustig.
function trafficSegments() {
  if (!hasCarForecast || !Array.isArray(activeForecast?.sites)) return null;
  const totalExtra = Math.round(activeForecast.extraMinutes);
  const around = depTime();
  const segments = activeForecast.sites.filter((site) => Number.isFinite(site.startKm) && Number.isFinite(site.endKm) && site.endKm > site.startKm).map((site) => {
    const ratio = site.baselineKmh > 0 ? site.speedKmh / site.baselineKmh : 1;
    const extra = site.coveredKm * 60 * Math.max(0, 1 / site.speedKmh - 1 / site.baselineKmh);
    const level = totalExtra < 3 ? 'calm' : ratio < 0.6 ? 'busy' : ratio < 0.85 ? 'busier' : 'calm';
    const word = { calm: 'Rustig', busier: 'Drukker dan normaal', busy: 'Druk' }[level];
    return { ...site, level, extra, label: `${word} rond ${around}: gemiddeld ${Math.round(site.speedKmh)} km/u (normaal ${Math.round(site.baselineKmh)} km/u)${extra >= 0.5 ? ` · ongeveer +${Math.round(extra)} min` : ''}` };
  });
  if (!segments.length) return null;
  const worst = segments.filter((segment) => segment.level !== 'calm').sort((a, b) => b.extra - a.extra)[0];
  const hotspot = worst ? { ...worst, text: `Drukste punt${worst.extra >= 0.5 ? ` · +${Math.round(worst.extra)} min` : ''}` } : null;
  return { segments, hotspot };
}

function updateCarRouteLine() {
  if (activeMode !== 'car') return;
  const traffic = trafficSegments();
  if (traffic && lastPlannedRouteFeature) {
    mapsProvider.setRouteColor?.(carRouteBlue, 'Geen meting');
    mapsProvider.showTrafficSegments?.(lastPlannedRouteFeature, traffic.segments, traffic.hotspot);
    const status = document.querySelector('#routeMapStatus');
    if (status) status.textContent = `Kleuren: verwachte drukte rond ${depTime()} (historisch)`;
    return;
  }
  mapsProvider.clearTrafficSegments?.();
  const delayed = hasCarDelay || hasCarRouteClosure;
  const color = delayed ? carRouteRed : carRouteBlue;
  const label = delayed ? 'Autoroute · vertraging' : 'Autoroute';
  mapsProvider.setRouteColor?.(color, label);
  const status = document.querySelector('#routeMapStatus');
  if (!status) return;
  status.textContent = delayed
    ? 'Rode lijn: vertraging of afsluiting verwacht'
    : hasCarForecast
      ? 'Blauwe lijn: geen extra vertraging verwacht'
      : 'Blauwe lijn: autoroute';
}

document.querySelector('#placeSuggestions').innerHTML = places.map(({ name }) => `<option value="${name}"></option>`).join('');
// Vertrekmoment: standaard nu. Zolang de gebruiker datum of tijd niet zelf aanpast, schuift het mee met de klok.
let departureEdited = false;
function setDepartureToNow() {
  const now = new Date();
  travelDate.value = now.toLocaleDateString('en-CA');
  travelTime.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  document.dispatchEvent(new CustomEvent('departure-updated'));
}
setDepartureToNow();

// Tijdkeuze: 'depart' (vertrekken om) of 'arrive' (aankomen om). Bij 'arrive' is het ingevulde moment de
// aankomsttijd en rekent elke optie terug naar een eigen vertrektijd. De auto krijgt dan een eigen
// vertrekmoment (carDepartureOverride), waarop drukte en afsluitingen worden berekend.
let timeMode = 'depart';
let carDepartureOverride = null;
function shiftedMoment(date, time, minutes) {
  const moment = new Date(`${date}T${time || '08:30'}:00`);
  moment.setMinutes(moment.getMinutes() + minutes);
  return { date: moment.toLocaleDateString('en-CA'), time: `${String(moment.getHours()).padStart(2, '0')}:${String(moment.getMinutes()).padStart(2, '0')}` };
}
const depDate = () => (timeMode === 'arrive' && carDepartureOverride ? carDepartureOverride.date : travelDate.value);
const depTime = () => (timeMode === 'arrive' && carDepartureOverride ? carDepartureOverride.time : (travelTime.value || '08:30'));

function setTimeMode(mode) {
  timeMode = mode === 'arrive' ? 'arrive' : 'depart';
  carDepartureOverride = null;
  document.body.dataset.timeMode = timeMode;
  document.querySelectorAll('.time-mode button').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.timeMode === timeMode)));
  document.querySelector('#dateLabel').textContent = timeMode === 'arrive' ? 'AANKOMSTDATUM' : 'VERTREKDATUM';
  document.querySelector('#timeLabel').textContent = timeMode === 'arrive' ? 'AANKOMSTTIJD' : 'VERTREKTIJD';
  travelDate.setAttribute('aria-label', timeMode === 'arrive' ? 'Aankomstdatum' : 'Vertrekdatum');
  travelTime.setAttribute('aria-label', timeMode === 'arrive' ? 'Aankomsttijd' : 'Vertrektijd');
  // Een aankomsttijd kies je zelf; die loopt niet mee met de klok.
  if (timeMode === 'arrive') departureEdited = true;
}

setInterval(() => { if (!departureEdited && document.body.dataset.view !== 'detail' && document.body.dataset.view !== 'results') setDepartureToNow(); }, 60_000);

function placeFor(value) {
  const normalized = value.trim().toLocaleLowerCase('nl');
  return places.find(({ name }) => name.toLocaleLowerCase('nl') === normalized);
}

function dateLabel() {
  const date = new Date(`${travelDate.value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return 'DEZE DAG';
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return 'VANDAAG';
  if (date.toDateString() === tomorrow.toDateString()) return 'MORGEN';
  return new Intl.DateTimeFormat('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }).format(date).toUpperCase();
}

function redraw() {
  const originName = originInput.value.trim() || 'Vertrekpunt';
  const destinationName = destinationInput.value.trim() || 'Bestemming';
  const origin = placeFor(originName) || places[0];
  const destination = placeFor(destinationName) || places[3];
  const midpointX = (origin.x + destination.x) / 2;
  const midpointY = Math.min(origin.y, destination.y) - 22;
  document.querySelector('#routeLine').setAttribute('d', `M${origin.x} ${origin.y} Q${midpointX} ${midpointY} ${destination.x} ${destination.y}`);
  document.querySelector('#forecastDay').textContent = dateLabel();
  const [hour, minute] = depTime().split(':').map(Number);
  document.querySelector('#chartMarker').style.left = `${Math.max(0, Math.min(100, ((hour * 60 + minute) / 1440) * 100))}%`;
  document.querySelector('#chartMarker span').textContent = depTime();
}

function drawForecastCurve(curve, selectedTime) {
  const values = curve || [];
  const pressureHeight = (pressure) => Math.max(4, (Math.max(0, Math.min(100, pressure)) / 100) * 108);
  const speeds = values.map((point) => point?.averageSpeedKmh).filter(Number.isFinite);
  const observedMin = speeds.length ? Math.min(...speeds) : 0;
  const observedMax = speeds.length ? Math.max(...speeds) : 0;
  const speedPadding = Math.max(3, (observedMax - observedMin) * 0.08);
  const speedMin = Math.max(0, observedMin - speedPadding);
  const speedMax = observedMax + speedPadding || 1;
  const speedMid = (speedMin + speedMax) / 2;
  const speedY = (speed) => 132 - ((speed - speedMin) / Math.max(speedMax - speedMin, 1)) * 108;
  const points = values.map((point, index) => {
    if (!Number.isFinite(point?.averageSpeedKmh)) return null;
    const x = ((index + 0.5) / 24) * 600;
    const y = speedY(point.averageSpeedKmh);
    return { x, y, point, index };
  });
  // Balken tonen de verwachte extra reistijd per uur (minuten), niet een relatieve drukte: zo zegt de
  // grafiek hetzelfde als de reistijd erboven.
  const extras = values.map((point) => Number(point?.extraMinutes)).filter(Number.isFinite);
  const extraScale = Math.max(10, Math.ceil(Math.max(0, ...extras) / 5) * 5);
  const axisLabels = document.querySelectorAll('.chart-ylabels span');
  if (axisLabels.length === 3) [`${extraScale} min`, `${Math.round(extraScale / 2)} min`, '0 min'].forEach((text, index) => { axisLabels[index].textContent = text; });
  const barLayer = document.querySelector('#chartBars');
  barLayer.replaceChildren();
  values.forEach((point, index) => {
    if (!Number.isFinite(point?.extraMinutes)) return;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const extra = Math.max(0, Number(point.extraMinutes));
    const pressure = Math.min(100, (extra / extraScale) * 100);
    const height = pressureHeight(pressure);
    const x = (index / 24) * 600 + 4.5;
    rect.setAttribute('x', x.toFixed(1));
    rect.setAttribute('y', (132 - height).toFixed(1));
    rect.setAttribute('width', '16');
    rect.setAttribute('height', height.toFixed(1));
    rect.setAttribute('rx', '3');
    rect.setAttribute('fill', extra >= 10 ? '#d9534a' : extra >= 3 ? '#f0a04b' : '#8fcfa8');
    rect.setAttribute('class', 'chart-bar');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    const period = extra >= 0.5 ? `ongeveer ${Math.round(extra)} min extra` : 'geen vertraging';
    const speed = Number.isFinite(point.averageSpeedKmh) ? ` · routesnelheid ${Math.round(point.averageSpeedKmh)} km/u` : '';
    title.textContent = `${String(index).padStart(2, '0')}:00 · ${period}${speed}`;
    rect.append(title);
    barLayer.append(rect);
  });
  let line = '';
  let segmentOpen = false;
  points.forEach((item) => {
    if (!item) { segmentOpen = false; return; }
    line += `${segmentOpen ? 'L' : 'M'}${item.x.toFixed(1)},${item.y.toFixed(1)} `;
    segmentOpen = true;
  });
  document.querySelector('#chartPath').setAttribute('d', line.trim() || 'M0,132 L600,132');
  document.querySelector('#chartFill').setAttribute('d', '');
  document.querySelector('#chartSpeedMax').textContent = speeds.length ? `${Math.round(speedMax)} km/u` : '—';
  document.querySelector('#chartSpeedMid').textContent = speeds.length ? `${Math.round(speedMid)} km/u` : '—';
  document.querySelector('#chartSpeedMin').textContent = speeds.length ? `${Math.round(speedMin)} km/u` : '—';
  const pointLayer = document.querySelector('#chartPoints');
  pointLayer.replaceChildren();
  points.forEach((item) => {
    if (!item) return;
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', item.x.toFixed(1));
    circle.setAttribute('cy', item.y.toFixed(1));
    circle.setAttribute('r', '2.7');
    circle.setAttribute('class', 'chart-point');
    const siteSpeeds = Array.isArray(item.point.siteSpeeds) ? item.point.siteSpeeds : [];
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    const period = item.point.trafficIndex >= 70 ? 'relatief druk' : item.point.trafficIndex >= 35 ? 'gemiddelde drukte' : 'relatief rustig';
    const pointSpeeds = siteSpeeds.map((site) => `${site.name}: ${Math.round(site.speedKmh)} km/u`).join('; ');
    title.textContent = `${String(item.index).padStart(2, '0')}:00 · routesnelheid ${Math.round(item.point.averageSpeedKmh)} km/u · ${period}${pointSpeeds ? ` · Meetpunten: ${pointSpeeds}` : ''}`;
    circle.append(title);
    pointLayer.append(circle);
  });
  const [hour, minute] = selectedTime.split(':').map(Number);
  const slotMinute = hour * 60 + minute;
  const markerPercent = Math.max(0, Math.min(100, (slotMinute / 1440) * 100));
  document.querySelector('#chartMarker').style.left = `${markerPercent}%`;
  document.querySelector('#chartMarker span').textContent = selectedTime;
  const curveIndex = Math.max(0, Math.min(values.length - 1, Math.floor(slotMinute / 60)));
  const pressure = Math.min(100, (Math.max(0, Number(values[curveIndex]?.extraMinutes) || 0) / extraScale) * 100);
  document.querySelector('#chartMarker i').style.top = `${Math.max(8, 88 - (pressure / 100) * 70)}%`;
  const selectedPoint = values[curveIndex];
  const detailHeading = document.querySelector('#chartPointHeading');
  const detailList = document.querySelector('#chartPointList');
  const detailPanel = document.querySelector('#chartPointDetails');
  const siteSpeeds = Array.isArray(selectedPoint?.siteSpeeds) ? selectedPoint.siteSpeeds : [];
  detailPanel.hidden = !siteSpeeds.length;
  detailHeading.textContent = `Gemiddelde snelheid op meetpunten · ${String(curveIndex).padStart(2, '0')}:00–${String((curveIndex + 1) % 24).padStart(2, '0')}:00`;
  detailList.replaceChildren();
  siteSpeeds.forEach((site) => {
    const item = document.createElement('span');
    item.className = 'chart-site-speed';
    const name = document.createElement('span');
    name.textContent = site.name;
    const speed = document.createElement('strong');
    speed.textContent = `${Math.round(site.speedKmh)} km/u`;
    item.append(name, speed);
    detailList.append(item);
  });
}

function setTrafficStatus(title, description, state = 'unknown') {
  const summary = document.querySelector('.traffic-summary');
  summary.classList.remove('is-unknown', 'is-normal', 'is-light', 'is-busy', 'is-closure');
  summary.classList.add(`is-${state}`);
  document.querySelector('#trafficStatus').textContent = title;
  document.querySelector('#trafficDescription').textContent = description;
}

function resetForecastDisplay(message = 'Kies ‘Toon je reis’ voor reistijd en afsluitingen.') {
  activeForecast = null;
  hasCarForecast = false;
  hasCarDelay = false;
  hasCarRouteClosure = false;
  setSelectedMode('car');
  setModePresentation('car');
  updateCarRouteLine();
  document.querySelector('#routeImpact').hidden = true;
  document.querySelector('#routeImpactList').hidden = true;
  document.querySelector('#toggleRouteDetails').hidden = true;
  document.querySelector('#toggleRouteDetails').setAttribute('aria-expanded', 'false');
  document.querySelector('#routeAlternative').hidden = true;
  document.querySelector('#toggleAlternativeRoute').hidden = true;
  alternativeRouteVisible = false;
  mapsProvider.clearRouteClosures?.();
  mapsProvider.clearAlternativeRoute?.();
  setTrafficStatus('Klaar om te plannen', message);
  document.querySelector('#extraTravelTime').textContent = '— min';
  document.querySelector('#extraTravelTimeNote').textContent = 'De schatting verschijnt na het berekenen van je route';
  document.querySelector('#confidenceNote').textContent = 'Historische verwachting · geen live verkeer';
  document.querySelector('#trafficWave').classList.remove('has-forecast');
  document.querySelector('#chartEmpty').textContent = 'Bereken je autoroute om de historische drukte per uur te bekijken.';
  document.querySelector('#chartEmpty').hidden = false;
  document.querySelector('#chartBody').hidden = true;
  document.querySelector('#chartPath').setAttribute('d', '');
  document.querySelector('#chartFill').setAttribute('d', '');
  document.querySelector('#chartBars').replaceChildren();
  document.querySelector('#chartPoints').replaceChildren();
  document.querySelector('#chartPointDetails').hidden = true;
  document.querySelector('#carDuration').innerHTML = '— <small>min</small>';
  document.querySelector('#carDistance').textContent = 'Na routeberekening';
  document.querySelector('#cardTraffic').textContent = 'Gebaseerd op meetpunten dichtbij je route';
  document.querySelector('#bikeDuration').innerHTML = '— <small>min</small>';
  document.querySelector('#bikeDistance').textContent = 'Na routeberekening';
  document.querySelector('#bikeMeta').textContent = 'Fietsroute via OpenStreetMap';
  document.querySelector('#parkDuration').innerHTML = '— <small>min</small>';
  document.querySelector('#parkDistance').textContent = 'Auto naar P+R';
  document.querySelector('#parkMeta').textContent = 'Kies je reis om een P+R te zoeken';
  document.querySelector('#parkPanel').hidden = true;
  parkContext = null;
  carBaseMinutes = null;
  carClosure = null;
  ['#carArrival', '#bikeArrival', '#parkArrival'].forEach((selector) => { document.querySelector(selector).textContent = ''; });
  document.querySelector('#cardTraffic').textContent = '';
  document.querySelector('#betterTime').hidden = true;
  document.querySelectorAll('.option-card.is-fastest').forEach((card) => card.classList.remove('is-fastest'));
  document.querySelector('#sourceNote').textContent = 'Schatting uit historische meetdata (2022–2026), geen live autoverkeer.';
  document.querySelector('.forecast-chip').innerHTML = '<i></i> Historische verwachting · meetdata 2022–2026';
  drawForecastCurve([], depTime());
}

function setSelectedMode(mode) {
  activeMode = mode;
  document.querySelectorAll('.option-card[data-mode]').forEach((card) => {
    card.setAttribute('aria-pressed', String(card.dataset.mode === mode));
  });
}

function setModeLink(selector, href, label) {
  const link = document.querySelector(selector);
  link.href = href || '#';
  link.textContent = label || '';
  link.hidden = !href;
}

function formatDonkeyDistance(meters) {
  return meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

function formatDonkeyUpdatedAt(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit' }).format(date);
}

function resetDonkeyAvailability(message = 'Donkey-fietsen laden na adreskeuze') {
  donkeyAvailabilitySequence += 1;
  latestDonkeyAvailability = null;
  const meta = document.querySelector('#transitBikeMeta');
  meta.textContent = message;
  meta.dataset.state = 'loading';
  document.querySelector('#transitBikeUpdated').textContent = '';
  document.querySelector('#transitBikeSummary').textContent = message;
  document.querySelector('#transitBikeHubs').replaceChildren();
}

function showDonkeyAvailability(data) {
  latestDonkeyAvailability = data;
  const meta = document.querySelector('#transitBikeMeta');
  const hubs = Array.isArray(data.hubs) ? data.hubs : [];
  const nearestAvailable = hubs.find((hub) => Number(hub.bikesAvailable) > 0);
  const nearestHub = hubs[0];
  const countWithinOneKm = Number(data.availableWithinOneKm) || 0;
  const knownNearHubs = hubs.filter((hub) => hub.distanceMeters <= 1000 && hub.bikesAvailable !== null);
  let cardMessage = 'Reistijd bekijken via 9292 of Google Maps';
  let state = 'unknown';
  if (countWithinOneKm > 0) {
    cardMessage = `${countWithinOneKm} Donkey-fiets${countWithinOneKm === 1 ? '' : 'en'} binnen 1 km`;
    state = 'available';
  } else if (nearestAvailable) {
    cardMessage = `Geen binnen 1 km · ${nearestAvailable.name} (${formatDonkeyDistance(nearestAvailable.distanceMeters)})`;
    state = 'available';
  } else if (!hubs.length) {
    cardMessage = 'Reistijd bekijken via 9292 of Google Maps';
    state = 'none';
  } else if (knownNearHubs.length && knownNearHubs.every((hub) => Number(hub.bikesAvailable) === 0)) {
    cardMessage = 'Geen fietsen gemeld binnen 1 km';
    state = 'none';
  }
  meta.textContent = cardMessage;
  meta.dataset.state = state;
  // De OV-reis zelf gaat voor in de optierij; de Donkey-fietsen staan in de details.
  if (transitPlan) showTransitCard();

  const updatedAt = formatDonkeyUpdatedAt(data.fetchedAt);
  document.querySelector('#transitBikeUpdated').textContent = updatedAt ? `Live · ${updatedAt}` : 'Live bijgewerkt';
  const destinationLabel = destinationInput.value.trim() || 'je bestemming';
  const knownHubs = hubs.filter((hub) => hub.bikesAvailable !== null);
  const summary = countWithinOneKm
    ? `${countWithinOneKm} fiets${countWithinOneKm === 1 ? '' : 'en'} beschikbaar op Donkey-hubs binnen 1 km van ${destinationLabel}.`
    : nearestAvailable
      ? `Geen fiets binnen 1 km. De dichtstbijzijnde hub met fietsen is ${nearestAvailable.name}, op ${formatDonkeyDistance(nearestAvailable.distanceMeters)}.`
      : nearestHub && knownHubs.length
        ? 'Er staan nu geen fietsen gemeld bij de hubs binnen 1,5 km van je bestemming.'
        : nearestHub
          ? 'De hubs zijn gevonden, maar Donkey meldt voor deze locaties geen beschikbaarheidsaantal.'
        : 'Er is geen Donkey-hub gevonden binnen 1,5 km van je bestemming.';
  document.querySelector('#transitBikeSummary').textContent = summary;
  const list = document.querySelector('#transitBikeHubs');
  list.replaceChildren();
  hubs.forEach((hub) => {
    const item = document.createElement('li');
    const description = document.createElement('span');
    const countText = hub.bikesAvailable === null ? 'status onbekend' : `${hub.bikesAvailable} beschikbaar`;
    description.textContent = `${hub.name} · ${countText} · ${formatDonkeyDistance(hub.distanceMeters)} hemelsbreed`;
    const link = document.createElement('a');
    link.href = hub.rentalUrl || `https://dnky.bike/deeplink_hubs?hub_id=${encodeURIComponent(hub.id)}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Bekijk';
    link.setAttribute('aria-label', `Bekijk Donkey-hub ${hub.name}`);
    item.append(description, link);
    list.append(item);
  });
}

async function loadDonkeyAvailability(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2 || !coordinates.slice(0, 2).every(Number.isFinite)) return null;
  const requestNumber = ++donkeyAvailabilitySequence;
  const meta = document.querySelector('#transitBikeMeta');
  meta.textContent = 'Beschikbaarheid bij bestemming ophalen…';
  meta.dataset.state = 'loading';
  if (activeMode === 'transit') {
    document.querySelector('#transitBikePanel').hidden = false;
    document.querySelector('#transitBikeSummary').textContent = 'Actuele Donkey-fietsen bij je bestemming ophalen…';
  }
  try {
    const response = await fetch(`/api/donkey-availability?lat=${encodeURIComponent(coordinates[1])}&lon=${encodeURIComponent(coordinates[0])}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Fietsstatus ophalen is niet gelukt.');
    if (requestNumber !== donkeyAvailabilitySequence) return null;
    showDonkeyAvailability(data);
    return data;
  } catch (error) {
    if (requestNumber !== donkeyAvailabilitySequence) return null;
    latestDonkeyAvailability = null;
    meta.textContent = 'Donkey-beschikbaarheid nu niet beschikbaar';
    meta.dataset.state = 'unknown';
    document.querySelector('#transitBikeUpdated').textContent = '';
    document.querySelector('#transitBikeSummary').textContent = error.message || 'De actuele fietsstatus kan nu niet worden opgehaald.';
    document.querySelector('#transitBikeHubs').replaceChildren();
    return null;
  }
}

function setModePresentation(mode) {
  const isCar = mode === 'car';
  const demo = window.reiswijzerVoorbeeld?.heading(mode);
  document.querySelector('#forecastModeLabel').textContent = demo ? 'VOORBEELD' : ({ car: 'AUTO', bike: 'FIETS', transit: 'OV', park: 'P+R + TREIN', ferry: 'VEERPONT' })[mode] || 'REIS';
  document.querySelector('#journeyHeading').textContent = demo || ({ car: 'Met de auto', bike: 'Met de fiets', transit: 'Met het OV', park: 'Parkeer & reis', ferry: 'Met de veerpont' })[mode] || 'Jouw traject';
  // Voorbeelddata altijd duidelijk zichtbaar: gele balk bovenaan en een eigen paneel.
  document.querySelector('#voorbeeldDetailBanner').hidden = !demo;
  document.querySelector('#voorbeeldPanel').hidden = true;
  document.querySelector('#blockAbout').hidden = !isCar;
  document.querySelector('.delay-summary').hidden = !isCar;
  document.querySelector('.chart-wrap').hidden = !isCar;
  document.querySelector('#sourceNote').hidden = !isCar;
  document.querySelector('#routeImpact').hidden = !isCar || document.querySelector('#routeImpactTitle').textContent === 'Afsluitingen op jouw traject';
  document.querySelector('#routeAlternative').hidden = !isCar || !carClosure?.count;
  document.querySelector('#confidenceNote').hidden = !isCar;
  const detail = document.querySelector('#modeDetail');
  detail.hidden = isCar;
  document.querySelector('#transitBikePanel').hidden = mode !== 'transit';
  if (mode !== 'transit') document.querySelector('#transitPlanPanel').hidden = true;
  document.querySelector('#parkPanel').hidden = mode !== 'park' || !parkContext;
  setModeLink('#modePrimaryLink', '', '');
  setModeLink('#modeSecondaryLink', '', '');
}

function resetNonCarRouteLayers() {
  document.querySelector('#routeImpact').hidden = true;
  document.querySelector('#routeImpactList').hidden = true;
  document.querySelector('#toggleRouteDetails').hidden = true;
  document.querySelector('#routeAlternative').hidden = true;
  document.querySelector('#toggleAlternativeRoute').hidden = true;
  alternativeRouteVisible = false;
  mapsProvider.clearRouteClosures?.();
  mapsProvider.clearAlternativeRoute?.();
  mapsProvider.clearRoute?.();
}

async function getJourneyLocations() {
  const origin = originInput.dataset.coordinates
    ? { label: originInput.value.trim(), coordinates: JSON.parse(originInput.dataset.coordinates) }
    : await mapsProvider.resolveAddress(originInput.value.trim());
  const destination = destinationInput.dataset.coordinates
    ? { label: destinationInput.value.trim(), coordinates: JSON.parse(destinationInput.dataset.coordinates) }
    : await mapsProvider.resolveAddress(destinationInput.value.trim());
  originInput.dataset.coordinates = JSON.stringify(origin.coordinates);
  destinationInput.dataset.coordinates = JSON.stringify(destination.coordinates);
  return { origin, destination };
}

// P+R + trein: kandidaten uit de dataset (data/pr-train) via /api/pr-train/candidates.
// Er is nog geen OV-planner gekoppeld, dus er wordt geen treinrit of totale reistijd getoond.
let parkAndRideRequest = null;
let parkContext = null;

// OV-reisadvies uit de eigen planner (OpenTripPlanner achter /api/transit).
// transitPlan = { status: 'ok', itineraries: [...] } of een status zonder reizen ('offline', 'no_journey', 'walk_only', 'error').
let transitPlan = null;
let transitSelected = 0;
const TRANSIT_NAMES = { rail: 'Trein', bus: 'Bus', tram: 'Tram', subway: 'Metro', ferry: 'Boot', other: 'OV' };

async function loadTransit(origin, destination) {
  const query = new URLSearchParams({
    olon: origin.coordinates[0], olat: origin.coordinates[1], dlon: destination.coordinates[0], dlat: destination.coordinates[1],
    date: travelDate.value, time: travelTime.value || '08:30',
  });
  if (timeMode === 'arrive') query.set('modus', 'aankomst');
  try {
    const response = await fetch(`/api/transit?${query}`);
    const result = await response.json();
    return response.ok && result.status ? result : { status: 'error', itineraries: [] };
  } catch {
    return { status: 'offline', itineraries: [] };
  }
}

const transitBest = () => (transitPlan?.status === 'ok' ? transitPlan.itineraries[0] : null);
const transitChosen = () => (transitPlan?.status === 'ok' ? transitPlan.itineraries[transitSelected] || transitPlan.itineraries[0] : null);
const transfersText = (count) => (count === 0 ? 'rechtstreeks' : `${count}× overstappen`);
function transitSummary(itinerary) {
  const modes = [...new Set(itinerary.legs.filter((leg) => leg.mode !== 'walk').map((leg) => TRANSIT_NAMES[leg.mode] || 'OV'))];
  return `${modes.join(' + ')} · ${transfersText(itinerary.transfers)}`;
}
const transitTimes = (itinerary) => `${itinerary.depart} → ${itinerary.arrive}${itinerary.otherDay ? ' (andere dag)' : ''}`;

// Tekst in de optierij: echte reistijd als de planner een reis vond, anders eerlijk "tijd onbekend".
function showTransitCard() {
  const duration = document.querySelector('#transitDuration');
  const meta = document.querySelector('#transitBikeMeta');
  const best = transitBest();
  if (best) {
    duration.innerHTML = durationHtml(best.minutes);
    meta.textContent = transitSummary(best);
    meta.dataset.state = 'available';
    return;
  }
  duration.innerHTML = '<span class="option-partial">tijd onbekend</span>';
  if (!transitPlan) return;
  meta.dataset.state = 'unknown';
  meta.textContent = transitPlan.status === 'walk_only' ? `Lopen is sneller (ongeveer ${durationText(transitPlan.walkMinutes)})`
    : transitPlan.status === 'no_journey' ? 'Geen OV-reis gevonden rond dit moment'
    : 'Reistijd bekijken via Google Maps of 9292';
}

function renderTransitPanel() {
  const panel = document.querySelector('#transitPlanPanel');
  const itinerary = transitChosen();
  panel.hidden = !itinerary;
  if (!itinerary) return;
  document.querySelector('#transitOptions').innerHTML = transitPlan.itineraries.map((option, index) => `
    <button type="button" class="transit-option${index === transitSelected ? ' selected' : ''}" data-transit="${index}" aria-pressed="${index === transitSelected}"><strong>${option.depart} → ${option.arrive}</strong><span>${durationText(option.minutes)} · ${transfersText(option.transfers)}</span></button>`).join('');
  const steps = [{ kind: 'stop start', time: itinerary.depart, title: 'Vertrek', text: escapeHtml(originInput.value.trim() || 'Je vertrekpunt') }, ...transitLegSteps(itinerary)];
  steps.push({ kind: 'stop end', time: itinerary.arrive, title: 'Aankomst', text: escapeHtml(destinationInput.value.trim() || 'Je bestemming') });
  document.querySelector('#transitSteps').innerHTML = steps.map(chainStepHtml).join('');
}

const chainStepHtml = (step) => `
    <li class="chain-step ${step.kind}"><span class="chain-time">${step.time ?? ''}</span><span class="chain-mark" aria-hidden="true"></span><span class="chain-body"><strong>${step.title}</strong><small>${step.text}</small></span></li>`;

// De delen van een OV-reis als stappen: lopen, instappen, rit, uitstappen.
// fromStation: de reis begint al op het station (ketenreis), dus een kort eerste loopstukje naar het perron vervalt.
function transitLegSteps(itinerary, { fromStation = false } = {}) {
  const steps = [];
  itinerary.legs.forEach((leg, index) => {
    const previous = itinerary.legs[index - 1];
    const next = itinerary.legs[index + 1];
    if (leg.mode === 'walk') {
      if (leg.minutes < 1 || (fromStation && index === 0 && leg.minutes <= 4)) return;
      const transfer = previous && next;
      const target = next ? escapeHtml(leg.to) : 'je bestemming';
      steps.push({ kind: 'leg walk', title: `${transfer ? 'Overstappen, lopen' : 'Lopen'} · ${leg.minutes} min`, text: leg.from === leg.to && transfer ? `binnen ${escapeHtml(leg.to)}` : `${leg.distanceM >= 950 ? formatKm(leg.distanceM / 1000) : `${Math.max(10, Math.round(leg.distanceM / 10) * 10)} m`} naar ${target}` });
      return;
    }
    const platform = (code, name) => (code && !/perron|spoor/i.test(name) ? ` · ${leg.mode === 'rail' ? 'spoor' : 'perron'} ${escapeHtml(code)}` : '');
    const name = TRANSIT_NAMES[leg.mode] || 'OV';
    const notes = [];
    if (leg.delayMinutes > 0) notes.push(`<span class="transit-delay">+${leg.delayMinutes} min vertraging</span>`);
    else if (leg.realTime) notes.push('<span class="transit-ontime">rijdt op tijd</span>');
    leg.alerts.forEach((alert) => notes.push(`<span class="transit-alert">${escapeHtml(alert)}</span>`));
    steps.push({ kind: 'stop', time: leg.start, title: `${escapeHtml(leg.from)}${platform(leg.fromPlatform, leg.from)}`, text: 'Instappen' });
    steps.push({ kind: `leg transit ${leg.mode}`, title: `${leg.mode === 'rail' && leg.line ? escapeHtml(leg.line) : `${name}${leg.line ? ` ${escapeHtml(leg.line)}` : ''}`} · ${durationText(leg.minutes)}`, text: `${escapeHtml(leg.agency)}${leg.headsign ? ` richting ${escapeHtml(leg.headsign)}` : ''}${notes.length ? `<br>${notes.join(' ')}` : ''}` });
    steps.push({ kind: 'stop', time: leg.end, title: `${escapeHtml(leg.to)}${platform(leg.toPlatform, leg.to)}`, text: 'Uitstappen' });
  });
  return steps;
}

// Details van de OV-optie: reisadvies met stappen en de route op de kaart, of eerlijke uitleg als er geen advies is.
function showTransitDetail(origin, destination) {
  const itinerary = transitChosen();
  renderTransitPanel();
  setModeLink('#modePrimaryLink', transitMapsLink(origin.coordinates, destination.coordinates), itinerary ? 'Controleer in Google Maps ↗' : 'OV-reisadvies in Google Maps ↗');
  if (itinerary) {
    mapsProvider.showTransit?.(itinerary.legs.map((leg) => ({ ...leg, label: leg.mode === 'walk' ? `Lopen · ${leg.minutes} min` : `${TRANSIT_NAMES[leg.mode] || 'OV'} ${leg.line} · ${leg.from} → ${leg.to}` })));
    document.querySelector('#routeMapStatus').textContent = 'OV-route volgens de dienstregeling';
    const delayed = itinerary.legs.some((leg) => leg.delayMinutes > 0);
    setTrafficStatus(delayed ? 'OV-reis met vertraging' : 'OV-reis gevonden', `${transitSummary(itinerary)} · ${itinerary.walkMinutes} min lopen in totaal.`, delayed ? 'busy' : 'normal');
    document.querySelector('#modeDetailText').textContent = `Reisadvies van ${originInput.value.trim()} naar ${destinationInput.value.trim()}. Kies hieronder een andere vertrektijd als die beter past.`;
    document.querySelector('#modeSecondaryLink').hidden = true;
  } else {
    document.querySelector('#routeMapStatus').textContent = 'Vertrek en aankomst';
    const reason = transitPlan?.status === 'walk_only' ? `Voor deze afstand is lopen sneller dan het OV (ongeveer ${durationText(transitPlan.walkMinutes)}).`
      : transitPlan?.status === 'no_journey' ? 'Rond dit moment is er geen OV-reis gevonden. Probeer een ander tijdstip.'
      : 'De OV-planner van de Reiswijzer is nu niet bereikbaar.';
    setTrafficStatus(transitPlan?.status === 'walk_only' ? 'Lopen is sneller' : 'Reistijd nog niet beschikbaar', 'Bekijk het reisadvies via een van de links hieronder.');
    document.querySelector('#modeDetailText').textContent = `${reason} Bekijk je reisadvies in Google Maps (je vertrek en bestemming zijn dan al ingevuld) of plan je reis bij 9292.`;
    setModeLink('#modeSecondaryLink', 'https://9292.nl/', 'Open 9292 ↗');
  }
  updateDetailHeader('transit');
}

document.querySelector('#transitOptions').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-transit]');
  if (!button) return;
  transitSelected = Number(button.dataset.transit);
  const { origin, destination } = await getJourneyLocations();
  showTransitDetail(origin, destination);
});

function loadParkAndRide(origin, destination) {
  const coordinates = [...origin.coordinates, ...destination.coordinates];
  const key = `${coordinates.map((value) => Number(value).toFixed(4)).join(',')}|${travelDate.value}|${travelTime.value}|${timeMode}`;
  if (parkAndRideRequest?.key === key) return parkAndRideRequest.promise;
  const params = new URLSearchParams({
    olon: coordinates[0], olat: coordinates[1], dlon: coordinates[2], dlat: coordinates[3], date: travelDate.value, time: travelTime.value || '08:30',
  });
  if (timeMode === 'arrive') params.set('modus', 'aankomst');
  const promise = fetch(`/api/pr-train/candidates?${params}`).then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'P+R-opties ophalen is niet gelukt.');
    return data;
  });
  parkAndRideRequest = { key, promise };
  promise.catch(() => { if (parkAndRideRequest?.key === key) parkAndRideRequest = null; });
  return promise;
}

// Veerpont: de vaardata (waterbus en voetveren) wordt nog verzameld. Tot die er is, tonen we
// geen vaartijden of overstappen, alleen eerlijke uitleg en links naar de vervoerder en Google Maps.
function showFerryPlaceholder(origin, destination) {
  document.querySelector('#routeMapStatus').textContent = 'Vertrek en bestemming';
  setTrafficStatus('Vaartijden nog niet beschikbaar', 'De gegevens over veerponten worden nog toegevoegd.');
  document.querySelector('#modeDetailText').textContent = 'In de Drechtsteden reizen veel mensen met de waterbus of een voetveer over de rivier. De vaartijden en aanlegplaatsen staan nog niet in de Reiswijzer: die gegevens worden nu verzameld. Bekijk tot die tijd de dienstregeling bij de vervoerder of plan je reis in Google Maps.';
  if (origin && destination) setModeLink('#modePrimaryLink', transitMapsLink(origin.coordinates, destination.coordinates), 'Reisadvies in Google Maps ↗');
  setModeLink('#modeSecondaryLink', 'https://www.waterbus.nl/', 'Dienstregeling Waterbus ↗');
}

function transitMapsLink(from, to) {
  const point = (coordinates) => `${Number(coordinates[1]).toFixed(5)},${Number(coordinates[0]).toFixed(5)}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${point(from)}&destination=${point(to)}&travelmode=transit`;
}

const minutesFromSeconds = (seconds) => Math.max(1, Math.round(seconds / 60));
const walkLabel = (candidate) => `${minutesFromSeconds(candidate.walkingDurationS)} min lopen (${Math.round(candidate.walkingDistanceM)} m)`;

function showParkCard(data) {
  const best = data?.candidates?.[0];
  if (!data?.enabled) {
    document.querySelector('#parkDuration').innerHTML = '— <small>min</small>';
    document.querySelector('#parkDistance').textContent = 'P+R + trein staat uit';
    document.querySelector('#parkMeta').textContent = 'Prototype niet ingeschakeld';
    return;
  }
  if (!best) {
    document.querySelector('#parkDuration').innerHTML = '<span class="option-na">geen P+R</span>';
    document.querySelector('#parkDistance').textContent = 'Geen passende P+R gevonden';
    document.querySelector('#parkMeta').textContent = 'Geen P+R met station op je route';
    return;
  }
  const known = minutesFromSeconds(best.driveDurationS) + minutesFromSeconds(best.walkingDurationS);
  document.querySelector('#parkDuration').innerHTML = parkTrain(best) ? durationHtml(best.train.totalMinutes) : `<span class="option-partial">${known} min + trein</span>`;
  document.querySelector('#parkDistance').textContent = `${formatKm(best.driveDistanceM / 1000)} auto · ${minutesFromSeconds(best.walkingDurationS)} min lopen`;
  document.querySelector('#parkMeta').innerHTML = chainMiniHtml(best);
}

// Het OV-deel van een P+R-kandidaat, als de eigen OV-planner een complete reis vond.
const parkTrain = (candidate) => (candidate?.train?.status === 'ok' ? candidate.train : null);
let parkSelectedId = null;
const parkShown = () => { const list = parkContext?.data?.candidates || []; return list.find((candidate) => candidate.prId === parkSelectedId) || list[0] || null; };
const prLabel = (name) => (/^P[+]R/i.test(name) ? name : `P+R ${name}`);
// Ketenreis in het klein voor de optierij: auto › P+R › lopen › trein.
const CHAIN_ICONS = {
  car: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l1.6-4.2A2 2 0 0 1 8.5 7.5h7a2 2 0 0 1 1.9 1.3L19 13"/><rect x="3" y="13" width="18" height="5" rx="1.5"/></svg>',
  walk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4" r="2"/><path d="M10 21l2-6 3 3v3M9 12l2-4 4 3 3 1M11 8l-2 1-2 4"/></svg>',
  train: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M8 16l-1 4M16 16l1 4"/></svg>',
};
function chainMiniHtml(candidate) {
  const drive = minutesFromSeconds(candidate.driveDurationS);
  const walk = minutesFromSeconds(candidate.walkingDurationS);
  const train = parkTrain(candidate);
  return `<span class="chain-mini"><span class="cm-leg cm-car">${CHAIN_ICONS.car}${drive}′</span><b>›</b><span class="cm-stop">P</span><b>›</b><span class="cm-leg cm-walk">${CHAIN_ICONS.walk}${walk}′</span><b>›</b><span class="cm-leg cm-train">${CHAIN_ICONS.train}${train ? `${train.itinerary.minutes}′` : '?'}</span></span>`;
}

// Ketenreis in de details: een balk met de verhouding van de delen en een stappenlijst van vertrek tot aankomst.
// Met een OV-reis uit de eigen planner staan er echte tijden; zonder blijft het OV-deel eerlijk open.
function renderParkChain(candidate, driveMinutes, driveKm) {
  const walk = minutesFromSeconds(candidate.walkingDurationS);
  const train = parkTrain(candidate);
  const arriveMode = timeMode === 'arrive';
  const at = (minutes) => (arriveMode ? '' : clockAfter(minutes));
  const total = driveMinutes + walk;
  const prName = escapeHtml(prLabel(candidate.prName));
  const station = escapeHtml(candidate.stationName);
  const start = { kind: 'stop start', title: 'Vertrek', text: escapeHtml(originInput.value.trim() || 'Je vertrekpunt') };
  const car = { kind: 'leg car', title: `Auto · ${driveMinutes} min`, text: `${formatKm(driveKm)} naar ${prName}, zonder live verkeer` };
  const walkLeg = { kind: 'leg walk', title: `Lopen · ${walk} min`, text: `${Math.round(candidate.walkingDistanceM)} m naar station ${station}` };
  const end = { kind: 'stop end', title: 'Aankomst', text: escapeHtml(destinationInput.value.trim() || 'Je bestemming') };
  let steps;
  if (train) {
    const ride = train.itinerary.minutes;
    document.querySelector('#parkChainBar').innerHTML = `
    <span class="cb-seg cb-car" style="flex:${driveMinutes}">${CHAIN_ICONS.car}<b>${driveMinutes} min</b></span>
    <span class="cb-seg cb-walk" style="flex:${Math.max(walk + train.marginMinutes, 4)}">${CHAIN_ICONS.walk}<b>${walk}</b></span>
    ${train.waitMinutes >= 3 ? `<span class="cb-seg cb-wait" style="flex:${train.waitMinutes}"><b>${train.waitMinutes}</b></span>` : ''}
    <span class="cb-seg cb-train is-known" style="flex:${ride}">${CHAIN_ICONS.train}<b>${durationText(ride)}</b></span>`;
    steps = [
      { ...start, time: train.times.depart },
      car,
      { kind: 'stop park', time: train.times.park, title: prName, text: `Parkeer je auto. Gerekend met ${train.marginMinutes} min om te parkeren.` },
      walkLeg,
      { kind: 'stop station', time: train.times.station, title: `Station ${station}`, text: train.waitMinutes >= 1 ? `Nog ${train.waitMinutes} min tot je aansluiting vertrekt` : 'Je aansluiting vertrekt direct' },
      ...transitLegSteps(train.itinerary, { fromStation: true }),
      { ...end, time: train.times.arrive },
    ];
  } else {
    document.querySelector('#parkChainBar').innerHTML = `
    <span class="cb-seg cb-car" style="flex:${driveMinutes}">${CHAIN_ICONS.car}<b>${driveMinutes} min</b></span>
    <span class="cb-seg cb-walk" style="flex:${Math.max(walk, 4)}">${CHAIN_ICONS.walk}<b>${walk}</b></span>
    <span class="cb-seg cb-train" style="flex:${Math.max(12, Math.round(total * 0.8))}">${CHAIN_ICONS.train}<b>trein: tijd onbekend</b></span>`;
    const trainLink = parkContext?.destination ? transitMapsLink(candidate.stationCoordinates, parkContext.destination.coordinates) : 'https://9292.nl/';
    const why = candidate.train?.status === 'no_journey' ? 'Rond dit moment is er geen OV-reis vanaf dit station gevonden.'
      : candidate.train?.status === 'walk_only' ? 'Vanaf dit station is lopen naar je bestemming sneller dan het OV.'
      : 'De OV-planner van de Reiswijzer is nu niet bereikbaar.';
    steps = [
      { ...start, time: arriveMode ? '' : (travelTime.value || '') },
      car,
      { kind: 'stop park', time: at(driveMinutes), title: prName, text: 'Parkeer je auto. Het parkeren zelf is niet meegerekend.' },
      walkLeg,
      { kind: 'stop station', time: at(total), title: `Station ${station}`, text: escapeHtml(candidate.service?.label || 'Bediening onbekend') },
      { kind: 'leg train', title: 'Trein · reistijd onbekend', text: `${why} <a href="${trainLink}" target="_blank" rel="noopener noreferrer">Bekijk treinen vanaf ${station} ↗</a>` },
      { ...end, time: arriveMode ? (travelTime.value || '') : '?' },
    ];
  }
  document.querySelector('#parkChain').innerHTML = steps.map(chainStepHtml).join('');
}

function renderParkPanel(data, selectedId) {
  const panel = document.querySelector('#parkPanel');
  const list = document.querySelector('#parkCandidates');
  list.replaceChildren();
  const candidates = data?.candidates || [];
  document.querySelector('#parkPanelSummary').textContent = candidates.length
    ? `${candidates.length === 1 ? 'Eén mogelijke P+R' : `${candidates.length} mogelijke P+R's`} langs je traject. De bovenste ligt het best op je route; dat is niet per se de snelste reis. Kies er een om de autorit op de kaart te zien.`
    : 'Geen passende P+R gevonden in deze dataset. Dat betekent niet dat er nergens een P+R bestaat.';
  candidates.forEach((candidate) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'park-candidate';
    button.setAttribute('aria-pressed', String(candidate.prId === selectedId));
    const title = document.createElement('strong');
    title.textContent = `${candidate.prName} → station ${candidate.stationName}`;
    const facts = document.createElement('span');
    facts.textContent = `${minutesFromSeconds(candidate.driveDurationS)} min auto (${formatKm(candidate.driveDistanceM / 1000)}) · ${walkLabel(candidate)} · ${parkTrain(candidate) ? `daarna ${durationText(candidate.train.itinerary.minutes)} OV · totaal ${durationText(candidate.train.totalMinutes)}, aankomst ${candidate.train.times.arrive}` : 'OV-deel: geen advies'}`;
    const service = document.createElement('small');
    service.dataset.state = candidate.service?.status || 'unknown';
    service.textContent = candidate.service?.label || 'Bediening onbekend';
    button.append(title, facts, service);
    button.addEventListener('click', () => showParkCandidate(candidate));
    item.append(button);
    list.append(item);
  });
  const source = data?.dataset;
  document.querySelector('#parkCaveat').textContent = `Prototype: deze koppelingen zijn automatisch gemaakt en nog niet handmatig gecontroleerd. De looptijd is een berekende route van P+R naar stationspunt; de weg naar het perron is niet apart gemeten. ${candidates.some(parkTrain) ? 'Voor het parkeren rekenen we met een vaste marge van 3 minuten. Het OV-deel volgt de dienstregeling (bron: OVapi); treinvertragingen zijn nog niet verwerkt. Controleer je reis kort voor vertrek.' : 'Het OV-deel en de totale reistijd zijn nu niet beschikbaar.'}${source ? ` Treinbediening gecontroleerd van ${plainDate(source.serviceCheckedFrom)} t/m ${plainDate(source.serviceCheckedUntil)}. Bronnen: ${source.attribution}.` : ''}`;
  const others = candidates.length > 1;
  document.querySelector('#parkOthersHeading').hidden = !others;
  document.querySelector('#parkPanelSummary').hidden = !others;
  list.hidden = !others;
  if (others) document.querySelector('#parkPanelSummary').textContent = candidates.some(parkTrain)
    ? 'Kies een andere P+R om die keten op de kaart te zien. De bovenste heeft de kortste totale reistijd.'
    : 'Kies een andere P+R om die keten op de kaart te zien. De bovenste ligt het best op je route; dat is niet per se de snelste reis.';
  panel.hidden = activeMode !== 'park';
}

async function showParkCandidate(candidate) {
  if (!parkContext) return;
  const { origin, destination, data } = parkContext;
  if (destination) setModeLink('#modeSecondaryLink', transitMapsLink(candidate.stationCoordinates, destination.coordinates), `Treinreis vanaf station ${candidate.stationName} in Google Maps ↗`);
  parkSelectedId = candidate.prId;
  renderParkPanel(data, candidate.prId);
  const parkingPoint = { label: candidate.prName, coordinates: candidate.prCoordinates };
  const route = await mapsProvider.route(origin, parkingPoint, 'driving-car', '#2869a8', 'Autorit naar P+R');
  if (route.cancelled) return;
  document.querySelector('#routeMapStatus').textContent = `Ketenreis via ${candidate.prName}`;
  document.querySelector('#mapRouteLegendLabel').textContent = 'Auto naar P+R';
  const train = parkTrain(candidate);
  mapsProvider.showChain?.({
    parking: candidate.prCoordinates, station: candidate.stationCoordinates, destination: destination.coordinates, parkingName: candidate.prName, stationName: candidate.stationName,
    transitLegs: train ? train.itinerary.legs.map((leg) => ({ ...leg, label: leg.mode === 'walk' ? `Lopen · ${leg.minutes} min` : `${TRANSIT_NAMES[leg.mode] || 'OV'} ${leg.line} · ${leg.from} → ${leg.to}` })) : null,
  });
  setTrafficStatus(train ? 'Ketenreis: auto, lopen en OV' : 'Ketenreis: auto, lopen en trein', `Via ${prLabel(candidate.prName)} en station ${candidate.stationName}${train ? ` · aankomst ${train.times.arrive}` : ''}`, 'normal');
  document.querySelector('#modeDetailText').textContent = 'Je combineert de auto met de trein: je rijdt naar een P+R aan de rand, parkeert daar en loopt naar het station. Zo vermijd je de drukte en het parkeren in de stad.';
  renderParkChain(candidate, route.durationMinutes, route.distanceKm);
  updateDetailHeader('park');
}

async function runSelectedMode(mode) {
  clearTimeout(routePreviewTimer);
  routePreviewSequence += 1;
  setSelectedMode(mode);
  setModePresentation(mode);
  redraw();
  if (mode === 'car') {
    await restoreCarRoute();
    return;
  }
  resetNonCarRouteLayers();
  document.querySelector('#modeDetail').hidden = false;
  document.querySelector('#modeDetailText').textContent = 'Reisgegevens worden opgehaald…';
  setTrafficStatus('Reis wordt bijgewerkt…', 'De gekozen optie en kaart worden aangepast.');
  document.querySelector('#confidenceNote').hidden = true;
  if (!mapsProvider.server || !mapsProvider.configured) {
    if (mode === 'transit') {
      const savedDestination = destinationInput.dataset.coordinates;
      document.querySelector('#transitBikePanel').hidden = false;
      if (savedDestination) {
        void loadDonkeyAvailability(JSON.parse(savedDestination));
        document.querySelector('#modeDetailText').textContent = 'De actuele Donkey-beschikbaarheid wordt bij je ingevulde bestemming opgehaald. De echte OV-aankomsthalte en reistijd zijn nog niet beschikbaar zolang de 9292-koppeling wacht op goedkeuring.';
      } else {
        document.querySelector('#modeDetailText').textContent = 'Kies je bestemming uit de adresuggesties om Donkey-fietsen in de buurt te zoeken. De echte OV-aankomsthalte en reistijd komen beschikbaar zodra de 9292-koppeling is goedgekeurd.';
      }
      setTrafficStatus('OV + Donkey Republic', 'Actuele deelfietsen bij je bestemming.');
      setModeLink('#modePrimaryLink', 'https://9292.nl/', 'Open 9292 reisplanner ↗');
      return;
    }
    if (mode === 'ferry') { showFerryPlaceholder(null, null); return; }
    setTrafficStatus('Routekoppeling ontbreekt', 'Voeg de gratis routekoppeling toe om routes op de kaart te berekenen.');
    document.querySelector('#modeDetailText').textContent = 'De kaart kan de route pas tonen wanneer de lokale reisplanner en OpenRouteService-sleutel beschikbaar zijn.';
    showToast('De routekoppeling is niet beschikbaar.');
    return;
  }
  try {
    const { origin, destination } = await getJourneyLocations();
    const mapCard = document.querySelector('.map-card');
    mapCard.classList.add('map-active');
    if (await window.reiswijzerVoorbeeld?.showDetail(mode, origin, destination)) {
      updateDetailHeader(mode);
      return;
    }
    if (mode === 'transit') {
      mapsProvider.focusLocations(origin, destination);
      void loadDonkeyAvailability(destination.coordinates);
      if (!transitPlan) {
        transitPlan = await loadTransit(origin, destination);
        showTransitCard();
        renderOptionRows();
      }
      if (activeMode !== 'transit') return;
      showTransitDetail(origin, destination);
      return;
    }

    if (mode === 'ferry') {
      mapsProvider.focusLocations(origin, destination);
      showFerryPlaceholder(origin, destination);
      return;
    }

    if (mode === 'bike') {
      const route = await mapsProvider.route(origin, destination, 'cycling-regular');
      if (route.cancelled) return;
      document.querySelector('#bikeDuration').innerHTML = durationHtml(route.durationMinutes);
      document.querySelector('#bikeDistance').textContent = `${route.distanceKm.toFixed(1).replace('.', ',')} km`;
      document.querySelector('#bikeMeta').textContent = 'Fietsroute via OpenStreetMap';
      document.querySelector('#routeMapStatus').textContent = 'Groene lijn: fietsroute';
      setTrafficStatus('Fietsroute berekend', `${route.durationMinutes} min · ${route.distanceKm.toFixed(1).replace('.', ',')} km`, 'normal');
      document.querySelector('#modeDetailText').textContent = `Fietsroute van ${originInput.value.trim()} naar ${destinationInput.value.trim()}. De afstand en tijd zijn berekend voor de fietsroute; er is geen live fietsdrukte.`;
      return;
    }

    const data = await loadParkAndRide(origin, destination);
    if (activeMode !== 'park') return;
    parkContext = { origin, destination, data };
    showParkCard(data);
    renderParkPanel(data);
    setModeLink('#modePrimaryLink', 'https://9292.nl/', 'Open 9292 ↗');
    const best = data.candidates?.[0];
    if (!data.enabled || !best) {
      mapsProvider.focusLocations(origin, destination);
      document.querySelector('#routeMapStatus').textContent = 'Vertrek en bestemming';
      setTrafficStatus('Geen passende P+R gevonden', 'Geen passende P+R gevonden in deze dataset.');
      document.querySelector('#modeDetailText').textContent = data.enabled
        ? 'Geen passende P+R gevonden in deze dataset. Dat betekent niet dat er nergens een P+R bestaat: de dataset bevat alleen P+R-terreinen met een treinstation op loopafstand, en voor dit traject ligt er geen op een logische plek.'
        : 'De optie P+R + trein staat uit (PR_TRAIN_PROTOTYPE_ENABLED=false).';
      return;
    }
    await showParkCandidate(best);
  } catch (error) {
    setTrafficStatus('Route niet beschikbaar', error.message || 'Controleer je vertrek en bestemming.');
    document.querySelector('#modeDetailText').textContent = error.message || 'De gekozen route kan nu niet worden berekend.';
    showToast(error.message || 'De gekozen route kan nu niet worden berekend.');
  }
}

function showHistoricalForecast(result) {
  activeForecast = result;
  const hasHourlyCurve = Array.isArray(result.curve) && result.curve.some((point) => Number.isFinite(point?.extraMinutes));
  document.querySelector('#trafficWave').classList.toggle('has-forecast', hasHourlyCurve);
  document.querySelector('#chartEmpty').hidden = hasHourlyCurve;
  document.querySelector('#chartBody').hidden = !hasHourlyCurve;
  const roundedExtra = Math.round(result.extraMinutes);
  hasCarForecast = true;
  hasCarDelay = roundedExtra > 0;
  updateCarRouteLine();
  // De status volgt de verwachte extra minuten, zodat hij nooit iets anders zegt dan de reistijd.
  const status = roundedExtra >= 10 ? `Druk: reken op ongeveer ${roundedExtra} min extra` : roundedExtra >= 3 ? `Iets drukker: ongeveer ${roundedExtra} min extra` : 'Geen vertraging verwacht';
  const trafficState = roundedExtra >= 10 ? 'busy' : roundedExtra >= 3 ? 'light' : 'normal';
  setTrafficStatus(status, `Op basis van metingen op vergelijkbare dagen rond ${depTime()}. Geen live verkeer.`, trafficState);
  document.querySelector('#extraTravelTime').textContent = `+${roundedExtra} min`;
  document.querySelector('#extraTravelTimeNote').textContent = `Historisch geschat t.o.v. rustigere meetperioden (${result.sourceYears[0]}–${result.sourceYears.at(-1)})`;
  document.querySelector('#confidenceNote').textContent = `${result.coveragePercent}% van de route gedekt · ${result.sampleDays} vergelijkbare dagen per meetpunt`;
  document.querySelector('#carDuration').innerHTML = durationHtml(result.expectedDurationMinutes);
  document.querySelector('#carDistance').textContent = `${result.distanceKm.toFixed(1).replace('.', ',')} km`;
  document.querySelector('#cardTraffic').textContent = `${result.matchedSiteCount} meetpunten · ${result.coveragePercent}% routedekking`;
  document.querySelector('#sourceNote').textContent = `Historische meetdata ${result.sourceYears[0]}–${result.sourceYears.at(-1)} · geen live autoverkeer.`;
  document.querySelector('.forecast-chip').innerHTML = `<i></i> Historisch verkeersbeeld · ${result.sourceYears[0]}–${result.sourceYears.at(-1)}`;
  if (hasHourlyCurve) drawForecastCurve(result.curve, depTime());
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3500);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function formatClosureTime(value, includeDate = true) {
  const date = new Date(value);
  return new Intl.DateTimeFormat('nl-NL', includeDate
    ? { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { hour: '2-digit', minute: '2-digit' }).format(date);
}

function formatClosureDuration(start, end) {
  const totalMinutes = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days} ${days === 1 ? 'dag' : 'dagen'}${hours ? ` ${hours} uur` : ''}`;
  if (hours) return `${hours} uur${minutes ? ` ${minutes} min` : ''}`;
  return `${minutes} min`;
}

function compactClosureDuration(start, end) {
  const totalMinutes = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.ceil((totalMinutes % 1440) / 60);
  return days ? `${days}d${hours ? ` ${hours}u` : ''}` : `${Math.max(1, hours)}u`;
}

function routeDistanceKm(start, end) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const lat1 = radians(start[1]); const lat2 = radians(end[1]);
  const deltaLat = lat2 - lat1; const deltaLon = radians(end[0] - start[0]);
  const haversine = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
}

function closestPointOnRoute(point, coordinates, cumulative) {
  let nearest = { distanceKm: Infinity, alongKm: 0, point: coordinates[0] };
  for (let index = 0; index < coordinates.length - 1; index += 1) {
    const start = coordinates[index]; const end = coordinates[index + 1];
    const meanLatitude = (start[1] + end[1] + point[1]) / 3;
    const longitudeScale = 111.32 * Math.cos(meanLatitude * Math.PI / 180);
    const dx = (end[0] - start[0]) * longitudeScale; const dy = (end[1] - start[1]) * 111.32;
    const px = (point[0] - start[0]) * longitudeScale; const py = (point[1] - start[1]) * 111.32;
    const lengthSquared = dx * dx + dy * dy;
    const fraction = lengthSquared ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared)) : 0;
    const distance = Math.hypot(px - fraction * dx, py - fraction * dy);
    if (distance < nearest.distanceKm) {
      nearest = {
        distanceKm: distance,
        alongKm: cumulative[index] + fraction * (cumulative[index + 1] - cumulative[index]),
        point: [start[0] + fraction * (end[0] - start[0]), start[1] + fraction * (end[1] - start[1])],
      };
    }
  }
  return nearest;
}

// De NDW-feed geeft een afsluiting vaak twee keer: één melding per rijrichting (id eindigt op _AB en _BA).
// Voor de reiziger is dat één afsluiting. De straatnamen en plaatsen van beide richtingen blijven bewaard.
function mergeClosureDirections(items) {
  const groups = new Map();
  for (const item of items) {
    const key = String(item.id || '').replace(/_(AB|BA)$/, '') || item.id;
    const group = groups.get(key);
    if (!group) { groups.set(key, { ...item }); continue; }
    const join = (a, b) => (!b || a === b || String(a).split(' / ').includes(b) ? a : a ? `${a} / ${b}` : b);
    group.road = join(group.road, item.road);
    group.place = join(group.place, item.place);
    group.full = group.full || item.full;
    if (Date.parse(item.start) < Date.parse(group.start)) group.start = item.start;
    if (Date.parse(item.end) > Date.parse(group.end)) group.end = item.end;
  }
  return [...groups.values()];
}

async function loadPlannedClosures() {
  if (plannedClosures) return plannedClosures;
  if (closuresLoadPromise) return closuresLoadPromise;
  closuresLoadPromise = (async () => {
  const list = document.querySelector('#closuresList');
  const updated = document.querySelector('#closuresUpdated');
  try {
    const response = await fetch('/api/roadworks');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'De meldingen konden niet worden geladen.');
    plannedClosures = mergeClosureDirections(result.items || []);
    updated.textContent = `Bijgewerkt ${new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit' }).format(new Date(result.fetchedAt))}`;
    if (!result.items?.length) {
      list.innerHTML = '<div class="closures-empty">Geen afsluitingen gevonden voor nu of de komende 14 dagen in het geselecteerde gebied.</div>';
      return plannedClosures;
    }
    renderClosuresList();
    return plannedClosures;
  } catch (error) {
    updated.textContent = 'Feed niet beschikbaar';
    list.innerHTML = `<div class="closures-empty">${escapeHtml(error.message)} Probeer het later opnieuw.</div>`;
    return null;
  } finally {
    closuresLoadPromise = null;
  }
  })();
  return closuresLoadPromise;
}

async function showRouteClosureImpact(feature) {
  const panel = document.querySelector('#routeImpact');
  const title = document.querySelector('#routeImpactTitle');
  const summary = document.querySelector('#routeImpactSummary');
  const list = document.querySelector('#routeImpactList');
  const detailsButton = document.querySelector('#toggleRouteDetails');
  panel.hidden = false;
  title.textContent = 'Route controleren…';
  summary.textContent = 'Wegafsluitingen ophalen.';
  detailsButton.hidden = true;
  list.hidden = true;
  list.replaceChildren();

  const departure = new Date(`${depDate()}T${depTime()}:00`);
  if (!Number.isFinite(departure.getTime()) || departure.getTime() > Date.now() + 14 * 24 * 60 * 60 * 1000) {
    title.textContent = 'Afsluitingen niet beschikbaar';
    summary.textContent = 'De planning is beschikbaar voor de komende 14 dagen.';
    mapsProvider.clearRouteClosures?.();
    return [];
  }
  if (departure.getTime() < Date.now() - 60 * 60 * 1000) {
    title.textContent = 'Kies een toekomstige vertrektijd';
    summary.textContent = 'Wegafsluitingen controleren we voor toekomstige reizen.';
    mapsProvider.clearRouteClosures?.();
    return [];
  }

  const closures = await loadPlannedClosures();
  if (!closures) {
    title.textContent = 'Afsluitingen niet beschikbaar';
    summary.textContent = 'De meldingen kunnen nu niet worden opgehaald.';
    mapsProvider.clearRouteClosures?.();
    return [];
  }
  const coordinates = feature?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    title.textContent = 'Routecontrole niet beschikbaar';
    summary.textContent = 'We kunnen de route niet controleren.';
    mapsProvider.clearRouteClosures?.();
    return [];
  }
  const cumulative = [0];
  for (let index = 1; index < coordinates.length; index += 1) cumulative.push(cumulative[index - 1] + routeDistanceKm(coordinates[index - 1], coordinates[index]));
  const routeLength = cumulative[cumulative.length - 1];
  const durationMs = Number(feature.summary?.duration || 0) * 1000;
  if (!routeLength || !durationMs) {
    title.textContent = 'Routecontrole niet beschikbaar';
    summary.textContent = 'We kunnen de route niet controleren.';
    mapsProvider.clearRouteClosures?.();
    return [];
  }

  const matches = [];
  for (const item of closures) {
    if (/fietspad|fietsstraat|fietsbrug|fietstunnel|voetpad|wandelpad|trottoir/i.test(item.road || '')) continue;
    const positions = item.positions?.length ? item.positions : [item.point];
    let nearest = null;
    let valid = 0;
    let close = 0;
    for (const point of positions) {
      if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) continue;
      valid += 1;
      const projection = closestPointOnRoute([point.lon, point.lat], coordinates, cumulative);
      if (projection.distanceKm <= 0.035) close += 1;
      if (!nearest || projection.distanceKm < nearest.distanceKm) nearest = projection;
    }
    if (!nearest || nearest.distanceKm > 0.15) continue;
    // Op de route = de afgesloten weg valt samen met de route: meerdere punten van de melding liggen binnen
    // 35 m. Eén punt dichtbij is meestal een zijstraat of een weg die de route kruist; dat is 'naast de route'.
    const onRoute = valid >= 2 ? close >= 2 && close / valid >= 0.25 : nearest.distanceKm <= 0.02;
    const passTime = departure.getTime() + durationMs * (nearest.alongKm / routeLength);
    const startsAt = Date.parse(item.start); const endsAt = Date.parse(item.end);
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || passTime < startsAt || passTime > endsAt) continue;
    matches.push({ ...item, nearest, passTime, onRoute });
  }
  matches.sort((a, b) => a.nearest.alongKm - b.nearest.alongKm);
  const distinctMatches = [];
  for (const match of matches) {
    const duplicate = distinctMatches.find((existing) => existing.place === match.place
      && existing.start === match.start && existing.end === match.end
      && Math.abs(existing.nearest.alongKm - match.nearest.alongKm) < 0.16);
    if (!duplicate) distinctMatches.push(match);
    else {
      if (match.nearest.distanceKm < duplicate.nearest.distanceKm) duplicate.nearest = match.nearest;
      duplicate.onRoute = duplicate.onRoute || match.onRoute;
    }
  }
  const blocking = distinctMatches.filter((item) => item.onRoute);
  const nearby = distinctMatches.filter((item) => !item.onRoute);
  carClosure = { count: blocking.length, detourMinutes: null, detourKm: null };
  const renderList = (items) => items.map((item) => {
    const label = item.onRoute ? 'Op je route' : `Naast je route (circa ${Math.max(10, Math.round(item.nearest.distanceKm * 100) * 10)} m)`;
    const severity = item.full ? 'Volledige afsluiting' : 'Gedeeltelijke afsluiting';
    const roadLabel = item.road ? `${item.road}, ${item.place}` : `Wegwerkzaamheden bij ${item.place}`;
    const timing = `${formatClosureTime(item.start)} – ${formatClosureTime(item.end, new Date(item.start).toDateString() !== new Date(item.end).toDateString())}`;
    const duration = formatClosureDuration(item.start, item.end);
    return `<article class="route-closure-item"><span class="route-closure-dot ${item.full && item.onRoute ? 'full' : ''}"></span><div><div class="route-closure-tags"><span>${escapeHtml(label)}</span><span>${escapeHtml(severity)}</span><span>Duurt ${escapeHtml(duration)}</span></div><strong>${escapeHtml(roadLabel)}</strong><p>${escapeHtml(timing)}</p>${item.onRoute ? `<small>Je komt hier rond ${escapeHtml(formatClosureTime(item.passTime, false))}</small>` : ''}</div><a href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(item.point.lat)}&mlon=${encodeURIComponent(item.point.lon)}#map=15/${encodeURIComponent(item.point.lat)}/${encodeURIComponent(item.point.lon)}" target="_blank" rel="noopener noreferrer" aria-label="Bekijk afsluiting op de kaart">Kaart ↗</a></article>`;
  }).join('');
  const showDetails = (count) => {
    detailsButton.dataset.count = String(count);
    detailsButton.textContent = `Bekijk ${count} melding${count === 1 ? '' : 'en'}`;
    detailsButton.setAttribute('aria-expanded', 'false');
    detailsButton.hidden = false;
  };
  if (!blocking.length) {
    hasCarRouteClosure = false;
    updateCarRouteLine();
    mapsProvider.clearRouteClosures?.();
    title.textContent = 'Geen afsluiting op je route';
    if (nearby.length) {
      summary.textContent = `Er ${nearby.length === 1 ? 'is 1 afsluiting' : `zijn ${nearby.length} afsluitingen`} in straten naast je route. Die ${nearby.length === 1 ? 'ligt' : 'liggen'} niet op de weg die je rijdt.`;
      list.innerHTML = renderList(nearby);
      showDetails(nearby.length);
    } else {
      summary.textContent = 'Er geldt geen afsluiting op je route rond je vertrektijd.';
    }
    renderOptionRows();
    return [];
  }

  hasCarRouteClosure = true;
  updateCarRouteLine();
  title.textContent = `${blocking.length} afsluiting${blocking.length === 1 ? '' : 'en'} op je route`;
  summary.textContent = `Je komt er rond ${formatClosureTime(blocking[0].passTime, false)} langs.${nearby.length ? ` Daarnaast ${nearby.length === 1 ? 'is er 1 afsluiting' : `zijn er ${nearby.length} afsluitingen`} in straten naast je route.` : ''}`;
  list.innerHTML = renderList([...blocking, ...nearby]);
  const mapItems = blocking.map((item) => ({ ...item, durationLabel: compactClosureDuration(item.start, item.end), passTimeLabel: formatClosureTime(item.passTime, false), point: { lat: item.nearest.point[1], lon: item.nearest.point[0] } }));
  mapsProvider.showRouteClosures?.(mapItems);
  showDetails(blocking.length + nearby.length);
  showClosureStatus(blocking);
  document.querySelector('#blockClosures').open = true;
  renderOptionRows();
  return blocking;
}

function showClosureStatus(blocking) {
  if (!blocking?.length) return;
  const first = blocking[0];
  setTrafficStatus(`Afsluiting op je route${first.road ? `: ${first.road}` : ''}`, `${blocking.length === 1 ? 'Deze weg is' : `${blocking.length} wegen zijn`} dicht rond ${formatClosureTime(first.passTime, false)}. Bekijk de omleiding hieronder.`, 'closure');
}

function latestClosureEnd(closures) {
  return closures.reduce((latest, item) => Math.max(latest, Date.parse(item.end) || 0), 0);
}

function localDateInput(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

let departureAlternativeClosures = [];

function offerLaterDeparture(closures) {
  departureAlternativeClosures = closures;
  const latestEnd = latestClosureEnd(closures);
  if (!latestEnd) {
    document.querySelector('#chooseLaterDeparture').hidden = true;
    return;
  }
  document.querySelector('#chooseLaterDeparture').hidden = false;
}

async function showAlternativeRoute(route, origin, destination, closures) {
  const panel = document.querySelector('#routeAlternative');
  const title = document.querySelector('#routeAlternativeTitle');
  const summary = document.querySelector('#routeAlternativeSummary');
  const toggleButton = document.querySelector('#toggleAlternativeRoute');
  const laterButton = document.querySelector('#chooseLaterDeparture');
  panel.hidden = false;
  toggleButton.hidden = true;
  laterButton.hidden = true;
  mapsProvider.clearAlternativeRoute?.();
  title.textContent = 'Omleidingsroute zoeken…';
  summary.textContent = 'We proberen een andere route te berekenen langs de gemelde afsluitingen.';

  const routeClosures = closures.filter((item) => {
    const point = item.nearest.point;
    const fromOrigin = routeDistanceKm(point, origin.coordinates);
    const toDestination = routeDistanceKm(point, destination.coordinates);
    return Math.min(fromOrigin, toDestination) > 0.18;
  });
  if (!routeClosures.length) {
    title.textContent = 'De afsluiting ligt bij vertrek of bestemming';
    summary.textContent = 'Een omleiding kan de afsluiting bij je begin- of eindpunt niet betrouwbaar vermijden. Je kunt plannen na de meldingsperiode.';
    offerLaterDeparture(closures);
    return;
  }

  try {
    const alternative = await mapsProvider.routeAlternative(origin, destination, routeClosures);
    if (alternative.durationMinutes <= 0 || alternative.distanceKm <= 0) throw new Error('De alternatieve route heeft geen geldige reistijd.');
    const extraMinutes = alternative.durationMinutes - route.durationMinutes;
    const remainingClosures = closures.length - routeClosures.length;
    title.textContent = 'Omleiding beschikbaar';
    carClosure = { ...(carClosure || { count: closures.length }), detourMinutes: alternative.durationMinutes, detourKm: alternative.distanceKm };
    renderOptionRows();
    summary.textContent = `${alternative.distanceKm.toFixed(1).replace('.', ',')} km · ${alternative.durationMinutes} min${extraMinutes > 0 ? ` · circa ${extraMinutes} min langer` : ' · ongeveer even snel'}${remainingClosures ? ` · ${remainingClosures} melding${remainingClosures === 1 ? '' : 'en'} bij vertrek/bestemming blijft${remainingClosures === 1 ? '' : 'en'} staan` : ''}.`;
    mapsProvider.showAlternativeRoute?.(alternative.feature);
    alternativeRouteVisible = true;
    toggleButton.hidden = false;
    toggleButton.textContent = 'Verberg omleiding op kaart';
    const endpointClosures = closures.filter((item) => !routeClosures.includes(item));
    if (endpointClosures.length) offerLaterDeparture(endpointClosures);
  } catch (error) {
    title.textContent = 'Geen omleidingsroute gevonden';
    summary.textContent = `${error.message} Je kunt de reis plannen nadat de gemelde afsluitingen zijn afgelopen.`;
    offerLaterDeparture(closures);
  }
}

document.querySelector('#toggleAlternativeRoute').addEventListener('click', () => {
  alternativeRouteVisible = !alternativeRouteVisible;
  mapsProvider.setAlternativeVisible?.(alternativeRouteVisible);
  document.querySelector('#toggleAlternativeRoute').textContent = alternativeRouteVisible ? 'Verberg omleiding op kaart' : 'Toon omleiding op kaart';
});

document.querySelector('#toggleRouteDetails').addEventListener('click', (event) => {
  const button = event.currentTarget;
  const list = document.querySelector('#routeImpactList');
  const expanded = button.getAttribute('aria-expanded') === 'true';
  list.hidden = expanded;
  button.setAttribute('aria-expanded', String(!expanded));
  button.textContent = expanded ? `Bekijk ${button.dataset.count} melding${button.dataset.count === '1' ? '' : 'en'}` : 'Verberg meldingen';
});

document.querySelector('#chooseLaterDeparture').addEventListener('click', () => {
  const latestEnd = latestClosureEnd(departureAlternativeClosures);
  if (!latestEnd) return;
  setTimeMode('depart');
  const afterClosure = new Date(latestEnd + 15 * 60_000);
  travelDate.value = localDateInput(afterClosure);
  travelTime.value = `${String(afterClosure.getHours()).padStart(2, '0')}:${String(afterClosure.getMinutes()).padStart(2, '0')}`;
  resetForecastDisplay('Kies ‘Toon je reis’ voor de nieuwe vertrektijd.');
  redraw();
  showToast(`Nieuwe vertrektijd: ${travelDate.value} om ${travelTime.value}. Kies ‘Toon je reis’ om opnieuw te plannen.`);
});

async function previewRouteOnMap() {
  if (!mapsProvider.server || !mapsProvider.configured) return;
  const requestNumber = ++routePreviewSequence;
  const status = document.querySelector('#routeMapStatus');
  try {
    const origin = originInput.dataset.coordinates
      ? { label: originInput.value, coordinates: JSON.parse(originInput.dataset.coordinates) }
      : await mapsProvider.resolveAddress(originInput.value);
    const destination = destinationInput.dataset.coordinates
      ? { label: destinationInput.value, coordinates: JSON.parse(destinationInput.dataset.coordinates) }
      : await mapsProvider.resolveAddress(destinationInput.value);
    if (requestNumber !== routePreviewSequence) return;
    originInput.dataset.coordinates = JSON.stringify(origin.coordinates);
    destinationInput.dataset.coordinates = JSON.stringify(destination.coordinates);
    void loadDonkeyAvailability(destination.coordinates);
    await mapsProvider.route(origin, destination);
    if (requestNumber !== routePreviewSequence) return;
    updateCarRouteLine();
    document.querySelector('.map-card').classList.add('map-active');
  } catch {
    if (requestNumber === routePreviewSequence) status.textContent = 'Kies twee locaties om de autoroute te zien';
  }
}

function scheduleRoutePreview() {
  if (!originInput.dataset.coordinates || !destinationInput.dataset.coordinates) return;
  clearTimeout(routePreviewTimer);
  routePreviewTimer = setTimeout(previewRouteOnMap, 250);
}

document.querySelector('#swapButton').addEventListener('click', () => {
  const oldOrigin = originInput.value;
  originInput.value = destinationInput.value;
  destinationInput.value = oldOrigin;
  const oldCoordinates = originInput.dataset.coordinates;
  originInput.dataset.coordinates = destinationInput.dataset.coordinates || '';
  destinationInput.dataset.coordinates = oldCoordinates || '';
  updateAddressClearButtons();
  lastPlannedRouteFeature = null;
  resetForecastDisplay('Kies ‘Toon je reis’ voor dit traject.');
  redraw();
});

// Weergaven: 'start' (alleen zoekkaart), 'results' (vier opties met reistijd), 'detail' (gekozen traject)
// en 'insights' (algemene drukte en afsluitingen). De body krijgt data-view; CSS regelt wat zichtbaar is.
let viewFromHistory = false;
function setView(view) {
  const body = document.body;
  const previous = body.dataset.view;
  if (!viewFromHistory && view !== 'insights' && previous && previous !== 'insights' && previous !== view) {
    // Eerste stap na binnenkomst via een gedeelde link: geen extra stap terug naar een leeg startscherm.
    if (history.state?.view) history.pushState({ view }, '');
    else history.replaceState({ view }, '');
  }
  if (view !== 'insights') body.dataset.lastJourneyView = view;
  body.dataset.view = view;
  body.classList.toggle('is-start', view === 'start');
  body.classList.remove('is-editing');
  document.querySelectorAll('.top-nav a').forEach((link) => {
    const isInsights = link.getAttribute('href') === '#inzichten';
    const isPlanner = link.getAttribute('href') === '#planner';
    const isExamples = link.getAttribute('href') === 'voorbeelden.html';
    const example = Boolean(window.reiswijzerVoorbeeld?.modus);
    link.classList.toggle('active', (isInsights && view === 'insights') || (isPlanner && view !== 'insights' && !example) || (isExamples && view !== 'insights' && example));
  });
  if (view !== 'insights' && location.hash === '#inzichten') history.replaceState({ view }, '', location.pathname + location.search);
  window.scrollTo({ top: 0 });
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}

// Zijn vertrek en bestemming dezelfde plek (zelfde tekst of minder dan 50 m uit elkaar)?
function sameTripEnds() {
  const a = originInput.value.trim().toLowerCase();
  const b = destinationInput.value.trim().toLowerCase();
  if (a && a === b) return true;
  try {
    const from = JSON.parse(originInput.dataset.coordinates || 'null');
    const to = JSON.parse(destinationInput.dataset.coordinates || 'null');
    return Array.isArray(from) && Array.isArray(to) && routeDistanceKm(from, to) < 0.05;
  } catch { return false; }
}

function revealDashboard() {
  if (document.body.dataset.view === 'start') setView('results');
}

function handleHash() {
  if (location.hash === '#inzichten' || location.hash === '#drukte' || location.hash === '#werkzaamheden') setView('insights');
  else if (location.hash === '#planner' && document.body.dataset.view === 'insights') setView(hasPlannedJourney ? (document.body.dataset.lastJourneyView || 'results') : 'start');
}
window.addEventListener('hashchange', handleHash);
window.addEventListener('popstate', (event) => {
  if (['#inzichten', '#drukte', '#werkzaamheden'].includes(location.hash)) return; // regelt handleHash
  let view = event.state?.view || 'start';
  if (view !== 'start' && !hasPlannedJourney) view = 'start';
  viewFromHistory = true;
  try { setView(view); } finally { viewFromHistory = false; }
});
document.querySelector('.top-nav a[href="#planner"]').addEventListener('click', (event) => {
  event.preventDefault();
  if (pendingLinkTrip && !hasPlannedJourney) { pendingLinkTrip = false; document.querySelector('#planButton').click(); return; }
  const last = document.body.dataset.lastJourneyView;
  setView(hasPlannedJourney ? (last === 'detail' || last === 'week' ? last : 'results') : 'start');
});
handleHash();

const plainDate = (iso) => {
  const date = new Date(`${iso}T12:00:00`);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }).format(date) : iso;
};
// Reistijd: onder het uur in minuten, daarboven in uren en minuten.
const durationText = (minutes) => {
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  return `${Math.floor(total / 60)} u${total % 60 ? ` ${total % 60} min` : ''}`;
};
// Leest een getoonde reistijd ("45 min", "3 u 24 min") terug als minuten; NaN als er nog geen tijd staat.
const parseDuration = (text) => {
  const hours = /([0-9]+) *u/.exec(text);
  const mins = /([0-9]+) *min/.exec(text);
  return hours || mins ? Number(hours?.[1] || 0) * 60 + Number(mins?.[1] || 0) : NaN;
};
const durationHtml = (minutes) => {
  const total = Math.round(minutes);
  if (total < 60) return `${total} <small>min</small>`;
  return `${Math.floor(total / 60)} <small>u</small>${total % 60 ? ` ${total % 60} <small>min</small>` : ''}`;
};

const formatKm = (km) => `${km.toFixed(1).replace('.', ',')} km`;

function clockAfter(minutes) {
  const [hour, minute] = (travelTime.value || '08:30').split(':').map(Number);
  const total = hour * 60 + minute + Math.round(minutes);
  const nextDay = total >= 1440;
  const value = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}${nextDay ? ' (+1 dag)' : ''}`;
}

// Vertrek- en aankomsttijd van een optie met de gegeven reistijd, afhankelijk van de tijdkeuze.
function tripClock(minutes) {
  if (timeMode === 'arrive') return { depart: shiftedMoment(travelDate.value, travelTime.value, -Math.round(minutes)).time, arrive: travelTime.value || '08:30' };
  return { depart: travelTime.value || '08:30', arrive: clockAfter(minutes) };
}
const timeLabel = (minutes) => (timeMode === 'arrive' ? `vertrek ${tripClock(minutes).depart}` : `aankomst ${clockAfter(minutes)}`);

function shortPlace(value) {
  return (value || '').split(',')[0].trim() || value;
}

// Zet de reis in de adresbalk, zodat herladen of delen dezelfde reis opent.
const TRIP_KEY = 'reiswijzer-reis';
function updateTripLink(origin, destination) {
  const url = new URL(window.location.href);
  const point = (coordinates) => coordinates.slice(0, 2).map((value) => Number(value).toFixed(5)).join(',');
  url.search = '';
  url.searchParams.set('van', originInput.value.trim());
  url.searchParams.set('naar', destinationInput.value.trim());
  url.searchParams.set('vc', point(origin.coordinates));
  url.searchParams.set('nc', point(destination.coordinates));
  if (departureEdited) { url.searchParams.set('datum', travelDate.value); url.searchParams.set('tijd', travelTime.value); }
  if (timeMode === 'arrive') url.searchParams.set('modus', 'aankomst');
  // Voorbeeldmodus (tabblad Voorbeeldreizen) blijft in de link staan, maar vervangt niet je eigen bewaarde reis.
  const example = window.reiswijzerVoorbeeld?.modus;
  if (example) { url.searchParams.set('voorbeeld', '1'); if (window.reiswijzerVoorbeeld.traject) url.searchParams.set('traject', window.reiswijzerVoorbeeld.traject); }
  url.hash = '';
  history.replaceState(history.state, '', url);
  // Onthoud de reis voor dit tabblad, zodat hij terugkomt na een bezoek aan een andere pagina.
  if (!example) try { sessionStorage.setItem(TRIP_KEY, url.search); } catch { /* opslag uitgeschakeld */ }
}

function updateTripBar() {
  document.querySelector('#tripFrom').textContent = shortPlace(originInput.value) || 'Vertrek';
  document.querySelector('#tripTo').textContent = shortPlace(destinationInput.value) || 'Bestemming';
  const date = new Date(`${travelDate.value}T12:00:00`);
  const day = Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }).format(date);
  document.querySelector('#tripWhen').textContent = timeMode === 'arrive'
    ? `${day} · aankomst ${travelTime.value || '08:30'}`
    : departureEdited
    ? `${day} · vertrek ${travelTime.value || '08:30'}`
    : `vertrek nu · ${travelTime.value}`;
}

// Reistijd per optie, in minuten. Auto = rijtijd + verwachte extra tijd door drukte.
function optionMinutes() {
  const bike = parseDuration(document.querySelector('#bikeDuration').textContent);
  const extra = hasCarForecast && activeForecast ? Math.max(0, Math.round(activeForecast.extraMinutes)) : 0;
  const parkBest = parkContext?.data?.candidates?.[0];
  // Ligt er een afsluiting op de route en is er een omleiding, dan telt de omleidingstijd.
  const detour = carClosure?.count && Number.isFinite(carClosure.detourMinutes) ? carClosure.detourMinutes : null;
  const carDrive = detour ?? carBaseMinutes;
  return {
    car: Number.isFinite(carDrive) ? carDrive + extra : null,
    carExtra: extra,
    carDetour: detour !== null,
    carBlocked: Boolean(carClosure?.count) && detour === null,
    bike: Number.isFinite(bike) ? bike : null,
    transit: transitBest()?.minutes ?? null,
    park: parkTrain(parkBest)?.totalMinutes ?? null,
    parkDrive: parkBest ? minutesFromSeconds(parkBest.driveDurationS) : null,
    parkKnown: parkBest ? minutesFromSeconds(parkBest.driveDurationS) + minutesFromSeconds(parkBest.walkingDurationS) : null,
  };
}

// Vult de optierijen: grote reistijd, aankomsttijd, één regel uitleg en sortering op reistijd.
function renderOptionRows() {
  const minutes = optionMinutes();
  const cards = Object.fromEntries([...document.querySelectorAll('.option-card[data-mode]')].map((card) => [card.dataset.mode, card]));
  if (Number.isFinite(minutes.car)) {
    document.querySelector('#carDuration').innerHTML = durationHtml(minutes.car);
    document.querySelector('#carArrival').textContent = timeLabel(minutes.car);
    const trafficText = !hasCarForecast ? 'zonder drukteschatting' : minutes.carExtra > 0 ? `incl. ${minutes.carExtra} min drukte` : 'geen vertraging verwacht';
    document.querySelector('#cardTraffic').textContent = minutes.carDetour
      ? `omleiding door afsluiting${minutes.carExtra > 0 ? ` · incl. ${minutes.carExtra} min drukte` : ''}`
      : minutes.carBlocked ? 'let op: afsluiting op je route' : trafficText;
    if (minutes.carDetour && Number.isFinite(carClosure.detourKm)) document.querySelector('#carDistance').textContent = formatKm(carClosure.detourKm);
    cards.car?.classList.toggle('has-warning', minutes.carDetour || minutes.carBlocked);
  } else {
    document.querySelector('#carArrival').textContent = '';
  }
  document.querySelector('#bikeArrival').textContent = Number.isFinite(minutes.bike) ? timeLabel(minutes.bike) : '';
  document.querySelector('#parkArrival').textContent = parkTrain(parkContext?.data?.candidates?.[0]) ? `${parkContext.data.candidates[0].train.times.depart} → ${parkContext.data.candidates[0].train.times.arrive}` : Number.isFinite(minutes.parkDrive) ? 'treintijd onbekend' : '';
  document.querySelector('#transitArrival').textContent = transitBest() ? transitTimes(transitBest()) : 'bekijk reisadvies';
  // Volgorde: complete reistijden oplopend, daarna P+R (treindeel ontbreekt) en OV (via 9292).
  // Voorbeeldreizen uit de dummydata (voorbeeld-reizen.js) doen mee met een eigen label; de waterbus vult de rij Veerpont.
  const demo = window.reiswijzerVoorbeeld?.timed() || [];
  document.querySelector('#voorbeeldBanner').hidden = !demo.length;
  const timed = [['car', minutes.car], ['bike', minutes.bike], ['transit', minutes.transit], ['park', minutes.park], ...demo].filter(([, value]) => Number.isFinite(value)).sort((a, b) => a[1] - b[1]);
  const order = [...timed.map(([mode]) => mode), ...['car', 'bike'].filter((mode) => !timed.some(([m]) => m === mode)), ...['park', 'transit', 'ferry'].filter((mode) => !timed.some(([m]) => m === mode))];
  order.forEach((mode, index) => { if (cards[mode]) cards[mode].style.order = String(index < timed.length ? index : index + 1); });
  const divider = document.querySelector('#optionsDivider');
  divider.style.order = String(timed.length);
  divider.hidden = !timed.length;
  // Verschil met de snelste optie, zodat de volgorde meteen te lezen is.
  timed.forEach(([mode, value], index) => {
    const label = document.querySelector(`#${mode}Arrival`);
    if (index > 0 && label && value > timed[0][1]) label.textContent = `${mode === 'transit' || mode === 'park' ? label.textContent : timeLabel(value)} · +${durationText(value - timed[0][1])}`;
  });
  Object.values(cards).forEach((card) => card.classList.remove('is-fastest'));
  if (timed.length) cards[timed[0][0]]?.classList.add('is-fastest');
  if (document.body.dataset.view === 'detail') updateDetailHeader(activeMode);
}

function markFastestOption() {
  renderOptionRows();
}

// Kop van de detailweergave: reistijd groot, vertrek → aankomst.
function updateDetailHeader(mode) {
  const minutes = optionMinutes();
  const duration = document.querySelector('#detailDuration');
  const when = document.querySelector('#detailWhen');
  const start = travelTime.value || '08:30';
  const demo = window.reiswijzerVoorbeeld?.header(mode);
  if (demo) {
    duration.textContent = demo.duration;
    when.textContent = demo.when;
  } else if (mode === 'car' && Number.isFinite(minutes.car)) {
    duration.textContent = durationText(minutes.car);
    when.textContent = `${tripClock(minutes.car).depart} → ${tripClock(minutes.car).arrive} · ${document.querySelector('#carDistance').textContent}${minutes.carDetour ? ' · via omleiding' : ''}`;
  } else if (mode === 'bike' && Number.isFinite(minutes.bike)) {
    duration.textContent = durationText(minutes.bike);
    when.textContent = `${tripClock(minutes.bike).depart} → ${tripClock(minutes.bike).arrive} · ${document.querySelector('#bikeDistance').textContent}`;
  } else if (mode === 'park' && parkTrain(parkShown())) {
    const train = parkShown().train;
    duration.textContent = durationText(train.totalMinutes);
    when.textContent = `${train.times.depart} → ${train.times.arrive} · auto + ${transitSummary(train.itinerary).toLowerCase()}`;
  } else if (mode === 'park' && Number.isFinite(minutes.parkDrive)) {
    duration.textContent = `${minutes.parkKnown} min + trein`;
    when.textContent = timeMode === 'arrive'
      ? `aankomen om ${start} · vertrektijd onbekend zolang de treintijd ontbreekt`
      : `${start} → op het station om ${clockAfter(minutes.parkKnown)} · treintijd nog onbekend`;
  } else if (mode === 'transit' && transitChosen()) {
    duration.textContent = durationText(transitChosen().minutes);
    when.textContent = `${transitTimes(transitChosen())} · ${transitSummary(transitChosen())}`;
  } else if (mode === 'transit' || mode === 'ferry') {
    duration.textContent = 'Tijd onbekend';
    when.textContent = timeMode === 'arrive' ? `aankomen om ${start}` : `vertrek ${start}`;
  } else {
    duration.textContent = '';
    when.textContent = '';
  }
  updateBetterTime(mode);
}

// Tip: is vertrekken binnen twee uur van de gekozen tijd duidelijk sneller (≥ 5 min minder drukte)?
function updateBetterTime(mode) {
  const tip = document.querySelector('#betterTime');
  tip.hidden = true;
  if (timeMode === 'arrive' || mode !== 'car' || !hasCarForecast || !Array.isArray(activeForecast?.curve)) return;
  const [hour, minute] = depTime().split(':').map(Number);
  const current = Number(activeForecast.curve[hour]?.extraMinutes);
  if (!Number.isFinite(current)) return;
  let best = null;
  for (let offset = -2; offset <= 2; offset += 1) {
    const candidate = hour + offset;
    if (offset === 0 || candidate < 0 || candidate > 23) continue;
    const extra = Number(activeForecast.curve[candidate]?.extraMinutes);
    if (Number.isFinite(extra) && (!best || extra < best.extra)) best = { hour: candidate, extra };
  }
  const saving = best ? Math.round(current - best.extra) : 0;
  if (saving < 5) return;
  tip.textContent = `Tip: vertrek je om ${String(best.hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}, dan ben je naar verwachting zo'n ${saving} min sneller.`;
  tip.hidden = false;
}

// Klik op een optie: open de details van dat traject.
let carMapShown = true;
async function openDetail(mode) {
  setView('detail');
  if (!window.reiswijzerVoorbeeld?.modus) window.reiswijzerUsage?.count('mode', location.search, mode.startsWith('demo-') ? 'voorbeeld' : mode);
  if (mode === 'car') {
    setSelectedMode('car');
    setModePresentation('car');
    updateDetailHeader('car');
    await restoreCarRoute();
    return;
  }
  carMapShown = false;
  updateDetailHeader(mode);
  await runSelectedMode(mode);
  updateDetailHeader(mode);
}

// Toont de eerder berekende autoroute opnieuw op de kaart (na het bekijken van een andere optie).
async function restoreCarRoute() {
  updateCarRouteLine();
  if (carMapShown || !lastPlannedRouteFeature) return;
  try {
    const { origin, destination } = await getJourneyLocations();
    const route = await mapsProvider.route(origin, destination);
    if (route.cancelled || activeMode !== 'car') return;
    carMapShown = true;
    updateCarRouteLine();
    const closures = await showRouteClosureImpact(route.feature).catch(() => null);
    if (closures?.length && activeMode === 'car') await showAlternativeRoute(route, origin, destination, closures);
    updateCarRouteLine();
    setModePresentation('car');
  } catch (error) {
    showToast(error.message || 'De autoroute kan nu niet worden getoond.');
  }
}

// Rekent na het plannen ook de fiets- en P+R-tijd uit, zodat alle vier de opties direct een reistijd tonen.
async function updateOtherModeTimes(origin, destination) {
  if (!mapsProvider.routeSummary) return;
  document.querySelector('#bikeDuration').innerHTML = '… <small>min</small>';
  document.querySelector('#parkDuration').innerHTML = '… <small>min</small>';
  transitPlan = null;
  transitSelected = 0;
  parkSelectedId = null;
  document.querySelector('#transitDuration').innerHTML = '… <small>min</small>';
  window.reiswijzerVoorbeeld?.clear();
  document.querySelector('#voorbeeldBanner').hidden = true;
  const [bike, park, transit] = await Promise.allSettled([
    mapsProvider.routeSummary(origin, destination, 'cycling-regular'),
    loadParkAndRide(origin, destination),
    loadTransit(origin, destination),
    window.reiswijzerVoorbeeld?.load(origin, destination),
  ]);
  if (bike.status === 'fulfilled') {
    document.querySelector('#bikeDuration').innerHTML = durationHtml(bike.value.durationMinutes);
    document.querySelector('#bikeDistance').textContent = formatKm(bike.value.distanceKm);
    document.querySelector('#bikeMeta').textContent = 'Fietsroute via OpenStreetMap';
  } else {
    document.querySelector('#bikeDuration').innerHTML = '— <small>min</small>';
    document.querySelector('#bikeDistance').textContent = 'Fietsroute niet beschikbaar';
  }
  if (park.status === 'fulfilled') {
    parkContext = { origin, destination, data: park.value };
    showParkCard(park.value);
    renderParkPanel(park.value);
  } else {
    document.querySelector('#parkDuration').innerHTML = '— <small>min</small>';
    document.querySelector('#parkDistance').textContent = 'P+R-opties niet beschikbaar';
  }
  transitPlan = transit.status === 'fulfilled' ? transit.value : { status: 'offline', itineraries: [] };
  showTransitCard();
  void loadDonkeyAvailability(destination.coordinates);
  markFastestOption();
}

document.querySelector('#planButton').addEventListener('click', async () => {
  if (!originInput.value.trim() || !destinationInput.value.trim()) {
    const empty = !originInput.value.trim() ? originInput : destinationInput;
    showToast(empty === originInput ? 'Vul eerst in waar je vertrekt.' : 'Vul eerst in waar je naartoe wilt.');
    empty.focus();
    return;
  }
  if (sameTripEnds()) {
    showToast('Vertrek en bestemming zijn hetzelfde. Kies een ander adres.');
    destinationInput.focus();
    destinationInput.select();
    return;
  }
  // Niet zelf aangepast? Dan rekenen we met het actuele moment.
  if (!departureEdited) setDepartureToNow();
  // Een andere dag dan vandaag gekozen: dan wil je vooruit plannen en opent het weekscherm (week-view.js).
  if (window.reiswijzerWeek?.shouldOpen()) {
    try { await window.reiswijzerWeek.open(); }
    catch (error) { showToast(error.message || 'De week kon niet worden berekend.'); }
    return;
  }
  // Altijd eerst het overzicht met alle vier de opties; de autoroute is de basis voor de berekening.
  setSelectedMode('car');
  setModePresentation('car');
  setView('results');
  hasPlannedJourney = true;
  carMapShown = true;
  carBaseMinutes = null;
  carDepartureOverride = null;
  updateTripBar();
  clearTimeout(routePreviewTimer);
  routePreviewSequence += 1;
  redraw();
  resetForecastDisplay('Kies ‘Toon je reis’ om dit traject te bekijken.');
  setTrafficStatus('Je reis wordt berekend…', 'Route, reistijd en afsluitingen ophalen.');
  lastPlannedRouteFeature = null;
  if (mapsProvider.server && mapsProvider.configured) {
    const button = document.querySelector('#planButton');
    button.disabled = true;
    button.innerHTML = 'Route berekenen…';
    try {
      const { origin, destination } = await getJourneyLocations();
      rememberPlace({ label: originInput.value.trim(), coordinates: origin.coordinates });
      rememberPlace({ label: destinationInput.value.trim(), coordinates: destination.coordinates });
      updateTripLink(origin, destination);
      if (!window.reiswijzerVoorbeeld?.modus) window.reiswijzerUsage?.count('trip', location.search);
      const route = await mapsProvider.route(origin, destination);
      if (route.cancelled) return;
      updateCarRouteLine();
      carBaseMinutes = route.durationMinutes;
      if (timeMode === 'arrive') carDepartureOverride = shiftedMoment(travelDate.value, travelTime.value, -carBaseMinutes);
      redraw();
      document.querySelector('#carDistance').textContent = `${route.distanceKm.toFixed(1).replace('.', ',')} km`;
      renderOptionRows();
      lastPlannedRouteFeature = route.feature;
      const otherModesPromise = updateOtherModeTimes(origin, destination).catch(() => {});
      const closureImpactPromise = showRouteClosureImpact(route.feature).catch((closureError) => {
        showToast(closureError.message || 'Afsluitingen konden niet aan de route worden gekoppeld.');
      });
      button.innerHTML = 'Historische verwachting…';
      try {
        let forecast = await mapsProvider.forecast(route.feature, depDate(), depTime());
        if (timeMode === 'arrive' && forecast.available) {
          // Met drukte duurt de rit langer, dus moet je eerder weg: reken opnieuw met dat vertrekmoment.
          const adjusted = shiftedMoment(travelDate.value, travelTime.value, -(carBaseMinutes + Math.max(0, Math.round(forecast.extraMinutes))));
          if (adjusted.time !== depTime() || adjusted.date !== depDate()) {
            carDepartureOverride = adjusted;
            forecast = await mapsProvider.forecast(route.feature, depDate(), depTime());
          }
        }
        if (forecast.available) {
          showHistoricalForecast(forecast);
        } else {
          hasCarForecast = false;
          hasCarDelay = false;
          updateCarRouteLine();
          setTrafficStatus('Geen drukteverwachting voor deze route', 'De reistijd is berekend zonder drukte, omdat er langs deze route niet wordt gemeten.');
          document.querySelector('#extraTravelTime').textContent = '— min';
          document.querySelector('#extraTravelTimeNote').textContent = 'Deze route heeft onvoldoende dekking door de meetpunten';
          document.querySelector('#confidenceNote').textContent = 'Geen historische routedekking';
          document.querySelector('#cardTraffic').textContent = 'Geen meetpunt dichtbij de route';
          document.querySelector('#sourceNote').textContent = 'De basisroute komt van OpenRouteService. De historische meetpunten liggen te ver van deze route om een verkeersverwachting te geven.';
          document.querySelector('#chartEmpty').textContent = 'Voor deze route zijn niet genoeg historische meetpunten beschikbaar.';
          document.querySelector('.forecast-chip').innerHTML = '<i></i> Geen historische meetpunten op deze route';
          drawForecastCurve([], depTime());
        }
      } catch (forecastError) {
        hasCarForecast = false;
        hasCarDelay = false;
        updateCarRouteLine();
        setTrafficStatus('Drukteverwachting nu niet beschikbaar', 'De reistijd is berekend zonder drukte.');
        document.querySelector('#extraTravelTime').textContent = '— min';
        document.querySelector('#extraTravelTimeNote').textContent = 'Geen verkeersverwachting beschikbaar';
        document.querySelector('#confidenceNote').textContent = 'NDW-meetpunten niet bereikbaar';
        document.querySelector('#chartEmpty').textContent = 'De historische druktegolf is nu niet beschikbaar.';
        document.querySelector('#sourceNote').textContent = `De basisroute komt van OpenRouteService. ${forecastError.message} Er is geen live verkeersinformatie.`;
        document.querySelector('.forecast-chip').innerHTML = '<i></i> Historische verwachting tijdelijk niet beschikbaar';
        showToast(forecastError.message);
      }
      const routeClosures = await closureImpactPromise;
      if (routeClosures?.length) {
        showClosureStatus(routeClosures);
        await showAlternativeRoute(route, origin, destination, routeClosures);
      }
      await otherModesPromise;
      markFastestOption();
      document.querySelector('.map-card').classList.add('map-active');
      updateCarRouteLine();
    } catch (error) {
      setTrafficStatus('Reis niet beschikbaar', error.message || 'Controleer je vertrek en bestemming.');
      showToast(error.message || 'Route berekenen is niet gelukt.');
    } finally {
      button.disabled = false;
      button.innerHTML = '<span>→</span> Toon je reis';
    }
  } else if (mapsProvider.server) {
    setTrafficStatus('Routekoppeling ontbreekt', 'Voeg je gratis routekoppeling toe.');
    showToast('Voeg eerst je gratis HeiGIT / OpenRouteService-sleutel toe aan .env.');
  } else {
    setTrafficStatus('Reisplanner niet gestart', 'Start de lokale reisplanner om routes te bekijken.');
    showToast('Start de Reiswijzer via de lokale server. Voor routes zijn de gratis HeiGIT / OpenRouteService-sleutel en historische meetbestanden nodig.');
  }
});

// Eerder gebruikte adressen: alleen in deze browser bewaard (localStorage), maximaal zes.
const RECENT_KEY = 'reiswijzer-recente-adressen';
function recentPlaces() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((item) => item?.label && Array.isArray(item.coordinates)) : [];
  } catch { return []; }
}
function rememberPlace(place) {
  if (!place?.label || !Array.isArray(place.coordinates)) return;
  const list = [{ label: place.label, coordinates: place.coordinates.slice(0, 2) }, ...recentPlaces().filter((item) => item.label !== place.label)].slice(0, 6);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* opslag vol of uitgeschakeld */ }
}

function choosePlace(input, place) {
  input.value = place.label;
  input.dataset.coordinates = JSON.stringify(place.coordinates);
  closeSuggestions(input);
  updateAddressClearButtons();
  redraw();
  scheduleRoutePreview();
}

function renderSuggestions(input, results, { heading = '', emptyText = '', onClear = null } = {}) {
  const panel = document.querySelector(`#${input.id}Suggestions`);
  panel.replaceChildren();
  if (heading) {
    const head = document.createElement('div');
    head.className = 'address-suggestions-heading';
    const title = document.createElement('span');
    title.textContent = heading;
    head.append(title);
    if (onClear) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'address-suggestions-clear';
      clear.textContent = 'Wis lijst';
      clear.addEventListener('click', onClear);
      head.append(clear);
    }
    panel.append(head);
  }
  if (!results.length && emptyText) {
    const empty = document.createElement('div');
    empty.className = 'address-suggestion is-empty';
    empty.textContent = emptyText;
    panel.append(empty);
  }
  results.forEach((result) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'address-suggestion';
    option.textContent = result.label;
    option.addEventListener('click', () => choosePlace(input, result));
    panel.append(option);
  });
  panel.classList.toggle('open', panel.childElementCount > 0);
}

function showRecentPlaces(input) {
  const other = input === originInput ? destinationInput : originInput;
  const recent = recentPlaces().filter((item) => item.label !== other.value.trim());
  if (!recent.length) return;
  renderSuggestions(input, recent, {
    heading: 'Eerder gebruikt',
    onClear: () => { try { localStorage.removeItem(RECENT_KEY); } catch { /* niets te wissen */ } closeSuggestions(input); input.focus(); },
  });
}

function closeSuggestions(input) {
  document.querySelector(`#${input.id}Suggestions`).classList.remove('open');
}

function attachAddressSearch(input) {
  const panel = document.querySelector(`#${input.id}Suggestions`);
  const clearButton = document.querySelector(`#clear${input.id[0].toUpperCase()}${input.id.slice(1)}`);
  input.addEventListener('input', () => {
    setSelectedMode('car');
    setModePresentation('car');
    if (input === destinationInput) resetDonkeyAvailability('Kies een bestemming om Donkey-fietsen in de buurt te zien');
    if (clearButton) clearButton.hidden = !input.value.trim();
    delete input.dataset.coordinates;
    lastPlannedRouteFeature = null;
    resetForecastDisplay('Kies ‘Toon je reis’ om dit traject te bekijken.');
    routePreviewSequence += 1;
    mapsProvider.clearRoute?.();
    document.querySelector('#routeMapStatus').textContent = 'Kies twee locaties om de autoroute te zien';
    redraw();
    clearTimeout(suggestionTimers.get(input.id));
    const query = input.value.trim();
    if (query.length < 3) {
      panel.classList.remove('open');
      panel.replaceChildren();
      if (!query) showRecentPlaces(input);
      return;
    }
    suggestionTimers.set(input.id, setTimeout(async () => {
      try {
        if (!mapsProvider.configured && !(await mapsProvider.recheck?.())) {
          throw new Error(mapsProvider.server
            ? 'Adreszoeken werkt niet: de ORS_API_KEY ontbreekt in .env.'
            : 'De lokale server is niet bereikbaar. Start hem met node server.js en laad de pagina opnieuw.');
        }
        const results = await mapsProvider.suggestions(query);
        if (input.value.trim() !== query) return;
        renderSuggestions(input, results, { emptyText: 'Geen adres gevonden. Probeer straat + huisnummer + plaats, of een postcode.' });
      } catch (error) {
        panel.classList.remove('open');
        showToast(error.message);
      }
    }, 350));
  });
  // Toetsenbord: pijltjes door de lijst, Enter kiest (of plant de reis), Escape sluit.
  input.addEventListener('keydown', (event) => {
    const options = [...panel.querySelectorAll('button.address-suggestion')];
    const isOpen = panel.classList.contains('open') && options.length > 0;
    const activeIndex = options.findIndex((option) => option.classList.contains('is-active'));
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isOpen) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = activeIndex < 0 ? (step > 0 ? 0 : options.length - 1) : (activeIndex + step + options.length) % options.length;
      options.forEach((option, index) => option.classList.toggle('is-active', index === next));
      options[next].scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (isOpen && (activeIndex >= 0 || !input.dataset.coordinates)) options[Math.max(0, activeIndex)].click();
      else closeSuggestions(input);
      const other = input === originInput ? destinationInput : originInput;
      if (!other.value.trim()) other.focus();
      else if (input.value.trim()) document.querySelector('#planButton').click();
    } else if (event.key === 'Escape') {
      closeSuggestions(input);
    }
  });
  input.addEventListener('change', () => {
    setSelectedMode('car');
    setModePresentation('car');
    lastPlannedRouteFeature = null;
    resetForecastDisplay('Kies ‘Toon je reis’ om dit traject te bekijken.');
    redraw();
  });
  input.addEventListener('focus', () => {
    if (input.value.trim().length >= 3 && panel.childElementCount) panel.classList.add('open');
    else if (!input.value.trim()) showRecentPlaces(input);
  });
  clearButton?.addEventListener('click', () => {
    input.value = '';
    delete input.dataset.coordinates;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  document.addEventListener('click', (event) => {
    if (!panel.contains(event.target) && event.target !== input) closeSuggestions(input);
  });
}

attachAddressSearch(originInput);
attachAddressSearch(destinationInput);
document.querySelectorAll('.option-card[data-mode]').forEach((card) => {
  card.addEventListener('click', () => openDetail(card.dataset.mode));
});
// Terug naar de opties: dezelfde stap als de terugknop van de browser, zodat de geschiedenis niet volloopt.
document.querySelector('#detailBack').addEventListener('click', () => {
  if (history.state?.view === 'detail') history.back();
  else setView('results');
});
// Logo linksboven: terug naar het lege startscherm met de zoekbalk.
function goToStart() {
  [originInput, destinationInput].forEach((input) => {
    input.value = '';
    delete input.dataset.coordinates;
    closeSuggestions(input);
  });
  updateAddressClearButtons();
  setTimeMode('depart');
  departureEdited = false;
  setDepartureToNow();
  hasPlannedJourney = false;
  lastPlannedRouteFeature = null;
  routePreviewSequence += 1;
  clearTimeout(routePreviewTimer);
  setSelectedMode('car');
  setModePresentation('car');
  resetForecastDisplay();
  mapsProvider.clearRoute?.();
  mapsProvider.clearRouteClosures?.();
  mapsProvider.clearAlternativeRoute?.();
  try { sessionStorage.removeItem(TRIP_KEY); } catch { /* opslag uitgeschakeld */ }
  pendingLinkTrip = false;
  setView('start');
  history.replaceState({ view: 'start' }, '', location.pathname);
  redraw();
  originInput.focus();
}
document.querySelector('.site-header .brand').addEventListener('click', (event) => {
  event.preventDefault();
  goToStart();
});
document.querySelector('#tripReturn').addEventListener('click', () => {
  document.querySelector('#swapButton').click();
  document.querySelector('#planButton').click();
});
// Enter in het datum- of tijdveld plant de reis.
[travelDate, travelTime].forEach((control) => control.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); document.querySelector('#planButton').click(); }
}));
document.querySelector('#tripEdit').addEventListener('click', () => {
  document.body.classList.toggle('is-editing');
  if (document.body.classList.contains('is-editing')) originInput.focus();
});
// 'Mijn locatie': vraagt de browser om de locatie en zoekt het dichtstbijzijnde adres erbij.
// De locatie wordt alleen gebruikt om het adres op te zoeken en wordt nergens bewaard.
// Geeft { label, coordinates } terug, of null als het niet lukt (met een melding).
function locateMe(button) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { showToast('Je browser kan je locatie niet delen. Vul je adres zelf in.'); resolve(null); return; }
    button.disabled = true;
    button.classList.add('is-busy');
    const done = (value) => { button.disabled = false; button.classList.remove('is-busy'); resolve(value); };
    navigator.geolocation.getCurrentPosition(async (position) => {
      const coordinates = [Number(position.coords.longitude.toFixed(5)), Number(position.coords.latitude.toFixed(5))];
      let label = '';
      try {
        const response = await fetch(`/api/reverse?lat=${coordinates[1]}&lon=${coordinates[0]}`);
        if (response.ok) label = (await response.json()).label || '';
      } catch { /* zonder adres gebruiken we alleen het punt */ }
      done({ label: label || 'Mijn locatie', coordinates });
    }, (error) => {
      showToast(error.code === 1
        ? 'Je hebt het delen van je locatie niet toegestaan. Vul je adres zelf in, of sta het toe in je browser.'
        : 'Je locatie kon niet worden bepaald. Vul je adres zelf in.');
      done(null);
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
}
async function useMyLocation() {
  const place = await locateMe(document.querySelector('#locateOrigin'));
  if (!place) return;
  choosePlace(originInput, place);
  if (!destinationInput.value.trim()) destinationInput.focus();
}

// ---------- Afsluitingen op Inzichten: lijst, zoeken op adres en eigen locatie ----------
let closuresNear = null; // { label, coordinates: [lon, lat] }
let closuresRadiusKm = 5;

function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Tekent de lijst. Is er een plek gekozen, dan alleen de afsluitingen binnen de straal, dichtstbij eerst.
function renderClosuresList() {
  const list = document.querySelector('#closuresList');
  const summary = document.querySelector('#closuresNearSummary');
  const moreButton = document.querySelector('#closuresMore');
  if (!list || !Array.isArray(plannedClosures)) return;
  const now = Date.now();
  let items = plannedClosures.map((item) => ({ item, km: closuresNear && item.point ? kmBetween(closuresNear.coordinates, [item.point.lon, item.point.lat]) : null }));
  if (closuresNear) {
    items = items.filter((entry) => entry.km !== null && entry.km <= closuresRadiusKm).sort((a, b) => a.km - b.km);
    const place = shortPlace(closuresNear.label);
    summary.hidden = false;
    summary.textContent = items.length
      ? `${items.length === 1 ? 'Eén afsluiting' : `${items.length} afsluitingen`} binnen ${closuresRadiusKm} km van ${place}, dichtstbij eerst.`
      : `Geen afsluitingen binnen ${closuresRadiusKm} km van ${place} in de komende 14 dagen.${closuresRadiusKm < 10 ? ' Kies een grotere afstand om verder te kijken.' : ''}`;
  } else {
    summary.hidden = true;
  }
  document.querySelector('#closuresRadius').hidden = !closuresNear;
  list.classList.remove('expanded');
  if (!items.length) {
    list.innerHTML = closuresNear ? '' : '<div class="closures-empty">Geen afsluitingen gevonden voor nu of de komende 14 dagen in het geselecteerde gebied.</div>';
    moreButton.hidden = true;
    return;
  }
  list.innerHTML = items.map(({ item, km }, index) => {
    const active = Date.parse(item.start) <= now;
    const endToday = new Date(item.start).toDateString() === new Date(item.end).toDateString();
    const period = `${formatClosureTime(item.start)} – ${formatClosureTime(item.end, !endToday)}`;
    const workLabel = item.workType === 'bridge' ? 'Brugwerkzaamheden bij' : item.workType === 'tunnel' ? 'Tunnelwerkzaamheden bij' : 'Wegafsluiting bij';
    const roadLabel = item.road || `${workLabel} ${item.place}`;
    const typeLabel = item.full ? 'Volledige afsluiting' : 'Gedeeltelijke afsluiting';
    const badge = active ? 'Nu actief' : 'Gepland';
    const distance = km === null ? '' : `<span class="closure-distance">${km < 1 ? `${Math.min(950, Math.max(50, Math.round(km * 20) * 50))} m` : formatKm(km)}</span>`;
    return `<article class="closure-item ${index >= 12 ? 'closure-extra' : ''}"><span class="closure-indicator ${active ? 'active' : ''}"></span><div class="closure-body"><div class="closure-topline"><span class="closure-status ${active ? 'active' : ''}">${badge}</span><span class="closure-type">${typeLabel}</span>${distance}</div><h3>${escapeHtml(roadLabel)}</h3><p>${escapeHtml(item.place)} · ${escapeHtml(period)}</p></div><a class="closure-map-link" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(item.point.lat)}&mlon=${encodeURIComponent(item.point.lon)}#map=15/${encodeURIComponent(item.point.lat)}/${encodeURIComponent(item.point.lon)}" target="_blank" rel="noopener noreferrer" aria-label="Bekijk locatie op de kaart">Kaart ↗</a></article>`;
  }).join('');
  moreButton.hidden = items.length <= 12;
  moreButton.textContent = `Toon alle ${items.length} meldingen`;
  moreButton.onclick = () => {
    const expanded = list.classList.toggle('expanded');
    moreButton.textContent = expanded ? 'Toon minder meldingen' : `Toon alle ${items.length} meldingen`;
  };
}

function setClosuresNear(place) {
  const input = document.querySelector('#closuresPlace');
  closuresNear = place;
  input.value = place ? place.label : '';
  document.querySelector('#closuresPlaceSuggestions').classList.remove('open');
  document.querySelector('#closuresClear').hidden = !input.value;
  document.querySelector('#closuresLocate').hidden = Boolean(input.value);
  renderClosuresList();
}

(() => {
  const input = document.querySelector('#closuresPlace');
  if (!input) return;
  const panel = document.querySelector('#closuresPlaceSuggestions');
  let timer = null;
  const showOptions = (results, emptyText) => {
    panel.replaceChildren();
    if (!results.length && emptyText) {
      const empty = document.createElement('div');
      empty.className = 'address-suggestion is-empty';
      empty.textContent = emptyText;
      panel.append(empty);
    }
    results.forEach((result) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'address-suggestion';
      option.textContent = result.label;
      option.addEventListener('click', () => setClosuresNear(result));
      panel.append(option);
    });
    panel.classList.toggle('open', panel.childElementCount > 0);
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const query = input.value.trim();
    document.querySelector('#closuresClear').hidden = !query;
    document.querySelector('#closuresLocate').hidden = Boolean(query);
    if (closuresNear) { closuresNear = null; renderClosuresList(); }
    if (query.length < 3) { panel.classList.remove('open'); return; }
    timer = setTimeout(async () => {
      try {
        const results = await mapsProvider.suggestions(query);
        if (input.value.trim() === query) showOptions(results, 'Geen adres gevonden. Probeer een plaats, straat of postcode.');
      } catch (error) {
        panel.classList.remove('open');
        showToast(error.message || 'Adres zoeken is niet gelukt.');
      }
    }, 350);
  });
  input.addEventListener('keydown', (event) => {
    const options = [...panel.querySelectorAll('button.address-suggestion')];
    const open = panel.classList.contains('open') && options.length > 0;
    const activeIndex = options.findIndex((option) => option.classList.contains('is-active'));
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && open) {
      event.preventDefault();
      const next = (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options.forEach((option, index) => option.classList.toggle('is-active', index === next));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      (options[activeIndex] || options[0]).click();
    } else if (event.key === 'Escape') {
      panel.classList.remove('open');
    }
  });
  document.addEventListener('click', (event) => { if (!event.target.closest('.closures-search-field')) panel.classList.remove('open'); });
  document.querySelector('#closuresClear').addEventListener('click', () => { setClosuresNear(null); input.focus(); });
  document.querySelector('#closuresLocate').addEventListener('click', async () => {
    const place = await locateMe(document.querySelector('#closuresLocate'));
    if (place) setClosuresNear(place);
  });
  document.querySelector('#closuresRadius').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-km]');
    if (!button) return;
    closuresRadiusKm = Number(button.dataset.km);
    document.querySelectorAll('#closuresRadius button').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    renderClosuresList();
  });
})();

document.querySelector('#locateOrigin').addEventListener('click', (event) => { event.preventDefault(); useMyLocation(); });

function updateAddressClearButtons() {
  document.querySelector('#locateOrigin').hidden = Boolean(originInput.value.trim());
  document.querySelector('#clearOrigin').hidden = !originInput.value.trim();
  document.querySelector('#clearDestination').hidden = !destinationInput.value.trim();
  updateStartStep();
}
// Op het startscherm staan eerst alleen 'Vanaf' en 'Naar'. Datum, tijd en de knop verschijnen
// zodra beide adressen zijn gekozen (of ingetypt en het veld is verlaten).
function updateStartStep() {
  const card = document.querySelector('.planner-card');
  const filled = originInput.value.trim() && destinationInput.value.trim();
  const chosen = originInput.dataset.coordinates && destinationInput.dataset.coordinates;
  const typing = [originInput, destinationInput].includes(document.activeElement);
  const show = Boolean(filled && (chosen || !typing));
  if (show && !card.classList.contains('has-places') && document.body.dataset.view === 'start') card.classList.add('reveal-times');
  card.classList.toggle('has-places', show);
}
[originInput, destinationInput].forEach((input) => input.addEventListener('blur', () => setTimeout(updateStartStep, 150)));
document.querySelectorAll('.time-mode button').forEach((button) => button.addEventListener('click', () => {
  if (button.dataset.timeMode === timeMode) return;
  setTimeMode(button.dataset.timeMode);
  if (document.body.dataset.view !== 'start') document.body.classList.add('is-editing');
  resetForecastDisplay('Kies ‘Toon je reis’ voor deze tijd.');
  redraw();
  if (timeMode === 'arrive') travelTime.focus();
}));
[travelDate, travelTime].forEach((control) => control.addEventListener('change', () => {
  departureEdited = true;
  if (document.body.dataset.view !== 'start') document.body.classList.add('is-editing');
  if (activeMode === 'car') {
    resetForecastDisplay('Kies ‘Toon je reis’ voor deze vertrektijd.');
    redraw();
  }
}));

let params = new URLSearchParams(window.location.search);
// Het logo op een andere pagina linkt naar ?nieuw=1: dan begint alles opnieuw.
if (params.has('nieuw')) {
  try { sessionStorage.removeItem(TRIP_KEY); } catch { /* opslag uitgeschakeld */ }
  params = new URLSearchParams();
  history.replaceState(history.state, '', location.pathname + location.hash);
} else if (!params.get('van') && !params.get('naar')) {
  // Terug van een andere pagina: de laatst geplande reis van dit tabblad komt terug.
  let saved = '';
  try { saved = sessionStorage.getItem(TRIP_KEY) || ''; } catch { /* opslag uitgeschakeld */ }
  const restored = new URLSearchParams(saved);
  if (restored.get('van') && restored.get('naar')) {
    params = restored;
    history.replaceState(history.state, '', `${location.pathname}?${restored}${location.hash}`);
  }
}
const coordinatesFromParam = (value) => {
  const parts = (value || '').split(',').map(Number);
  return parts.length === 2 && parts.every(Number.isFinite) && Math.abs(parts[1]) <= 90 && Math.abs(parts[0]) <= 180 ? parts : null;
};
if (params.get('van')) originInput.value = params.get('van');
if (params.get('naar')) destinationInput.value = params.get('naar');
if (params.get('van') && coordinatesFromParam(params.get('vc'))) originInput.dataset.coordinates = JSON.stringify(coordinatesFromParam(params.get('vc')));
if (params.get('naar') && coordinatesFromParam(params.get('nc'))) destinationInput.dataset.coordinates = JSON.stringify(coordinatesFromParam(params.get('nc')));
const openTripFromLink = Boolean(params.get('van') && params.get('naar'));
// Reis uit de link die nog niet is gepland omdat de pagina op Inzichten opende.
let pendingLinkTrip = openTripFromLink && ['#inzichten', '#drukte', '#werkzaamheden'].includes(location.hash);
if (!openTripFromLink && !history.state?.view && document.body.dataset.view === 'start') history.replaceState({ view: 'start' }, '');
if (params.get('datum')) { travelDate.value = params.get('datum'); departureEdited = true; }
if (params.get('tijd')) { travelTime.value = params.get('tijd'); departureEdited = true; }
if (params.get('modus') === 'aankomst') setTimeMode('arrive');
updateAddressClearButtons();
redraw();
loadPlannedClosures();

window.routeProviderReady?.then((provider) => {
  mapsProvider = provider;
  if (provider.server && provider.configured) {
    document.querySelector('.forecast-chip').innerHTML = '<i></i> OpenRouteService-route · eigen prognose volgt';
    document.querySelector('#sourceNote').textContent = 'De route gebruikt OpenRouteService en OpenStreetMap. Jouw meetdata is nog niet verwerkt in een verkeersprognose.';
    document.querySelector('#routeMapStatus').textContent = 'Kies twee locaties om de autoroute te zien';
    if (openTripFromLink && !['#inzichten', '#drukte', '#werkzaamheden'].includes(location.hash)) document.querySelector('#planButton').click();
    else if (originInput.value.trim() && destinationInput.value.trim()) previewRouteOnMap();
  } else if (provider.server) {
    document.querySelector('.forecast-chip').innerHTML = '<i></i> Kaart actief · routekoppeling vereist';
  }
});
