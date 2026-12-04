// Tabblad "Voorbeeldreizen": alle trajecten uit de dummydataset (data/dummy/reisplanner.json) als reisopties,
// met per traject de keten, tijden, deelfietsen, de bandbreedte rustig–spits en een kaart met rechte lijnen.
// Los van de reisplanner, zodat die zijn eigen (echte) data houdt. Alles is voorbeelddata en staat zo gemarkeerd.
(() => {
  const CATEGORIES = [
    ['trein_deelfiets', 'Trein + deelfiets'], ['bus_deelfiets', 'Bus + deelfiets'], ['pr_deelfiets', 'P+R + deelfiets'],
    ['waterbus', 'Waterbus'], ['trein', 'Trein'], ['bus', 'Bus'], ['pr', 'P+R-bus'],
  ];
  const CATEGORY_NAMES = Object.fromEntries(CATEGORIES);
  const LEG_MODES = { wandelen: 'walk', overstap: 'transfer', deelfiets: 'bike', trein: 'train', bus: 'bus', waterbus: 'water' };
  const MODE_NAMES = { train: 'Trein', bus: 'Bus', water: 'Waterbus', bike: 'Deelfiets', walk: 'Lopen', transfer: 'Overstap' };
  const COLORS = { train: '#144673', bus: '#0b7a8a', water: '#1c7fb5', bike: '#d4622b', walk: '#168268' };
  const BAR_CLASS = { walk: 'cb-walk', transfer: 'cb-transfer', train: 'cb-ov', bus: 'cb-bus', water: 'cb-water', bike: 'cb-bike' };
  const ICONS = {
    walk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4" r="2"/><path d="M10 21l2-6 3 3v3M9 12l2-4 4 3 3 1M11 8l-2 1-2 4"/></svg>',
    train: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M8 16l-1 4M16 16l1 4"/></svg>',
    bike: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8M10 8l2 8h-6"/></svg>',
    bus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="14" rx="2.5"/><path d="M5 11h14M8 17v3M16 17v3"/></svg>',
    water: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13h16l-2.2 4H6.2z"/><path d="M8 13V9h7l2 4"/><path d="M2 21c2-1.2 3.5-1.2 5 0s3.5 1.2 5 0 3.5-1.2 5 0 3.5 1.2 5 0"/></svg>',
    transfer: '',
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const durationText = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)} u ${minutes % 60} min` : `${minutes} min`);
  const formatKm = (km) => (km >= 0.95 ? `${km.toFixed(1).replace('.', ',')} km` : `${Math.round((km * 1000) / 10) * 10} m`);
  const addMinutes = (clock, minutes) => {
    const [hour, minute] = clock.split(':').map(Number);
    const total = (hour * 60 + minute + minutes) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const chainStepHtml = (step) => `<li class="chain-step ${step.kind}"><span class="chain-time">${step.time ?? ''}</span><span class="chain-mark" aria-hidden="true"></span><span class="chain-body"><strong>${step.title}</strong><small>${step.text}</small></span></li>`;

  let data = null;
  let places = new Map();
  let filter = 'all';
  let map = null;
  let routeLayer = null;

  const placeName = (id) => (places.get(id)?.name || id).replace(/ \(Waterbus\)$/, '');
  const legsOf = (route) => route.legs.map((leg) => ({ ...leg, mode: LEG_MODES[leg.mode] || 'walk' }));
  const labelOf = (route) => {
    const train = route.legs.some((leg) => leg.mode === 'trein');
    if (route.category === 'pr_deelfiets' && route.to.startsWith('PR-')) return train ? 'Deelfiets + trein + P+R' : 'Deelfiets + P+R';
    return route.category === 'pr_deelfiets' && train ? 'P+R + trein + deelfiets' : CATEGORY_NAMES[route.category] || 'Voorbeeldreis';
  };
  const mainMode = (route) => (legsOf(route).find((leg) => ['train', 'bus', 'water'].includes(leg.mode))?.mode || 'bike');
  const minutesOf = (route) => route.avg_duration_min ?? route.total_duration_min;
  const firstDeparture = (route) => route.sample_departures?.[0] || '08:00';

  function chainMini(route) {
    return `<span class="chain-mini">${legsOf(route).filter((leg) => leg.mode !== 'transfer').map((leg) => `<span class="cm-leg cm-${leg.mode}">${ICONS[leg.mode]}${leg.duration_min}′</span>`).join('<b>›</b>')}</span>`;
  }

  function renderFilters() {
    const counts = Object.fromEntries(CATEGORIES.map(([key]) => [key, data.routes.filter((route) => route.category === key).length]));
    const chips = [['all', `Alles (${data.routes.length})`], ...CATEGORIES.filter(([key]) => counts[key]).map(([key, name]) => [key, `${name} (${counts[key]})`])];
    document.querySelector('#vbFilters').innerHTML = chips.map(([key, name]) => `<button type="button" class="vb-chip" data-filter="${key}" aria-pressed="${key === filter}">${escapeHtml(name)}</button>`).join('');
  }

  function renderList() {
    const groups = CATEGORIES.filter(([key]) => filter === 'all' || filter === key);
    document.querySelector('#vbList').innerHTML = groups.map(([key, name]) => {
      const routes = data.routes.filter((route) => route.category === key);
      if (!routes.length) return '';
      return `<h3 class="vb-group">${escapeHtml(name)}</h3>${routes.map((route) => `
        <button type="button" class="option-card voorbeeld-card" data-route="${escapeHtml(route.id)}">
          <span class="mode-icon voorbeeld" aria-hidden="true">${ICONS[mainMode(route)]}</span>
          <span class="option-body"><span class="option-name">${escapeHtml(labelOf(route))} <span class="option-tag demo-tag">Voorbeelddata</span>${route.added_by ? ' <span class="option-tag vb-added" title="Niet door het projectteam gemaakt">Toegevoegd</span>' : ''}</span>
            <span class="option-sub vb-route-title">${escapeHtml(route.title)}</span>
            <span class="option-sub">${chainMini(route)}${route.frequency_per_hour ? `<span class="option-sep"> · </span>${route.frequency_per_hour}× per uur` : ''}</span></span>
          <span class="option-time"><span class="option-details"><strong>${minutesOf(route)} <small>min</small></strong></span><span class="option-arrival">${route.duration_range_min ? `spits tot ${route.duration_range_min[1]} min` : ''}</span></span>
          <span class="option-chevron" aria-hidden="true">›</span>
        </button>`).join('')}`;
    }).join('');
  }

  function stepsOf(route) {
    let clock = firstDeparture(route);
    const steps = [{ kind: 'stop start', time: clock, title: 'Vertrek', text: escapeHtml(placeName(route.from)) }];
    const stop = (title, text, kind = 'stop') => {
      const last = steps[steps.length - 1];
      if (last.kind.startsWith('stop') && last.title === title) { last.text = text; return; }
      steps.push({ kind, time: clock, title, text });
    };
    legsOf(route).forEach((leg) => {
      const to = escapeHtml(placeName(leg.to));
      if (leg.mode === 'walk') {
        steps.push({ kind: 'leg walk', title: `Lopen · ${leg.duration_min} min`, text: `${leg.distance_m ? `${formatKm(leg.distance_m / 1000)} ` : ''}naar ${to}${leg.note ? ` · ${escapeHtml(leg.note)}` : ''}` });
      } else if (leg.mode === 'transfer') {
        steps.push({ kind: 'leg walk', title: `Overstappen · ${leg.duration_min} min`, text: escapeHtml(leg.note || 'Overstappen') });
      } else if (leg.mode === 'bike') {
        const hub = leg.bikes_at_pickup;
        stop(escapeHtml(hub?.hub_name || placeName(leg.from)), hub ? `Deelfiets pakken · ${hub.bikes_available} van ${hub.capacity} beschikbaar` : 'Deelfiets pakken');
        steps.push({ kind: 'leg bike', title: `Deelfiets · ${leg.duration_min} min`, text: `${leg.distance_km ? `${formatKm(leg.distance_km)} ` : ''}naar ${to}` });
      } else {
        stop(escapeHtml(placeName(leg.from)), 'Instappen');
        const kind = { train: 'rail', bus: 'bus', water: 'ferry' }[leg.mode];
        steps.push({ kind: `leg transit ${kind}`, title: `${escapeHtml(leg.line || MODE_NAMES[leg.mode])} · ${durationText(leg.duration_min)}`, text: `${MODE_NAMES[leg.mode]}${[].concat(leg.via || []).length ? ` via ${[].concat(leg.via).map((id) => escapeHtml(placeName(id))).join(', ')}` : ''}${route.frequency_per_hour ? ` · ${route.frequency_per_hour}× per uur` : ''}` });
        clock = addMinutes(clock, leg.duration_min);
        stop(to, 'Uitstappen');
        return;
      }
      clock = addMinutes(clock, leg.duration_min);
    });
    // Begint de reis direct met instappen op de vertrekhalte, dan is dat één stap.
    if (steps[1]?.kind === 'stop' && steps[1].title === steps[0].text) {
      steps[0].text = `${steps[0].text} · ${steps[1].text.toLowerCase()}`;
      steps.splice(1, 1);
    }
    const end = places.get(route.to);
    const last = steps[steps.length - 1];
    if (last.kind.startsWith('stop')) steps.pop();
    steps.push({ kind: 'stop end', time: addMinutes(firstDeparture(route), minutesOf(route)), title: 'Aankomst', text: escapeHtml(placeName(route.to)) + (end?.employees_estimate ? ` · ca. ${end.employees_estimate.toLocaleString('nl-NL')} werknemers (indicatief)` : '') });
    return steps;
  }

  function extraHtml(route) {
    const boxes = [];
    const end = places.get(route.to);
    if (end?.employees_estimate) boxes.push(`<div class="voorbeeld-box"><strong>Bestemming: ${escapeHtml(placeName(route.to))}</strong><span>ca. ${end.employees_estimate.toLocaleString('nl-NL')} werknemers${end.employer_note ? ` · ${escapeHtml(end.employer_note)}` : ''}</span><small>Zoveel mensen kunnen deze reis maken in plaats van met de auto (voorbeeldcijfer).</small></div>`);
    const hubs = route.bike_availability || (route.bike_hub_at_destination ? [route.bike_hub_at_destination] : []);
    for (const hub of hubs) {
      if (!Number.isFinite(hub.bikes_available)) continue;
      const share = hub.capacity ? Math.round((hub.bikes_available / hub.capacity) * 100) : 0;
      boxes.push(`<div class="voorbeeld-box"><strong>${escapeHtml(hub.hub_name)}</strong><span>${hub.bikes_available} van ${hub.capacity} deelfietsen beschikbaar${Number.isFinite(hub.ebikes_available) ? `, waarvan ${hub.ebikes_available} e-bikes` : ''}</span><i class="voorbeeld-meter"><b style="width:${share}%"></b></i><small>Momentopname uit de voorbeelddata. Later live uit een deelfiets-API.</small></div>`);
    }
    if (route.duration_range_min) {
      const [calm, busy] = route.duration_range_min;
      const bar = (label, value, cls) => `<span class="voorbeeld-range-row"><span>${label}</span><i><b class="${cls}" style="width:${Math.round((value / busy) * 100)}%"></b></i><strong>${value} min</strong></span>`;
      boxes.push(`<div class="voorbeeld-box"><strong>Reistijd rustig en in de spits</strong>${bar('Rustig', calm, 'calm')}${bar('Gemiddeld', minutesOf(route), 'mid')}${bar('Spits', busy, 'busy')}<small>Bandbreedte uit de voorbeelddata.</small></div>`);
    }
    if (route.sample_departures?.length) boxes.push(`<div class="voorbeeld-box"><strong>Voorbeeldvertrektijden</strong><span class="vb-times">${route.sample_departures.map((time) => `<b>${escapeHtml(time)}</b>`).join('')}</span><small>${route.frequency_per_hour ? `${route.frequency_per_hour}× per uur. ` : ''}Verzonnen tijden.</small></div>`);
    return boxes.join('');
  }

  function plannerLink(route) {
    const from = places.get(route.from);
    const to = places.get(route.to);
    const params = new URLSearchParams({ van: placeName(route.from), naar: placeName(route.to), vc: `${from.lon},${from.lat}`, nc: `${to.lon},${to.lat}` });
    return `index.html?${params}`;
  }

  // "Alle trajecten" staat standaard dicht, zodat de drie voorbeelden overzichtelijk bovenaan staan.
  function setAllOpen(open) {
    document.querySelector('#vbAll').hidden = !open;
    const button = document.querySelector('#vbToggle');
    button.setAttribute('aria-expanded', String(open));
    document.querySelector('#vbToggleText').textContent = `${open ? 'Verberg' : 'Toon'} alle ${data ? `${data.routes.length} ` : ''}trajecten uit de dummydata`;
    if (!open || !data) return;
    if (!map && window.L) initMap();
    else if (map) { map.invalidateSize(); if (!history.state?.route) fitAll(); }
  }

  function showRoute(id, { push = true } = {}) {
    const route = data.routes.find((item) => item.id === id);
    if (!route) return;
    setAllOpen(true);
    if (push) history.pushState({ route: id }, '', `#${id}`);
    document.querySelector('#vbListView').hidden = true;
    document.querySelector('#vbDetailView').hidden = false;
    document.querySelector('#vbTitle').textContent = labelOf(route);
    const range = route.duration_range_min ? ` · in de spits ${route.duration_range_min[0]}–${route.duration_range_min[1]} min` : '';
    document.querySelector('#vbWhen').textContent = `${firstDeparture(route)} → ${addMinutes(firstDeparture(route), minutesOf(route))}${range}`;
    document.querySelector('#vbDuration').textContent = durationText(minutesOf(route));
    document.querySelector('#vbText').textContent = `${route.title}.${route.note ? ` ${route.note}` : ''}${route.added_by ? ` ${route.added_by}` : ''}`;
    document.querySelector('#vbChainTitle').textContent = `Je reis: ${labelOf(route)}`;
    document.querySelector('#vbBar').innerHTML = legsOf(route).map((leg) => `<span class="cb-seg ${BAR_CLASS[leg.mode]}" style="flex:${Math.max(leg.duration_min, 3)}">${ICONS[leg.mode]}<b>${leg.duration_min >= 6 ? `${MODE_NAMES[leg.mode]} ${leg.duration_min}` : leg.duration_min}</b></span>`).join('');
    document.querySelector('#vbSteps').innerHTML = stepsOf(route).map(chainStepHtml).join('');
    document.querySelector('#vbExtra').innerHTML = extraHtml(route);
    document.querySelector('#vbLinks').innerHTML = `<a href="${plannerLink(route)}">Vergelijk met auto en fiets in Plan je reis ↗</a>`;
    drawRoute(route);
    document.querySelector('#vbToggle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function showList({ push = true } = {}) {
    if (push) history.pushState({}, '', location.pathname);
    document.querySelector('#vbListView').hidden = false;
    document.querySelector('#vbDetailView').hidden = true;
    routeLayer?.clearLayers();
    fitAll();
  }

  // Kaart: alle punten uit de dataset, en bij een gekozen reis de delen als rechte lijnen.
  const TYPE_STYLE = {
    trein: ['#144673', 'Station'], waterbus: ['#1c7fb5', 'Waterbushalte'], bus: ['#0b7a8a', 'Bushalte'],
    pr: ['#144673', 'P+R'], werklocatie: ['#d8894c', 'Werklocatie'],
  };
  const typeOf = (place) => (place.id.startsWith('PR-') ? 'pr' : ['trein', 'waterbus', 'bus', 'werklocatie'].find((type) => place.types?.includes(type)) || 'bus');

  function initMap() {
    map = L.map('vbMap', { zoomControl: true, scrollWheelZoom: true });
    L.tileLayer('https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png', {
      maxZoom: 19, minZoom: 7,
      attribution: 'Kaart &copy; <a href="https://www.kadaster.nl">Kadaster</a> (PDOK) · Voorbeelddata van het projectteam',
    }).addTo(map);
    const pointLayer = L.layerGroup().addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    const hubs = new Map((data.bike_hubs || []).map((hub) => [hub.location_id, hub]));
    for (const place of data.locations) {
      const type = typeOf(place);
      const [color, name] = TYPE_STYLE[type];
      const hub = hubs.get(place.id);
      const tip = `<strong>${escapeHtml(place.name)}</strong><br>${name}${place.employees_estimate ? ` · ca. ${place.employees_estimate.toLocaleString('nl-NL')} werknemers` : ''}${hub ? `<br>${hub.bikes_available} deelfietsen (voorbeeld)` : ''}`;
      const marker = type === 'pr'
        ? L.marker([place.lat, place.lon], { icon: L.divIcon({ className: 'vb-pr-icon', html: '<span>P</span>', iconSize: [20, 20], iconAnchor: [10, 10] }) })
        : L.circleMarker([place.lat, place.lon], { radius: type === 'werklocatie' ? 6 : 5, color, weight: 3, fillColor: type === 'werklocatie' ? color : '#fff', fillOpacity: 1 });
      marker.bindTooltip(tip).addTo(pointLayer);
    }
    document.querySelector('#vbLegend').innerHTML = Object.values(TYPE_STYLE).filter(([, name]) => name !== 'P+R').map(([color, name]) => `<span><i style="border-color:${color};${name === 'Werklocatie' ? `background:${color}` : ''}"></i>${name}</span>`).join('')
      + '<span><b class="vb-legend-p">P</b>P+R</span><span><em style="background:#144673"></em>Trein</span><span><em style="background:#0b7a8a"></em>Bus</span><span><em style="background:#1c7fb5"></em>Waterbus</span><span><em style="background:#d4622b"></em>Deelfiets</span><span><em class="walk"></em>Lopen</span><span class="vb-legend-note">rechte lijnen, voorbeeld</span>';
    fitAll();
  }

  function fitAll() {
    if (!map) return;
    const inRegion = data.locations.filter((place) => place.id !== 'PR-KZ');
    map.fitBounds(L.latLngBounds(inRegion.map((place) => [place.lat, place.lon])), { padding: [30, 30] });
  }

  function drawRoute(route) {
    if (!map) return;
    routeLayer.clearLayers();
    const bounds = L.latLngBounds([]);
    for (const leg of legsOf(route)) {
      const from = places.get(leg.from);
      const to = places.get(leg.to);
      if (!from || !to || leg.mode === 'transfer') continue;
      const path = [[from.lat, from.lon], [to.lat, to.lon]];
      bounds.extend(path);
      L.polyline(path, { color: '#fff', weight: 10, opacity: 0.95, lineCap: 'round' }).addTo(routeLayer);
      L.polyline(path, { color: COLORS[leg.mode], weight: 6, opacity: 1, lineCap: 'round', dashArray: leg.mode === 'walk' ? '2 9' : null })
        .bindTooltip(`${MODE_NAMES[leg.mode]} · ${leg.duration_min} min (voorbeeld)`, { sticky: true }).addTo(routeLayer);
    }
    const start = places.get(route.from);
    const end = places.get(route.to);
    L.circleMarker([start.lat, start.lon], { radius: 8, color: '#144673', weight: 4, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Vertrek: ${escapeHtml(start.name)}`).addTo(routeLayer);
    L.circleMarker([end.lat, end.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#d8894c', fillOpacity: 1 }).bindTooltip(`Aankomst: ${escapeHtml(end.name)}`).addTo(routeLayer);
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [60, 60], maxZoom: 14 });
  }

  // De drie voorbeeldtrajecten: openen de gewone reisplanner in voorbeeldmodus.
  const SCENARIO_ICONS = { 'Trein + deelfiets': 'train', Waterbus: 'water', 'P+R + deelfiets': 'bike', 'Deelfiets + trein + P+R': 'train', Auto: null, Fiets: null };
  document.querySelector('#vbScenarios').innerHTML = (window.REISWIJZER_VOORBEELDEN || []).map((scenario, index) => `
    <article class="vb-scenario">
      <span class="vb-scenario-top"><span class="vb-scenario-number">Voorbeeld ${index + 1}</span><span class="mode-icon voorbeeld" aria-hidden="true">${ICONS[SCENARIO_ICONS[scenario.soorten[0]]] || ''}</span></span>
      <strong>${escapeHtml(scenario.titel)}</strong>
      <span class="vb-scenario-trip">${escapeHtml(scenario.van)} → ${escapeHtml(scenario.naar)} · vertrek ${escapeHtml(scenario.tijd)}</span>
      <span class="vb-scenario-text">${escapeHtml(scenario.uitleg)}</span>
      <span class="vb-scenario-modes">${scenario.soorten.map((name, i) => `<span class="${i === 0 ? 'is-demo' : ''}">${escapeHtml(name)}</span>`).join('')}</span>
      <span class="vb-scenario-go"><a href="${window.reiswijzerVoorbeeldLink(scenario)}">Bekijk in de reisplanner ›</a><a href="${window.reiswijzerVoorbeeldLink(scenario, { week: true })}">Bekijk de hele week ›</a></span>
    </article>`).join('');

  document.querySelector('#vbToggle').addEventListener('click', () => {
    const open = document.querySelector('#vbAll').hidden;
    setAllOpen(open);
    if (open) document.querySelector('#vbToggle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.querySelector('#vbFilters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-filter]');
    if (!chip) return;
    filter = chip.dataset.filter;
    renderFilters();
    renderList();
  });
  document.querySelector('#vbList').addEventListener('click', (event) => {
    const card = event.target.closest('[data-route]');
    if (card) showRoute(card.dataset.route);
  });
  document.querySelector('#vbBack').addEventListener('click', () => (history.state?.route ? history.back() : showList()));
  window.addEventListener('popstate', () => {
    const id = location.hash.slice(1);
    if (id && data.routes.some((route) => route.id === id)) showRoute(id, { push: false });
    else showList({ push: false });
  });

  fetch('data/dummy/reisplanner.json').then((response) => {
    if (!response.ok) throw new Error('De voorbeelddata kon niet worden geladen.');
    return response.json();
  }).then((json) => {
    data = json;
    places = new Map(data.locations.map((place) => [place.id, place]));
    for (const hub of data.bike_hubs || []) {
      const at = places.get(hub.location_id);
      if (at) places.set(hub.id, { ...hub, lat: at.lat, lon: at.lon });
    }
    document.querySelector('#vbSource').textContent = `Bron: ${data.meta?.name || 'dummydataset'}${data.meta?.version ? ` (versie ${data.meta.version})` : ''}. ${data.meta?.pr_scope_note || ''} Achtergrondkaart: Kadaster (PDOK).`;
    renderFilters();
    renderList();
    setAllOpen(false);
    const id = location.hash.slice(1);
    if (id && data.routes.some((route) => route.id === id)) showRoute(id, { push: false });
  }).catch((error) => {
    document.querySelector('#vbList').innerHTML = `<p class="vb-text">${escapeHtml(error.message)}</p>`;
  });
})();
