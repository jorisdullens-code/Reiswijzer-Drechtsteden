// Voorbeeldreizen uit de dummydataset (/api/dummy-routes): ketens met trein, bus, waterbus, P+R en deelfiets.
// Ze laten zien hoe de Reiswijzer werkt als er ook voor OV, P+R en deelfiets data is. Alles staat met het
// label "Voorbeelddata". Echte OV-reizen uit de eigen OV-planner gaan voor: een voorbeeld met alleen trein
// of bus verdwijnt zodra de planner een reis vindt. De waterbus vult de rij "Veerpont".
(() => {
  const ICONS = {
    ...CHAIN_ICONS,
    bike: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8M10 8l2 8h-6"/></svg>',
    bus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="14" rx="2.5"/><path d="M5 11h14M8 17v3M16 17v3"/></svg>',
    water: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13h16l-2.2 4H6.2z"/><path d="M8 13V9h7l2 4"/><path d="M2 21c2-1.2 3.5-1.2 5 0s3.5 1.2 5 0 3.5-1.2 5 0 3.5 1.2 5 0"/></svg>',
    transfer: '',
  };
  const MODE_NAMES = { train: 'Trein', bus: 'Bus', water: 'Waterbus', bike: 'Deelfiets', walk: 'Lopen', car: 'Auto', transfer: 'Overstap' };
  const MAP_MODES = { train: 'rail', bus: 'bus', water: 'ferry', bike: 'bike', walk: 'walk' };
  const BAR_CLASS = { car: 'cb-car', walk: 'cb-walk', transfer: 'cb-transfer', train: 'cb-ov', bus: 'cb-bus', water: 'cb-water', bike: 'cb-bike' };
  const grid = document.querySelector('#optionsGrid');
  const ferryCard = document.querySelector('.option-card[data-mode="ferry"]');
  const ferryOriginal = ferryCard.innerHTML;
  let data = null;
  let request = 0;
  // Voorbeeldmodus: geopend vanaf het tabblad Voorbeeldreizen (index.html?…&voorbeeld=1&traject=…).
  const linkParams = new URLSearchParams(location.search);
  const modus = linkParams.get('voorbeeld') === '1';
  const traject = modus ? linkParams.get('traject') || '' : '';

  // De dummydata kent per traject alleen een reistijd rustig, gemiddeld en in de spits, niet per dag of uur.
  // Aanname: alleen een traject met een busdeel staat in de file. Dat krijgt in de spits (werkdagen 7–9 en
  // 16–18 uur, tot 9:59 en 18:59) de spitstijd en in het weekend de rustige tijd. Trein, waterbus, deelfiets
  // en lopen houden altijd de gemiddelde tijd. De autorit naar of van een P+R komt van ORS, zonder drukte.
  // Zo rekenen de reisplanner en het weekscherm hetzelfde.
  function rideAt(item, date, time) {
    const average = item.average ?? item.minutes;
    if (!item.range) return { ride: average, period: 'gemiddeld' };
    if (!item.roadLegs) return { ride: average, period: 'geen file' };
    const weekday = new Date(`${date}T12:00:00`).getDay();
    const hour = Number(String(time).split(':')[0]);
    if (weekday === 0 || weekday === 6) return { ride: item.range[0], period: 'rustig (weekend)' };
    if ((hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 18)) return { ride: item.range[1], period: 'spits' };
    return { ride: average, period: 'gemiddeld' };
  }
  // Wachten op de eerste trein, bus of waterbus. De voorbeeldvertrektijden (bijv. 07:12 en 07:42) gelden
  // als vast patroon per uur. Bij "aankomen om" rekenen we zonder wachttijd.
  function waitAt(item, time, arrive) {
    if (arrive || !item.departures?.length || !Number.isFinite(item.toFirstRide)) return { wait: 0, rideStart: null };
    const [hour, minute] = String(time).split(':').map(Number);
    const atStop = hour * 60 + minute + item.toFirstRide;
    const slots = [...new Set(item.departures.map((clock) => Number(clock.split(':')[1])))].sort((a, b) => a - b);
    let next = null;
    for (let h = Math.floor(atStop / 60); next === null && h <= Math.floor(atStop / 60) + 1; h += 1) {
      for (const slot of slots) if (h * 60 + slot >= atStop) { next = h * 60 + slot; break; }
    }
    if (next === null) return { wait: 0, rideStart: null };
    return { wait: next - atStop, rideStart: `${String(Math.floor(next / 60) % 24).padStart(2, '0')}:${String(next % 60).padStart(2, '0')}` };
  }
  function minutesAt(item, date, time, arrive = timeMode === 'arrive') {
    const { ride, period } = rideAt(item, date, time);
    const { wait, rideStart } = waitAt(item, time, arrive);
    return { minutes: ride + wait, ride, wait, rideStart, period };
  }
  const SPITS_NOTE = 'De voorbeelddata kent per traject alleen een reistijd rustig, gemiddeld en in de spits. Aanname: alleen een busdeel staat in de file; reizen met een bus krijgen in de spits (werkdagen 7–9 en 16–18 uur) de spitstijd en in het weekend de rustige tijd. Trein, waterbus, deelfiets en lopen houden de gemiddelde tijd.';

  const modeOf = (option) => (option.waterbus ? 'ferry' : `demo-${option.id}`);
  const all = () => (data ? [...data.options, ...(data.waterbus ? [data.waterbus] : [])] : []);
  const hiddenByTransit = (option) => option.overlapsTransit && Boolean(transitBest());
  const option = (mode) => all().find((item) => modeOf(item) === mode && !hiddenByTransit(item)) || null;
  const km = (value) => (value >= 0.95 ? formatKm(value) : `${Math.max(10, Math.round((value * 1000) / 10) * 10)} m`);
  const addMinutes = (clock, minutes) => {
    const [hour, minute] = String(clock).split(':').map(Number);
    if (!Number.isFinite(hour)) return '';
    const total = (((hour * 60 + minute + minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const ridingSteps = (item) => item.steps.filter((step) => step.mode !== 'transfer');

  function chainHtml(item) {
    return `<span class="chain-mini">${ridingSteps(item).map((step) => `<span class="cm-leg cm-${step.mode}">${ICONS[step.mode] || ''}${step.minutes}′</span>`).join('<b>›</b>')}</span>`;
  }

  function subText(item) {
    const parts = [];
    if (item.frequencyPerHour) parts.push(`${item.frequencyPerHour}× per uur`);
    const hub = item.bikes?.[0];
    if (hub && Number.isFinite(hub.bikes_available)) parts.push(`${hub.bikes_available} deelfietsen bij ${hub.hub_name.replace(/^Deelfietsen /, '')}`);
    return parts.join(' · ');
  }

  function cardInner(item, mode) {
    return `<span class="mode-icon voorbeeld ${ridingSteps(item).find((step) => ['train', 'bus', 'water'].includes(step.mode))?.mode || 'bike'}" aria-hidden="true">${ICONS[item.waterbus ? 'water' : (ridingSteps(item).find((step) => ['train', 'bus'].includes(step.mode))?.mode || 'bike')]}</span>`
      + `<span class="option-body"><span class="option-name">${escapeHtml(item.label)} <span class="option-tag demo-tag">Voorbeelddata</span></span>`
      + `<span class="option-sub">${chainHtml(item)}<span class="option-sep"> · </span><span>${escapeHtml(subText(item))}</span></span></span>`
      + `<span class="option-time"><span class="option-details"><strong id="${mode}Duration">${durationHtml(item.minutes)}</strong></span><span class="option-arrival" id="${mode}Arrival"></span></span><span class="option-chevron" aria-hidden="true">›</span>`;
  }

  function clear() {
    request += 1;
    data = null;
    grid.querySelectorAll('.voorbeeld-card').forEach((card) => card.remove());
    ferryCard.innerHTML = ferryOriginal;
    ferryCard.classList.remove('has-voorbeeld');
  }

  async function load(origin, destination) {
    clear();
    const mine = request;
    const params = new URLSearchParams({ olon: origin.coordinates[0], olat: origin.coordinates[1], dlon: destination.coordinates[0], dlat: destination.coordinates[1] });
    if (modus) params.set('voorbeeld', '1');
    const response = await fetch(`/api/dummy-routes?${params}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Voorbeeldtrajecten laden is niet gelukt.');
    if (mine !== request || !result.enabled) return;
    data = result;
    // Reistijd voor het gekozen moment (zie minutesAt).
    for (const item of all()) {
      item.average = item.average ?? item.minutes;
      const moment = minutesAt(item, depDate(), depTime());
      item.minutes = moment.minutes;
      item.ride = moment.ride;
      item.wait = moment.wait;
      item.rideStart = moment.rideStart;
      item.period = moment.period;
    }
    for (const item of data.options) {
      const mode = modeOf(item);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'option-card voorbeeld-card';
      card.dataset.mode = mode;
      card.setAttribute('aria-pressed', 'false');
      card.innerHTML = cardInner(item, mode);
      card.addEventListener('click', () => openDetail(mode));
      grid.append(card);
    }
    if (data.waterbus) {
      ferryCard.innerHTML = cardInner(data.waterbus, 'ferry');
      ferryCard.classList.add('has-voorbeeld');
    }
  }

  // Voor de sortering in renderOptionRows: [mode, minuten] van de zichtbare voorbeelden, met de aankomsttijd ingevuld.
  function timed() {
    const list = [];
    for (const item of all()) {
      const mode = modeOf(item);
      const card = grid.querySelector(`.option-card[data-mode="${mode}"]`);
      if (!card) continue;
      const hide = hiddenByTransit(item);
      if (!item.waterbus) card.hidden = hide;
      if (hide) continue;
      const arrival = document.getElementById(`${mode}Arrival`);
      if (arrival) arrival.textContent = timeLabel(item.minutes);
      list.push([mode, item.minutes]);
    }
    return list;
  }

  function header(mode) {
    const item = option(mode);
    if (!item) return null;
    const clock = tripClock(item.minutes);
    const notes = [];
    if (item.range) notes.push(`${item.period}${item.ride !== item.average ? `, gemiddeld ${item.average} min` : ''}`);
    if (item.wait) notes.push(`incl. ${item.wait} min wachten`);
    const period = notes.length ? ` · ${notes.join(' · ')}` : '';
    return { duration: durationText(item.minutes), when: `${clock.depart} → ${clock.arrive}${period}` };
  }

  function stepsFor(item) {
    let clock = tripClock(item.minutes).depart;
    const steps = [{ kind: 'stop start', time: clock, title: 'Vertrek', text: escapeHtml(originInput.value.trim() || 'Je vertrekpunt') }];
    const stop = (time, title, text, kind = 'stop') => {
      const last = steps[steps.length - 1];
      if (last.kind.startsWith('stop') && last.title === title) { if (text) last.text = text; return; }
      // Direct bij vertrek (zelfde tijd, nog geen stap ertussen): één regel.
      if (last.kind === 'stop start' && steps.length === 1 && last.time === time) { last.text = `${last.text} · ${text.charAt(0).toLowerCase()}${text.slice(1)}`; return; }
      steps.push({ kind, time, title, text });
    };
    item.steps.forEach((step, index) => {
      const to = escapeHtml(step.to?.name || '');
      const from = escapeHtml(step.from?.name || '');
      const isLast = index === item.steps.length - 1;
      if (step.mode === 'walk') {
        steps.push({ kind: 'leg walk', title: `Lopen · ${step.minutes} min`, text: `${step.distanceKm ? `${km(step.distanceKm)} ` : ''}${isLast ? 'naar je bestemming' : `naar ${to}`}${step.note ? ` · ${escapeHtml(step.note)}` : ''}` });
      } else if (step.mode === 'transfer') {
        steps.push({ kind: 'leg walk', title: `Overstappen · ${step.minutes} min`, text: escapeHtml(step.note || 'Overstappen') });
      } else if (step.mode === 'car' && isLast) {
        // Terugreis: bij de P+R stap je weer in je auto en rijd je naar huis.
        const last = steps[steps.length - 1];
        if (last.kind.startsWith('stop') && last.title === from) { last.kind = 'stop park'; last.text = 'Stap in je auto.'; } else steps.push({ kind: 'stop park', time: clock, title: from, text: 'Stap in je auto.' });
        steps.push({ kind: 'leg car', title: `Auto · ${step.minutes} min`, text: `${formatKm(step.distanceKm)} naar je bestemming, zonder drukte gerekend` });
      } else if (step.mode === 'car') {
        steps.push({ kind: 'leg car', title: `Auto · ${step.minutes} min`, text: `${formatKm(step.distanceKm)} naar ${to}, zonder drukte gerekend` });
        clock = addMinutes(clock, step.minutes);
        stop(clock, to, 'Parkeer je auto.', 'stop park');
        return;
      } else if (step.mode === 'bike') {
        const hub = step.bikes;
        stop(clock, hub?.hub_name ? escapeHtml(hub.hub_name) : from, hub && Number.isFinite(hub.bikes_available) ? `Deelfiets pakken · ${hub.bikes_available} van ${hub.capacity} beschikbaar` : 'Deelfiets pakken');
        steps.push({ kind: 'leg bike', title: `Deelfiets · ${step.minutes} min`, text: `${step.distanceKm ? `${km(step.distanceKm)} ` : ''}naar ${to}` });
      } else {
        // Eerste rit: wachten tot hij vertrekt (vertrektijden uit de voorbeelddata).
        if (item.wait && !steps.some((existing) => existing.kind.startsWith('leg transit'))) {
          // Vertrek je bij de halte zelf, dan is de vertrekregel al de aankomst bij de halte.
          if (!(steps.length === 1 && steps[0].text === from)) stop(clock, from, 'Aankomst bij de halte');
          steps.push({ kind: 'leg wait', title: `Wachten · ${item.wait} min`, text: `Volgende vertrek om ${item.rideStart} (voorbeeldvertrektijden)` });
          clock = addMinutes(clock, item.wait);
          steps.push({ kind: 'stop', time: clock, title: from, text: 'Instappen' });
        } else stop(clock, from, 'Instappen');
        const frequency = item.frequencyPerHour ? ` · ${item.frequencyPerHour}× per uur` : '';
        steps.push({ kind: `leg transit ${MAP_MODES[step.mode]}`, title: `${escapeHtml(step.line || MODE_NAMES[step.mode])} · ${durationText(step.minutes)}`, text: `${MODE_NAMES[step.mode]}${frequency}` });
        clock = addMinutes(clock, step.minutes);
        stop(clock, to, 'Uitstappen');
        return;
      }
      clock = addMinutes(clock, step.minutes);
    });
    // Spits of weekend: het verschil met de gemiddelde tijd als eigen regel, zodat de tijden kloppen.
    const shift = (item.ride ?? item.minutes) - (item.average ?? item.minutes);
    if (shift) steps.splice(steps.length - (steps[steps.length - 1].kind.startsWith('stop') ? 1 : 0), 0, { kind: 'leg wait', title: shift > 0 ? `Extra tijd in de spits · +${shift} min` : `Rustiger dan gemiddeld · ${shift} min`, text: 'Uit de bandbreedte van de voorbeelddata (aanname, zie onder)' });
    const end = tripClock(item.minutes).arrive;
    const target = item.destination && !item.steps[item.steps.length - 1]?.mode.startsWith('walk')
      ? `${escapeHtml(destinationInput.value.trim() || 'Je bestemming')}${destinationInput.value.trim() === item.destination.name ? '' : ` · ${escapeHtml(item.destination.name)}`}, ca. ${item.destination.employees.toLocaleString('nl-NL')} werknemers (indicatief)`
      : escapeHtml(destinationInput.value.trim() || 'Je bestemming');
    const last = steps[steps.length - 1];
    if (last.kind.startsWith('stop')) steps.pop();
    steps.push({ kind: 'stop end', time: end, title: 'Aankomst', text: target });
    return steps;
  }

  function bikesHtml(item) {
    return (item.bikes || []).filter((hub) => Number.isFinite(hub.bikes_available)).map((hub) => {
      const share = hub.capacity ? Math.round((hub.bikes_available / hub.capacity) * 100) : 0;
      return `<div class="voorbeeld-box"><strong>${escapeHtml(hub.hub_name)}</strong><span>${hub.bikes_available} van ${hub.capacity} beschikbaar${Number.isFinite(hub.ebikes_available) ? `, waarvan ${hub.ebikes_available} e-bikes` : ''}</span><i class="voorbeeld-meter"><b style="width:${share}%"></b></i><small>Momentopname uit de voorbeelddata. Later live uit een deelfiets-API.</small></div>`;
    }).join('');
  }

  function rangeHtml(item) {
    if (!item.range) return '';
    const [calm, busy] = item.range;
    const bar = (label, value, cls) => `<span class="voorbeeld-range-row"><span>${label}</span><i><b class="${cls}" style="width:${Math.round((value / busy) * 100)}%"></b></i><strong>${value} min</strong></span>`;
    return `<div class="voorbeeld-box"><strong>Reistijd rustig en in de spits</strong>${bar('Rustig', calm, 'calm')}${bar('Gemiddeld', item.average ?? item.minutes, 'mid')}${bar('Spits', busy, 'busy')}<small>Bandbreedte uit de voorbeelddata, inclusief lopen en rijden naar het begin. ${SPITS_NOTE} Nu: ${item.period}.</small></div>`;
  }

  async function showDetail(mode, origin, destination) {
    const item = option(mode);
    if (!item) return false;
    document.querySelector('#voorbeeldPanel').hidden = false;
    document.querySelector('#voorbeeldTitle').textContent = `Je reis: ${item.label.replace(/^(Trein|Bus|Waterbus)/, (word) => word.toLowerCase())}`;
    const firstRide = item.steps.findIndex((step) => ['train', 'bus', 'water'].includes(step.mode));
    const segment = (step) => `<span class="cb-seg ${BAR_CLASS[step.mode] || 'cb-walk'}" style="flex:${Math.max(step.minutes, 3)}">${ICONS[step.mode] || ''}<b>${step.minutes >= 6 ? `${MODE_NAMES[step.mode]} ${step.minutes}` : step.minutes}</b></span>`;
    document.querySelector('#voorbeeldBar').innerHTML = item.steps.map((step, index) => `${index === firstRide && item.wait ? `<span class="cb-seg cb-wait" style="flex:${Math.max(item.wait, 3)}" title="Wachten"><b>${item.wait}</b></span>` : ''}${segment(step)}`).join('');
    document.querySelector('#voorbeeldSteps').innerHTML = stepsFor(item).map(chainStepHtml).join('');
    document.querySelector('#voorbeeldExtra').innerHTML = bikesHtml(item) + rangeHtml(item);
    document.querySelector('#voorbeeldCaveat').textContent = `Voorbeelddata (dummydataset${data?.version ? ` v${data.version}` : ''}): lijnnummers, vertrektijden, aantallen deelfietsen en de meeste coördinaten zijn verzonnen of bij benadering. Lopen naar het eerste punt en van het laatste punt is geschat in een rechte lijn.${item.departures?.length ? ` Voorbeeldvertrektijden: ${item.departures.join(', ')}.` : ''}${item.addedBy ? ` Let op: ${item.addedBy}` : ''}`;
    document.querySelector('#modeDetailText').textContent = item.waterbus
      ? 'Met de waterbus vaar je over de rivier, zonder file. Hieronder zie je hoe de reis eruitziet als de vaartijden in de Reiswijzer staan.'
      : `Een ketenreis: ${ridingSteps(item).map((step) => MODE_NAMES[step.mode].toLowerCase()).join(', daarna ')}. ${item.note ? escapeHtml(item.note) : ''}`.trim();
    setTrafficStatus(`Voorbeeldreis: ${item.label}`, `${item.title} · uit de voorbeelddata, nog geen echte dienstregeling.`, 'normal');
    setModeLink('#modePrimaryLink', transitMapsLink(origin.coordinates, destination.coordinates), 'Echte reis in Google Maps ↗');
    if (item.waterbus) setModeLink('#modeSecondaryLink', 'https://www.waterbus.nl/', 'Dienstregeling Waterbus ↗');
    const drive = item.steps[0]?.mode === 'car' ? item.steps[0] : null;
    const driveHome = !drive && item.steps[item.steps.length - 1]?.mode === 'car' ? item.steps[item.steps.length - 1] : null;
    if (drive) {
      const route = await mapsProvider.route(origin, { label: drive.to.name, coordinates: drive.to.coordinates }, 'driving-car', '#2869a8', 'Autorit naar P+R');
      if (route.cancelled || activeMode !== mode) return true;
    } else if (driveHome) {
      const route = await mapsProvider.route({ label: driveHome.from.name, coordinates: driveHome.from.coordinates }, destination, 'driving-car', '#2869a8', 'Autorit vanaf P+R');
      if (route.cancelled || activeMode !== mode) return true;
    } else {
      mapsProvider.focusLocations(origin, destination);
    }
    const legs = item.steps.filter((step) => MAP_MODES[step.mode] && step.from && step.to).map((step) => ({
      mode: MAP_MODES[step.mode],
      from: step.from.name,
      to: step.to.name,
      label: `${MODE_NAMES[step.mode]} · ${step.minutes} min (voorbeeld)`,
      path: [[step.from.coordinates[1], step.from.coordinates[0]], [step.to.coordinates[1], step.to.coordinates[0]]],
    }));
    mapsProvider.showSketch?.(legs);
    document.querySelector('#routeMapStatus').textContent = 'Voorbeeldreis: rechte lijnen tussen de punten';
    return true;
  }

  // Gele balk bovenaan in voorbeeldmodus: welk traject je ziet, de drie trajecten om te wisselen en terug naar je eigen reis.
  function renderModeBar() {
    const bar = document.querySelector('#voorbeeldModusBar');
    if (!bar || !modus) return;
    const scenarios = window.REISWIJZER_VOORBEELDEN || [];
    const current = scenarios.find((scenario) => scenario.id === traject);
    bar.innerHTML = `<div class="vm-text"><b>Voorbeeldmodus</b><span>${current ? `${escapeHtml(current.titel)}. ` : ''}Auto en fiets zijn echt berekend; de gele opties komen uit de dummydata.</span></div>`
      + `<div class="vm-choices" role="group" aria-label="Kies een voorbeeldtraject">${scenarios.map((scenario, index) => `<a class="vm-choice" href="${window.reiswijzerVoorbeeldLink(scenario)}" aria-current="${scenario.id === traject}"><small>Voorbeeld ${index + 1}</small>${escapeHtml(scenario.titel)}</a>`).join('')}</div>`
      + `<button type="button" class="vm-week" id="vmWeek">Bekijk de hele week</button>`
      + `<div class="vm-links"><a href="voorbeelden.html">Alle voorbeelden</a><a href="index.html?nieuw=1">Plan je eigen reis</a></div>`;
    bar.querySelector('#vmWeek').addEventListener('click', () => window.reiswijzerWeek?.open().catch((error) => showToast(error.message || 'De week kon niet worden berekend.')));
    bar.hidden = false;
    document.body.classList.add('is-voorbeeld');
  }
  renderModeBar();

  window.reiswijzerVoorbeeld = { modus, traject, minutesAt, SPITS_NOTE, clear, load, timed, option, header, showDetail, heading: (mode) => option(mode)?.label || null };
})();
