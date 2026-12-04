// Eigen datum- en tijdkiezer in de stijl van de site, bovenop de bestaande velden #travelDate en #travelTime.
// De verborgen invoervelden blijven de bron: bij een keuze krijgen ze een nieuwe waarde en een 'change'-event,
// zodat app.js en demand-forecast.js gewoon blijven werken.
(() => {
  const dateInput = document.querySelector('#travelDate');
  const timeInput = document.querySelector('#travelTime');
  if (!dateInput || !timeInput) return;

  const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  const WEEKDAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  const pad = (value) => String(value).padStart(2, '0');
  const iso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const parseDate = (value) => {
    const [year, month, day] = String(value || '').split('-').map(Number);
    const date = new Date(year, (month || 1) - 1, day || 1);
    return Number.isNaN(date.getTime()) ? new Date() : date;
  };
  const startOfToday = () => { const today = new Date(); today.setHours(0, 0, 0, 0); return today; };
  const isArriveMode = () => document.body.dataset.timeMode === 'arrive';
  const isFollowingClock = () => { try { return !departureEdited && !isArriveMode(); } catch { return false; } };

  function setValue(input, value) {
    if (input.value === value) { refreshLabels(); return; }
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    refreshLabels();
  }

  // ---------- Knoppen die de gekozen waarde tonen ----------
  function makeTrigger(input, kind) {
    const control = input.closest('.field-control');
    control.classList.add('picker-control');
    input.classList.add('picker-native');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'picker-trigger';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = '<span class="picker-value"></span><span class="picker-sub"></span><span class="picker-caret" aria-hidden="true">▾</span>';
    control.append(button);
    const popover = document.createElement('div');
    popover.className = `picker-popover picker-${kind}`;
    popover.setAttribute('role', 'dialog');
    popover.hidden = true;
    control.append(popover);
    // Klik op het label of het icoon opent ook de kiezer.
    control.addEventListener('click', (event) => {
      if (event.target === button || button.contains(event.target) || popover.contains(event.target)) return;
      event.preventDefault();
      button.click();
    });
    return { control, button, popover };
  }

  const date = makeTrigger(dateInput, 'date');
  const time = makeTrigger(timeInput, 'time');
  let openPicker = null;
  let viewMonth = null; // eerste dag van de getoonde maand

  function refreshLabels() {
    const chosen = parseDate(dateInput.value);
    const today = startOfToday();
    const diff = Math.round((chosen - today) / 86_400_000);
    const relative = diff === 0 ? 'Vandaag' : diff === 1 ? 'Morgen' : diff === -1 ? 'Gisteren' : '';
    const full = new Intl.DateTimeFormat('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' }).format(chosen);
    date.button.querySelector('.picker-value').textContent = relative ? `${relative}` : full;
    date.button.querySelector('.picker-sub').textContent = relative ? full : String(chosen.getFullYear());
    date.button.setAttribute('aria-label', `${isArriveMode() ? 'Aankomstdatum' : 'Vertrekdatum'}: ${full}. Kies een datum`);
    time.button.querySelector('.picker-value').textContent = timeInput.value || '--:--';
    time.button.querySelector('.picker-sub').textContent = isFollowingClock() ? 'nu' : '';
    time.button.setAttribute('aria-label', `${isArriveMode() ? 'Aankomsttijd' : 'Vertrektijd'}: ${timeInput.value}. Kies een tijd`);
  }

  function close() {
    if (!openPicker) return;
    openPicker.popover.hidden = true;
    openPicker.button.setAttribute('aria-expanded', 'false');
    openPicker.control.classList.remove('is-open');
    openPicker = null;
  }

  function open(picker, render) {
    if (openPicker === picker) { close(); return; }
    close();
    openPicker = picker;
    render();
    picker.popover.hidden = false;
    // Te weinig ruimte onder het veld? Dan klapt de kiezer naar boven open.
    picker.popover.classList.remove('opens-up');
    const rect = picker.popover.getBoundingClientRect();
    const above = picker.control.getBoundingClientRect().top;
    if (rect.bottom > window.innerHeight - 8 && above > rect.height + 16) picker.popover.classList.add('opens-up');
    picker.button.setAttribute('aria-expanded', 'true');
    picker.control.classList.add('is-open');
    picker.popover.querySelector('.is-selected, button')?.focus();
  }

  // ---------- Datumkiezer ----------
  function renderDate() {
    const chosen = parseDate(dateInput.value);
    const today = startOfToday();
    if (!viewMonth) viewMonth = new Date(chosen.getFullYear(), chosen.getMonth(), 1);
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const canGoBack = new Date(year, month, 1) > new Date(today.getFullYear(), today.getMonth(), 1);
    const cells = [];
    for (let blank = 0; blank < firstWeekday; blank += 1) cells.push('<span class="picker-day is-blank"></span>');
    for (let day = 1; day <= daysInMonth; day += 1) {
      const current = new Date(year, month, day);
      const classes = ['picker-day'];
      if (iso(current) === iso(today)) classes.push('is-today');
      if (iso(current) === iso(chosen)) classes.push('is-selected');
      const past = current < today;
      const label = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }).format(current);
      cells.push(`<button type="button" class="${classes.join(' ')}" data-date="${iso(current)}" ${past ? 'disabled' : ''} aria-label="${label}">${day}</button>`);
    }
    const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
    date.popover.innerHTML = `
      <div class="picker-quick"><button type="button" data-date="${iso(today)}">Vandaag</button><button type="button" data-date="${iso(tomorrow)}">Morgen</button></div>
      <div class="picker-month"><button type="button" class="picker-nav" data-step="-1" aria-label="Vorige maand" ${canGoBack ? '' : 'disabled'}>‹</button><strong>${MONTHS[month]} ${year}</strong><button type="button" class="picker-nav" data-step="1" aria-label="Volgende maand">›</button></div>
      <div class="picker-weekdays">${WEEKDAYS.map((day) => `<span>${day}</span>`).join('')}</div>
      <div class="picker-days">${cells.join('')}</div>`;
  }

  date.button.addEventListener('click', () => { viewMonth = null; open(date, renderDate); });
  date.popover.addEventListener('click', (event) => {
    const nav = event.target.closest('.picker-nav');
    if (nav) {
      viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + Number(nav.dataset.step), 1);
      renderDate();
      date.popover.querySelector(`.picker-nav[data-step="${nav.dataset.step}"]:not([disabled])`)?.focus();
      return;
    }
    const pick = event.target.closest('[data-date]');
    if (!pick || pick.disabled) return;
    setValue(dateInput, pick.dataset.date);
    close();
    date.button.focus();
  });
  date.popover.addEventListener('keydown', (event) => {
    const day = event.target.closest('.picker-day');
    if (!day) return;
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (!(event.key in steps)) return;
    event.preventDefault();
    const target = parseDate(day.dataset.date);
    target.setDate(target.getDate() + steps[event.key]);
    if (target < startOfToday()) return;
    if (target.getMonth() !== viewMonth.getMonth()) { viewMonth = new Date(target.getFullYear(), target.getMonth(), 1); renderDate(); }
    date.popover.querySelector(`.picker-day[data-date="${iso(target)}"]`)?.focus();
  });

  // ---------- Tijdkiezer ----------
  function renderTime() {
    const [hour, minute] = (timeInput.value || '08:30').split(':').map(Number);
    const hours = Array.from({ length: 24 }, (_, value) => `<button type="button" class="picker-hour ${value === hour ? 'is-selected' : ''}" data-hour="${value}">${pad(value)}</button>`).join('');
    const minutes = Array.from({ length: 12 }, (_, index) => index * 5).map((value) => `<button type="button" class="picker-minute ${value === minute ? 'is-selected' : ''}" data-minute="${value}">:${pad(value)}</button>`).join('');
    const showNow = !isArriveMode();
    time.popover.innerHTML = `
      <div class="picker-time-head"><strong>${pad(hour)}:${pad(minute)}</strong>${showNow ? '<button type="button" class="picker-now">Nu</button>' : ''}</div>
      <div class="picker-section-label">Uur</div>
      <div class="picker-hours">${hours}</div>
      <div class="picker-section-label">Minuten</div>
      <div class="picker-minutes">${minutes}</div>`;
  }

  time.button.addEventListener('click', () => open(time, renderTime));
  time.popover.addEventListener('click', (event) => {
    const [hour, minute] = (timeInput.value || '08:30').split(':').map(Number);
    if (event.target.closest('.picker-now')) {
      // Terug naar 'nu': de tijd loopt dan weer mee met de klok (zie setDepartureToNow in app.js).
      try { departureEdited = false; } catch { /* app.js niet geladen */ }
      if (typeof setDepartureToNow === 'function') setDepartureToNow();
      if (document.body.dataset.view !== 'start') document.body.classList.add('is-editing');
      refreshLabels();
      close();
      time.button.focus();
      return;
    }
    const hourButton = event.target.closest('[data-hour]');
    if (hourButton) {
      setValue(timeInput, `${pad(hourButton.dataset.hour)}:${pad(minute)}`);
      renderTime();
      time.popover.querySelector('.picker-minute.is-selected, .picker-minute')?.focus();
      return;
    }
    const minuteButton = event.target.closest('[data-minute]');
    if (minuteButton) {
      setValue(timeInput, `${pad(hour)}:${pad(minuteButton.dataset.minute)}`);
      close();
      time.button.focus();
    }
  });

  // ---------- Algemeen ----------
  document.addEventListener('click', (event) => {
    if (openPicker && !openPicker.control.contains(event.target)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openPicker) { const { button } = openPicker; close(); button.focus(); }
  });
  [dateInput, timeInput].forEach((input) => input.addEventListener('change', refreshLabels));
  document.addEventListener('departure-updated', refreshLabels);
  document.querySelectorAll('.time-mode button').forEach((button) => button.addEventListener('click', () => setTimeout(refreshLabels)));
  // Waarden die app.js zonder event zet (link, 'plan na de afsluiting'): af en toe bijwerken.
  setInterval(() => { if (!openPicker) refreshLabels(); }, 1000);
  refreshLabels();
})();
