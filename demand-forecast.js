// Drukteforecast (Inzichten → "Wanneer is het druk?"): verwachte voertuigen per uur per meetpunt.
// Opbouw: kopblok voor het gekozen moment (standaard nu), dagkeuze, 24 uurbalken voor die dag en,
// ingeklapt, het weekoverzicht (7 × 24). Data: /api/demand-forecast (server.js leest forecast/forecast_*.json).
(() => {
  const DAYS = ['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag'];
  const DAY_SHORT = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  const ROUTE_GROUP_LABEL = 'Op je route';
  const LEVELS = ['Rustig', 'Vrij rustig', 'Gemiddeld', 'Druk', 'Zeer druk'];

  const select = document.querySelector('#demandSite');
  const heatmap = document.querySelector('#demandHeatmap');
  const bars = document.querySelector('#demandBars');
  const daysBar = document.querySelector('#demandDays');
  const detail = document.querySelector('#demandDetail');
  const source = document.querySelector('#demandSource');
  const intro = document.querySelector('#demandIntro');
  const dateInput = document.querySelector('#travelDate');
  const timeInput = document.querySelector('#travelTime');
  if (!select || !heatmap || !bars) return;

  let forecast = null;
  let routeSiteIds = [];
  let selected = null; // { day, hour } — door de gebruiker gekozen; anders het geplande moment (standaard nu)

  const number = new Intl.NumberFormat('nl-NL');
  const pad = (value) => String(value).padStart(2, '0');
  const level = (index) => Math.max(0, Math.min(4, Math.floor((Number(index) || 0) / 20)));
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const siteName = (site) => site.name.replace('->', '→');

  function nowSlot() {
    const now = new Date();
    return { day: (now.getDay() + 6) % 7, hour: now.getHours() };
  }

  // Het moment van de reisplanner: standaard nu, tenzij de gebruiker een andere datum/tijd koos.
  function plannedSlot() {
    const date = dateInput?.value ? new Date(`${dateInput.value}T00:00:00`) : new Date();
    const hour = Number((timeInput?.value || '').split(':')[0]);
    if (Number.isNaN(date.getTime()) || !Number.isFinite(hour)) return nowSlot();
    return { day: (date.getDay() + 6) % 7, hour };
  }

  const currentSlot = () => selected || plannedSlot();

  function roadGroup(name) {
    const match = /^(A\d+|N\d+)/.exec(name || '');
    return match ? match[1] : 'Overig';
  }

  function renderSiteOptions() {
    const previous = select.value;
    const entries = Object.entries(forecast.sites).sort((a, b) => a[1].name.localeCompare(b[1].name, 'nl'));
    const groups = new Map();
    const onRoute = entries.filter(([id]) => routeSiteIds.includes(id));
    if (onRoute.length) groups.set(ROUTE_GROUP_LABEL, onRoute.sort((a, b) => routeSiteIds.indexOf(a[0]) - routeSiteIds.indexOf(b[0])));
    for (const entry of entries) {
      const group = roadGroup(entry[1].name);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(entry);
    }
    select.innerHTML = [...groups].map(([label, items]) => `<optgroup label="${escapeHtml(label)}">${items
      .map(([id, site]) => `<option value="${escapeHtml(id)}">${escapeHtml(siteName(site))}</option>`).join('')}</optgroup>`).join('');
    if (onRoute.length) select.value = onRoute[0][0];
    else if (previous && forecast.sites[previous]) select.value = previous;
  }

  function renderDays() {
    const slot = currentSlot();
    const today = nowSlot().day;
    daysBar.innerHTML = DAY_SHORT.map((label, day) => `<button type="button" class="demand-day-button" data-day="${day}" aria-pressed="${day === slot.day}">${day === today ? 'Vandaag' : label}</button>`).join('');
  }

  // 24 uurbalken voor de gekozen dag. Hoogte = verwachte voertuigen (t.o.v. het drukste uur van de week).
  function renderBars() {
    const site = forecast?.sites[select.value];
    if (!site) return;
    const slot = currentSlot();
    const now = nowSlot();
    const weekMax = Math.max(1, ...site.hours.filter(Boolean).map((value) => value[0]));
    const columns = [];
    for (let hour = 0; hour < 24; hour += 1) {
      const value = site.hours[slot.day * 24 + hour];
      const height = value ? Math.max(4, Math.round((value[0] / weekMax) * 100)) : 2;
      const isNow = slot.day === now.day && hour === now.hour;
      const classes = ['demand-bar', value ? `d${level(value[3])}` : 'empty'];
      if (hour === slot.hour) classes.push('is-selected');
      if (isNow) classes.push('is-now');
      const label = value
        ? `${DAYS[slot.day]} ${pad(hour)}:00 – ca. ${number.format(value[0])} voertuigen per uur (${LEVELS[level(value[3])].toLowerCase()})`
        : `${DAYS[slot.day]} ${pad(hour)}:00 – geen gegevens`;
      columns.push(`<button type="button" class="${classes.join(' ')}" data-hour="${hour}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${isNow ? '<span class="demand-now-tag">nu</span>' : ''}<i style="height:${height}%"></i><span class="demand-bar-hour">${hour % 3 === 0 ? pad(hour) : ''}</span></button>`);
    }
    bars.innerHTML = columns.join('');
  }

  function renderHeatmap() {
    const site = forecast?.sites[select.value];
    if (!site) return;
    const slot = currentSlot();
    const now = nowSlot();
    const cells = ['<span class="demand-corner"></span>'];
    for (let hour = 0; hour < 24; hour += 1) cells.push(`<span class="demand-hour">${hour % 3 === 0 ? pad(hour) : ''}</span>`);
    DAYS.forEach((day, dayIndex) => {
      cells.push(`<span class="demand-day">${DAY_SHORT[dayIndex]}</span>`);
      for (let hour = 0; hour < 24; hour += 1) {
        const value = site.hours[dayIndex * 24 + hour];
        const classes = ['demand-cell', value ? `d${level(value[3])}` : 'empty'];
        if (slot.day === dayIndex && slot.hour === hour) classes.push('is-focus');
        if (now.day === dayIndex && now.hour === hour) classes.push('is-planned');
        const label = value
          ? `${day} ${pad(hour)}:00 – ca. ${number.format(value[0])} voertuigen per uur (${LEVELS[level(value[3])].toLowerCase()})`
          : `${day} ${pad(hour)}:00 – geen gegevens`;
        cells.push(`<button type="button" class="${classes.join(' ')}" data-day="${dayIndex}" data-hour="${hour}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"></button>`);
      }
    });
    heatmap.innerHTML = cells.join('');
  }

  // Rustigste uur van de dag tussen 06:00 en 22:00.
  function quietestOfDay(site, day) {
    let best = null;
    for (let hour = 6; hour <= 22; hour += 1) {
      const value = site.hours[day * 24 + hour];
      if (value && (!best || value[0] < best.value[0])) best = { hour, value };
    }
    return best;
  }

  function quietestNearby(site, day, hour) {
    let best = null;
    for (let offset = -2; offset <= 2; offset += 1) {
      const candidate = hour + offset;
      if (candidate < 0 || candidate > 23 || offset === 0) continue;
      const value = site.hours[day * 24 + candidate];
      if (value && (!best || value[0] < best.value[0])) best = { hour: candidate, value };
    }
    return best;
  }

  function renderDetail() {
    const site = forecast?.sites[select.value];
    if (!site) { detail.innerHTML = ''; return; }
    const slot = currentSlot();
    const now = nowSlot();
    const isNow = slot.day === now.day && slot.hour === now.hour;
    const value = site.hours[slot.day * 24 + slot.hour];
    const dayLabel = slot.day === now.day ? 'vandaag' : DAYS[slot.day];
    const when = `${isNow ? 'Nu · ' : ''}${dayLabel} ${pad(slot.hour)}:00–${pad((slot.hour + 1) % 24)}:00`;
    if (!value) {
      detail.innerHTML = `<div class="demand-headline"><div><small>${escapeHtml(when)}</small><strong>Geen gegevens</strong></div></div>`;
      return;
    }
    const [expected, low, high, index, samples] = value;
    const nearby = quietestNearby(site, slot.day, slot.hour);
    const quiet = quietestOfDay(site, slot.day);
    const tips = [];
    if (nearby && nearby.value[0] < expected * 0.85) {
      tips.push(`Rond ${pad(nearby.hour)}:00 is het hier gewoonlijk ${Math.round((1 - nearby.value[0] / expected) * 100)}% rustiger.`);
    }
    if (quiet && quiet.hour !== slot.hour && (!nearby || quiet.hour !== nearby.hour)) {
      tips.push(`Rustigste uur van ${dayLabel} (06–22 uur): ${pad(quiet.hour)}:00.`);
    }
    detail.innerHTML = `
      <div class="demand-headline">
        <span class="demand-level d${level(index)}">${LEVELS[level(index)]}</span>
        <div><small>${escapeHtml(when)}</small><strong>ca. ${number.format(expected)} voertuigen per uur</strong><span>meestal tussen ${number.format(low)} en ${number.format(high)}</span></div>
      </div>
      ${tips.length ? `<ul class="demand-tips">${tips.map((tip) => `<li>${escapeHtml(tip)}</li>`).join('')}</ul>` : ''}
      <small class="demand-samples">${escapeHtml(siteName(site))} · gebaseerd op ${number.format(samples)} gemeten uren.</small>`;
  }

  function renderAll() {
    if (!forecast) return;
    renderDays();
    renderDetail();
    renderBars();
    renderHeatmap();
  }

  function renderSource() {
    const meta = forecast.meta || {};
    const until = meta.data_tot ? new Date(meta.data_tot.replace(' ', 'T')) : null;
    const untilText = until && !Number.isNaN(until.getTime()) ? until.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }) : 'recent';
    source.textContent = `Bron: Smart Delta Drechtsteden-forecast (${forecast.file}), metingen t/m ${untilText}, gecorrigeerd voor ${meta.trendcorrectie ? meta.trendcorrectie.replace(/^.*?:\s*/, '') : 'jaargroei'}. Gemiddelde afwijking ongeveer 15%. Incidenten, wegwerkzaamheden en feestdagen worden niet voorspeld.`;
  }

  bars.addEventListener('click', (event) => {
    const bar = event.target.closest('.demand-bar');
    if (!bar) return;
    selected = { day: currentSlot().day, hour: Number(bar.dataset.hour) };
    renderAll();
  });
  daysBar.addEventListener('click', (event) => {
    const button = event.target.closest('.demand-day-button');
    if (!button) return;
    selected = { day: Number(button.dataset.day), hour: currentSlot().hour };
    renderAll();
  });
  heatmap.addEventListener('click', (event) => {
    const cell = event.target.closest('.demand-cell');
    if (!cell) return;
    selected = { day: Number(cell.dataset.day), hour: Number(cell.dataset.hour) };
    renderAll();
  });
  select.addEventListener('change', renderAll);
  [dateInput, timeInput].forEach((input) => input?.addEventListener('change', () => { selected = null; renderAll(); }));
  document.addEventListener('departure-updated', () => { selected = null; renderAll(); });
  // Bij het openen van Inzichten opnieuw op het actuele moment zetten.
  window.addEventListener('hashchange', () => { if (location.hash === '#inzichten') { selected = null; renderAll(); } });

  document.addEventListener('route-forecast', (event) => {
    const ids = [];
    for (const point of event.detail?.curve || []) {
      for (const site of point.siteSpeeds || []) if (!ids.includes(site.id)) ids.push(site.id);
    }
    routeSiteIds = ids;
    selected = null;
    if (!forecast) return;
    renderSiteOptions();
    renderAll();
    if (intro) intro.textContent = ids.length
      ? `Verwachte drukte op ${ids.length === 1 ? 'het meetpunt' : `de ${ids.length} meetpunten`} langs je laatst geplande route. Kies een uur of een andere dag.`
      : 'Er ligt geen meetpunt langs je route. Kies hierboven een meetpunt in de regio.';
  });

  fetch('/api/demand-forecast')
    .then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'De drukteforecast is niet beschikbaar.');
      forecast = data;
      renderSiteOptions();
      renderSource();
      renderAll();
    })
    .catch((error) => {
      select.innerHTML = '<option>Niet beschikbaar</option>';
      select.disabled = true;
      bars.innerHTML = `<div class="closures-empty">${escapeHtml(error.message === 'Failed to fetch' ? 'Start de lokale server (node server.js) om de drukteforecast te zien.' : error.message)}</div>`;
    });
})();
