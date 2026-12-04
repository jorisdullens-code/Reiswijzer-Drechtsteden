// Weekscherm "Je week": wie een andere dag dan vandaag kiest, wil vooruit plannen. In plaats van de
// reisopties voor één moment toont dit scherm zeven dagen naast elkaar, met per dag de reistijd per
// vervoerwijze. Een klik op een vakje opent de gewone reisdetails voor die dag.
//
// Dit bestand gebruikt de functies en variabelen van app.js (zelfde pagina, na app.js geladen).
(() => {
  const BASE_MODES = ['car', 'transit', 'park', 'bike'];
  // In voorbeeldmodus (voorbeeld-reizen.js) komen de opties uit de dummydata erbij, als 'demo-<id>' of 'ferry' (waterbus).
  let demoOptions = [];
  const demoMode = (option) => (option.waterbus ? 'ferry' : `demo-${option.id}`);
  const modes = () => [...BASE_MODES, ...demoOptions.map(demoMode)];
  const demoOf = (mode) => demoOptions.find((option) => demoMode(option) === mode) || null;
  const nameOf = (mode) => demoOf(mode)?.label || MODE_NAMES[mode];
  const iconOf = (mode) => {
    const option = demoOf(mode);
    if (!option) return MODE_ICONS[mode];
    const main = option.steps.find((step) => ['train', 'bus', 'water'].includes(step.mode))?.mode;
    return main === 'water' ? MODE_ICONS.ferry : main ? MODE_ICONS.transit : MODE_ICONS.bike;
  };
  const demoTag = (mode) => (demoOf(mode) ? '<span class="wk-demo">Voorbeelddata</span>' : '');
  // Vanaf het tabblad Voorbeeldreizen met weergave=week: open meteen de week in plaats van de reisopties.
  let forceWeek = new URLSearchParams(location.search).get('weergave') === 'week';
  const MODE_NAMES = { car: 'Auto', transit: 'OV', park: 'Parkeer & reis', bike: 'Fiets' };
  const MODE_ICONS = {
    car: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l1.6-4.2A2 2 0 0 1 8.5 7.5h7a2 2 0 0 1 1.9 1.3L19 13"/><rect x="3" y="13" width="18" height="5" rx="1.5"/><path d="M6 18v2M18 18v2"/></svg>',
    transit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M8 16l-1 4M16 16l1 4"/></svg>',
    park: '<span class="wk-pr">P+R</span>',
    bike: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8M10 8l2 8h-6M14 5h2"/></svg>',
    ferry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13h16l-2.2 4H6.2z"/><path d="M8 13V9h7l2 4"/><path d="M2 21c2-1.2 3.5-1.2 5 0s3.5 1.2 5 0 3.5-1.2 5 0 3.5 1.2 5 0"/></svg>',
  };
  // Welke weekdagen de reiziger wil zien (0 = zondag). Standaard werkdagen; de keuze blijft in de browser bewaard.
  const DAYS_KEY = 'reiswijzer-weekdagen';
  let chosenDays = (() => {
    try { const saved = JSON.parse(localStorage.getItem(DAYS_KEY)); if (Array.isArray(saved) && saved.length) return new Set(saved); } catch { /* geen opslag */ }
    return new Set([1, 2, 3, 4, 5]);
  })();
  const openDays = new Set();
  const view = document.querySelector('#weekView');
  const rows = document.querySelector('#weekRows');
  const timeSelect = document.querySelector('#weekTime');
  const switchBox = document.querySelector('#weekSwitch');
  if (!view || !rows) return;

  // single: de reiziger heeft een dag uit de week gekozen en bekijkt die als gewone reis.
  let single = false;
  let internalChange = false;
  let sequence = 0;
  let state = null; // { origin, destination, direction: 'out'|'back', times: { out, back }, startDate, days: [...] }
  const cache = new Map();

  const todayKey = () => new Date().toLocaleDateString('en-CA');
  const cached = (key, make) => {
    if (!cache.has(key)) cache.set(key, make().catch((error) => { cache.delete(key); throw error; }));
    return cache.get(key);
  };
  const point = (place) => place.coordinates.map((value) => Number(value).toFixed(5)).join(',');

  function setFields(action) {
    internalChange = true;
    try { action(); } finally { internalChange = false; }
  }
  [travelDate, travelTime].forEach((field) => field.addEventListener('change', () => { if (!internalChange) { single = false; document.body.classList.remove('from-week'); } }));

  // Het weekscherm opent vanzelf bij een zelf gekozen dag die niet vandaag is.
  function shouldOpen() {
    if (forceWeek) { forceWeek = false; return true; }
    return !single && departureEdited && Boolean(travelDate.value) && travelDate.value !== todayKey();
  }

  function fillTimes(selected) {
    const options = [];
    for (let minutes = 5 * 60; minutes <= 23 * 60 + 30; minutes += 30) options.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
    if (!options.includes(selected)) options.push(selected);
    options.sort();
    timeSelect.innerHTML = options.map((value) => `<option value="${value}"${value === selected ? ' selected' : ''}>${value}</option>`).join('');
  }

  const directionPlaces = () => (state.direction === 'out' ? [state.origin, state.destination] : [state.destination, state.origin]);
  const activeTime = () => state.times[state.direction];

  async function open({ keep = false } = {}) {
    const run = ++sequence;
    if (!keep || !state) {
      const { origin, destination } = await getJourneyLocations();
      state = { origin, destination, direction: 'out', times: { out: travelTime.value || '08:00', back: state?.times.back || '17:00' }, startDate: travelDate.value, days: [] };
      rememberPlace({ label: originInput.value.trim(), coordinates: origin.coordinates });
      rememberPlace({ label: destinationInput.value.trim(), coordinates: destination.coordinates });
      updateTripLink(origin, destination);
      if (!window.reiswijzerVoorbeeld?.modus) window.reiswijzerUsage?.count('trip', location.search);
    }
    if (run !== sequence) return;
    hasPlannedJourney = true;
    setView('week');
    document.body.classList.remove('from-week');
    updateTripBar();
    await load();
  }

  function dayList() {
    return Array.from({ length: 7 }, (_, offset) => {
      const moment = new Date(`${state.startDate}T12:00:00`);
      moment.setDate(moment.getDate() + offset);
      return {
        date: moment.toLocaleDateString('en-CA'),
        weekday: moment.getDay(),
        short: new Intl.DateTimeFormat('nl-NL', { weekday: 'short' }).format(moment).replace('.', ''),
        long: new Intl.DateTimeFormat('nl-NL', { weekday: 'long' }).format(moment),
        dayMonth: new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short' }).format(moment).replace('.', ''),
        cells: {},
      };
    });
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Ophalen is niet gelukt.');
    return data;
  }

  // Vult de tabel in stappen: eerst auto en fiets (één route voor de hele week), daarna OV en P+R per dag.
  async function load() {
    const run = ++sequence;
    const [from, to] = directionPlaces();
    const time = activeTime();
    const arrive = timeMode === 'arrive';
    const back = state.direction === 'back';
    state.days = dayList();
    fillTimes(time);
    switchBox.classList.toggle('is-back', back);
    document.querySelector('#weekOut').setAttribute('aria-pressed', String(!back));
    document.querySelector('#weekBack').setAttribute('aria-pressed', String(back));
    document.querySelector('#weekTimeLabel').textContent = arrive ? 'Aankomst' : 'Vertrek';
    document.querySelector('#weekViewLead').textContent = `${shortPlace(from.label)} → ${shortPlace(to.label)}, ${arrive ? 'aankomst om' : 'vertrek om'} ${time}. Per dag de snelste manier; klik voor de details.`;
    document.querySelector('#weekAdvice').hidden = true;
    openDays.clear();
    render();
    const live = () => run === sequence;
    const pairKey = `${point(from)}>${point(to)}`;

    // Auto: rijtijd van de route plus de verwachte drukte per weekdag.
    const car = (async () => {
      const route = await cached(`car|${pairKey}`, () => fetchJson('/api/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: from.coordinates, destination: to.coordinates, profile: 'driving-car' }) }));
      const base = Math.round(route.feature.summary.duration / 60);
      // Aankomen om: de drukte telt op het moment dat je vertrekt.
      const carTime = arrive ? shiftedMoment(state.startDate, time, -base).time : time;
      let forecast = null;
      try { forecast = await cached(`forecast|${pairKey}|${carTime}`, () => mapsProvider.forecast(route.feature, state.startDate, carTime)); } catch { forecast = null; }
      if (!live()) return;
      const km = route.feature.summary.distance / 1000;
      state.days.forEach((day) => {
        const extraRaw = forecast?.available ? forecast.week?.[day.weekday]?.extraMinutes : null;
        const extra = Number.isFinite(extraRaw) ? Math.max(0, Math.round(extraRaw)) : null;
        day.cells.car = { minutes: base + (extra || 0), extra, note: extra === null ? `${formatKm(km)} · zonder drukteschatting` : extra < 1 ? 'geen drukte' : `incl. ${extra} min drukte` };
      });
      render();
    })().catch(() => { if (live()) { state.days.forEach((day) => { day.cells.car = { minutes: null, note: 'niet beschikbaar' }; }); render(); } });

    const bike = (async () => {
      const route = await cached(`bike|${pairKey}`, () => mapsProvider.routeSummary(from, to, 'cycling-regular'));
      if (!live()) return;
      state.days.forEach((day) => { day.cells.bike = { minutes: route.durationMinutes, note: formatKm(route.distanceKm) }; });
      render();
    })().catch(() => { if (live()) { state.days.forEach((day) => { day.cells.bike = { minutes: null, note: 'niet beschikbaar' }; }); render(); } });

    const transitFor = async (day) => {
      const query = new URLSearchParams({ olon: from.coordinates[0], olat: from.coordinates[1], dlon: to.coordinates[0], dlat: to.coordinates[1], date: day.date, time });
      if (arrive) query.set('modus', 'aankomst');
      let plan;
      try { plan = await cached(`ov|${query}`, () => fetchJson(`/api/transit?${query}`)); } catch { plan = { status: 'offline' }; }
      if (!live()) return;
      const best = plan.status === 'ok' ? plan.itineraries[0] : null;
      day.cells.transit = best
        ? { minutes: best.minutes, note: `${best.depart} → ${best.arrive} · ${best.transfers === 0 ? 'rechtstreeks' : `${best.transfers}× overstappen`}` }
        : { minutes: null, note: plan.status === 'walk_only' ? 'lopen is sneller' : plan.status === 'no_journey' ? 'geen reis gevonden' : 'niet beschikbaar' };
      render();
    };

    const parkFor = async (day) => {
      if (back) { day.cells.park = { minutes: null, note: 'alleen voor de heenreis' }; return; }
      const query = new URLSearchParams({ olon: from.coordinates[0], olat: from.coordinates[1], dlon: to.coordinates[0], dlat: to.coordinates[1], date: day.date, time });
      if (arrive) query.set('modus', 'aankomst');
      let data;
      try { data = await cached(`pr|${query}`, () => fetchJson(`/api/pr-train/candidates?${query}`)); } catch { data = null; }
      if (!live()) return;
      const best = data?.candidates?.[0];
      const train = best?.train?.status === 'ok' ? best.train : null;
      day.cells.park = train
        ? { minutes: train.totalMinutes, note: `${train.times.depart} → ${train.times.arrive} · via ${best.stationName}` }
        : { minutes: null, note: !data ? 'niet beschikbaar' : !data.enabled ? 'staat uit' : !best ? 'geen P+R op je route' : 'geen OV-aansluiting' };
      render();
    };

    // Voorbeelddata (alleen in voorbeeldmodus): per dag de tijd uit de bandbreedte rustig–spits (minutesAt).
    const example = window.reiswijzerVoorbeeld;
    document.querySelector('#weekVoorbeeldNote').hidden = !example?.modus;
    demoOptions = [];
    const demo = (async () => {
      if (!example?.modus) return;
      const query = new URLSearchParams({ olon: from.coordinates[0], olat: from.coordinates[1], dlon: to.coordinates[0], dlat: to.coordinates[1], voorbeeld: '1' });
      let data;
      try { data = await cached(`demo|${query}`, () => fetchJson(`/api/dummy-routes?${query}`)); } catch { data = null; }
      if (!live() || !data?.enabled) return;
      demoOptions = [...data.options, ...(data.waterbus ? [data.waterbus] : [])].map((option) => ({ ...option, average: option.average ?? option.minutes }));
      // In voorbeeldmodus alle dagen open, zodat de voorbeeldopties meteen zichtbaar zijn.
      if (demoOptions.length) state.days.forEach((day) => openDays.add(day.date));
      state.days.forEach((day) => {
        for (const option of demoOptions) {
          const moment = example.minutesAt(option, day.date, time);
          day.cells[demoMode(option)] = { minutes: moment.minutes, note: `${moment.period}${moment.wait ? ` · ${moment.wait} min wachten` : ''}${option.frequencyPerHour ? ` · ${option.frequencyPerHour}× per uur` : ''}`, demo: true, overlapsTransit: option.overlapsTransit };
        }
      });
      render();
    })();

    // P+R: de eerste dag eerst, zodat de autoritten naar de P+R maar één keer worden opgevraagd.
    const park = (async () => {
      await parkFor(state.days[0]);
      await Promise.all(state.days.slice(1).map(parkFor));
      if (live()) render();
    })();
    await Promise.all([car, bike, park, demo, ...state.days.map(transitFor)]);
    if (live()) { render(); advise(); }
  }

  const visibleDays = () => (state?.days || []).filter((day) => chosenDays.has(day.weekday));
  const level = (extra) => (extra === null || extra === undefined ? null : extra < 3 ? 'calm' : extra < 10 ? 'busier' : 'busy');
  const levelText = { calm: 'rustig', busier: 'iets drukker', busy: 'druk' };

  // Per dag de snelste optie met een volledige reistijd, zodra alle opties van die dag binnen zijn.
  // Een voorbeeld met alleen trein of bus telt niet als de echte OV-planner die dag een reis vond.
  const usable = (day, mode) => {
    const cell = day.cells[mode];
    return Number.isFinite(cell?.minutes) && !(cell.overlapsTransit && Number.isFinite(day.cells.transit?.minutes));
  };
  function bestOf(day) {
    if (!BASE_MODES.every((mode) => day.cells[mode])) return undefined;
    return modes().filter((mode) => usable(day, mode)).map((mode) => ({ mode, ...day.cells[mode] })).sort((a, b) => a.minutes - b.minutes)[0] || null;
  }

  function renderDayChips() {
    document.querySelector('#weekDayChips').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((weekday) => {
      const name = new Intl.DateTimeFormat('nl-NL', { weekday: 'short' }).format(new Date(2026, 10, 15 + weekday)).replace('.', '');
      const on = chosenDays.has(weekday);
      return `<button type="button" class="wk-chip" data-weekday="${weekday}" aria-pressed="${on}">${name}</button>`;
    }).join('');
  }

  function render() {
    if (!state) return;
    renderDayChips();
    const days = visibleDays();
    if (!days.length) { rows.innerHTML = '<li class="wk-empty">Kies hierboven minstens één dag.</li>'; return; }
    rows.innerHTML = days.map((day) => {
      const best = bestOf(day);
      const open = openDays.has(day.date);
      const when = `<span class="wk-date"><b>${day.short}</b> ${day.dayMonth}</span>`;
      if (best === undefined) return `<li class="wk-day is-loading">${when}<span class="wk-wait">Wordt berekend…</span></li>`;
      if (best === null) return `<li class="wk-day">${when}<span class="wk-wait">Geen reistijd beschikbaar</span></li>`;
      const car = day.cells.car;
      const carLevel = level(car?.extra);
      // Wat zegt de regel bij het advies: bij de auto de drukte, bij een ander de winst op de auto.
      let note;
      if (best.mode === 'car') note = carLevel ? `<span class="wk-level ${carLevel}">${levelText[carLevel]}</span>` : '';
      else if (Number.isFinite(car?.minutes) && car.minutes > best.minutes) note = `<span class="wk-level gain">${durationText(car.minutes - best.minutes)} sneller dan de auto</span>`;
      else note = '';
      const others = modes().filter((mode) => mode !== best.mode && day.cells[mode]).map((mode) => {
        const cell = day.cells[mode];
        const demoClass = cell.demo ? ' is-demo' : '';
        if (!usable(day, mode)) return `<li class="wk-option is-empty${demoClass}"><span class="wk-icon">${iconOf(mode)}</span><span class="wk-name">${escapeHtml(nameOf(mode))}${demoTag(mode)}</span><span class="wk-sub">${escapeHtml(cell.overlapsTransit && Number.isFinite(cell.minutes) ? 'echte OV-reis gaat voor' : cell.note || '')}</span></li>`;
        const diff = cell.minutes - best.minutes;
        return `<li><button type="button" class="wk-option${demoClass}" data-week-date="${day.date}" data-week-mode="${mode}"><span class="wk-icon">${iconOf(mode)}</span><span class="wk-name">${escapeHtml(nameOf(mode))}${demoTag(mode)}</span><span class="wk-sub">${escapeHtml(cell.note)}</span><strong>${durationText(cell.minutes)}</strong><span class="wk-diff">${diff > 0 ? `+${durationText(diff)}` : 'even snel'}</span></button></li>`;
      }).join('');
      return `<li class="wk-day${open ? ' is-open' : ''}">
        <div class="wk-main">
          <button type="button" class="wk-pick${best.demo ? ' is-demo' : ''}" data-week-date="${day.date}" data-week-mode="${best.mode}" aria-label="${day.long} ${day.dayMonth}: ${escapeHtml(nameOf(best.mode))}${best.demo ? ' (voorbeelddata)' : ''}, ${durationText(best.minutes)}. Bekijk de details.">
            ${when}<span class="wk-icon">${iconOf(best.mode)}</span><span class="wk-name">${escapeHtml(nameOf(best.mode))}${demoTag(best.mode)}</span><strong>${durationText(best.minutes)}</strong>${note}
          </button>
          <button type="button" class="wk-more" data-week-toggle="${day.date}" aria-expanded="${open}">${open ? 'Minder' : 'Andere opties'}<span aria-hidden="true">›</span></button>
        </div>
        ${open ? `<ul class="wk-others">${others}</ul>` : ''}
      </li>`;
    }).join('');
  }

  // Eén zin boven de dagen, zodra alles is berekend.
  function advise() {
    const target = document.querySelector('#weekAdvice');
    const days = visibleDays().map((day) => ({ day, best: bestOf(day) })).filter((entry) => entry.best);
    if (!days.length) { target.textContent = ''; target.hidden = true; return; }
    target.hidden = false;
    const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} en ${items[items.length - 1]}` : items[0]);
    const notCar = days.filter((entry) => entry.best.mode !== 'car');
    const withCar = days.filter((entry) => Number.isFinite(entry.day.cells.car?.minutes));
    const quiet = withCar.length ? withCar.reduce((a, b) => (b.day.cells.car.minutes < a.day.cells.car.minutes ? b : a)) : null;
    const busy = withCar.length ? withCar.reduce((a, b) => (b.day.cells.car.minutes > a.day.cells.car.minutes ? b : a)) : null;
    const spread = quiet && busy ? busy.day.cells.car.minutes - quiet.day.cells.car.minutes : 0;
    const carLine = !quiet ? '' : spread < 3 ? 'Met de auto maakt de dag weinig uit.' : `Met de auto is ${quiet.day.long} het rustigst en ${busy.day.long} het drukst (${spread} min verschil).`;
    if (!notCar.length) { target.textContent = `De auto is op al deze dagen het snelst. ${carLine}`; return; }
    const byMode = new Map();
    notCar.forEach(({ day, best }) => byMode.set(best.mode, [...(byMode.get(best.mode) || []), day.long]));
    const parts = [...byMode].map(([mode, names]) => `op ${list(names)} is ${mode === 'transit' ? 'het OV' : demoOf(mode) ? `${nameOf(mode).toLowerCase().replace('p+r', 'P+R')} (voorbeeld)` : nameOf(mode).toLowerCase()} het snelst`);
    const text = list(parts);
    target.textContent = `${text.charAt(0).toUpperCase()}${text.slice(1)}. ${carLine}`;
  }

  // Dagkeuze en uitklappen.
  document.querySelector('#weekDayChips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-weekday]');
    if (!chip) return;
    const weekday = Number(chip.dataset.weekday);
    if (chosenDays.has(weekday) && chosenDays.size === 1) return; // minstens één dag
    if (chosenDays.has(weekday)) chosenDays.delete(weekday); else chosenDays.add(weekday);
    try { localStorage.setItem(DAYS_KEY, JSON.stringify([...chosenDays])); } catch { /* geen opslag */ }
    render();
    advise();
  });
  rows.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-week-toggle]');
    if (!toggle) return;
    const date = toggle.dataset.weekToggle;
    if (openDays.has(date)) openDays.delete(date); else openDays.add(date);
    render();
  });

  // Schuifschakelaar heenreis / terugreis.
  switchBox.addEventListener('click', (event) => {
    const button = event.target.closest('[data-direction]');
    if (!button || !state || button.dataset.direction === state.direction) return;
    state.direction = button.dataset.direction;
    load();
  });

  timeSelect.addEventListener('change', () => {
    if (!state) return;
    state.times[state.direction] = timeSelect.value;
    if (state.direction === 'out') {
      setFields(() => { travelTime.value = timeSelect.value; travelTime.dispatchEvent(new Event('change', { bubbles: true })); });
      updateTripBar();
      updateTripLink(state.origin, state.destination);
    }
    load();
  });

  // Een vakje kiezen: dezelfde reis op die dag als gewone reis plannen en de gekozen optie openen.
  rows.addEventListener('click', (event) => {
    const button = event.target.closest('[data-week-date]');
    if (!button || !state) return;
    const [from, to] = directionPlaces();
    const mode = button.dataset.weekMode;
    single = true;
    setFields(() => {
      originInput.value = from.label; originInput.dataset.coordinates = JSON.stringify(from.coordinates);
      destinationInput.value = to.label; destinationInput.dataset.coordinates = JSON.stringify(to.coordinates);
      travelDate.value = button.dataset.weekDate;
      travelTime.value = activeTime();
      departureEdited = true;
      travelDate.dispatchEvent(new Event('change', { bubbles: true }));
      travelTime.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.body.classList.add('from-week');
    const plan = document.querySelector('#planButton');
    plan.click();
    // Zodra de opties zijn berekend, de gekozen optie openen.
    let tries = 0;
    const wait = setInterval(() => {
      tries += 1;
      const ready = document.body.dataset.view === 'results' && !plan.disabled;
      if (ready || tries > 80 || document.body.dataset.view === 'week') clearInterval(wait);
      if (ready) document.querySelector(`#optionsGrid [data-mode="${mode}"]`)?.click();
    }, 300);
  });

  // Terug van een losse dag naar het weekoverzicht, met dezelfde richting en tijden.
  document.querySelector('#tripWeek').addEventListener('click', () => {
    if (!state) return;
    single = false;
    setFields(() => {
      originInput.value = state.origin.label; originInput.dataset.coordinates = JSON.stringify(state.origin.coordinates);
      destinationInput.value = state.destination.label; destinationInput.dataset.coordinates = JSON.stringify(state.destination.coordinates);
      travelDate.value = state.startDate;
      travelTime.value = state.times.out;
      travelDate.dispatchEvent(new Event('change', { bubbles: true }));
      travelTime.dispatchEvent(new Event('change', { bubbles: true }));
    });
    updateAddressClearButtons();
    updateTripLink(state.origin, state.destination);
    open({ keep: true });
  });

  // Terug naar het startscherm: alles begint opnieuw.
  new MutationObserver(() => {
    if (document.body.dataset.view === 'start') { single = false; state = null; document.body.classList.remove('from-week'); }
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  window.reiswijzerWeek = { shouldOpen, open };
})();
