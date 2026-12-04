// Rondleiding voor nieuwe bezoekers. Twee korte delen: één op het startscherm (bij het eerste bezoek)
// en één bij de eerste reisresultaten. Wat al gezien is, staat alleen in de browser (localStorage).
// Opnieuw bekijken kan met de knop "Rondleiding" rechtsboven.
(() => {
  const SEEN_KEY = 'reiswijzer-rondleiding';
  const ICONS = {
    car: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l1.6-4.2A2 2 0 0 1 8.5 7.5h7a2 2 0 0 1 1.9 1.3L19 13"/><rect x="3" y="13" width="18" height="5" rx="1.5"/><path d="M6 18v2M18 18v2"/></svg>',
    bike: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8M10 8l2 8h-6M14 5h2"/></svg>',
    train: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M8 16l-1 4M16 16l1 4"/></svg>',
    ferry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h16l-2.2 4H6.2z"/><path d="M7 14v-4h8l2 4M10 10V7h3"/><path d="M2 21c2-1.2 3.5-1.2 5 0s3.5 1.2 5 0 3.5-1.2 5 0 3.5 1.2 5 0"/></svg>',
  };
  const modeList = `
    <ul class="tour-modes">
      <li><span>${ICONS.car}</span><div><strong>Auto</strong><small>met de verwachte drukte en afsluitingen op je route</small></div></li>
      <li><span>${ICONS.bike}</span><div><strong>Fiets</strong><small>met reistijd en route</small></div></li>
      <li><span class="tour-pr">P+R</span><div><strong>Parkeer &amp; reis</strong><small>ketenreis: auto, lopen en trein</small></div></li>
      <li><span>${ICONS.train}</span><div><strong>OV</strong><small>met deelfietsen bij je bestemming</small></div></li>
      <li><span>${ICONS.ferry}</span><div><strong>Veerpont</strong><small>komt binnenkort</small></div></li>
    </ul>`;

  const TOURS = {
    start: [
      { title: 'Welkom bij de Reiswijzer', hero: true, html: '<p>Plan je reis door de Drechtsteden en zie vooraf hoe druk het wordt. Zo kies je de slimste manier en het beste moment om te gaan.</p><p class="tour-sub">Zal ik je in een halve minuut laten zien hoe het werkt?</p>', next: 'Start de rondleiding' },
      { target: '.route-fields', title: 'Begin met je reis', html: '<p>Vul in waar je vertrekt en waar je heen wilt. Een adres, plaats of postcode is genoeg. Met <strong>Mijn locatie</strong> vul je in één klik in waar je nu bent.</p><p>Daarna kies je wanneer je wilt <strong>vertrekken</strong> of <strong>aankomen</strong>. Standaard is dat nu.</p>' },
      { title: 'Dit krijg je te zien', html: `<p>Je ziet alle manieren om te reizen naast elkaar, van snel naar langzaam:</p>${modeList}` },
      { target: '.top-nav a[href="#inzichten"]', title: 'Wanneer is het druk?', html: '<p>Bij <strong>Inzichten</strong> zie je per uur hoe druk het is op de weg en welke afsluitingen er de komende 14 dagen aankomen.</p>' },
      { target: '.site-header .brand', title: 'Altijd terug naar het begin', html: '<p>Klik op het logo om opnieuw te beginnen met een lege zoekbalk.</p><p class="tour-sub">Klaar! Plan nu je eerste reis.</p>', next: 'Aan de slag', done: () => document.querySelector('#origin')?.focus() },
    ],
    results: [
      { target: '#tripBar', title: 'Je reis in het kort', html: '<p>Met <strong>Wijzig</strong> pas je de adressen of de tijd aan. Met <strong>Terugreis</strong> draai je de reis om.</p>' },
      { target: '#optionsGrid', title: 'Kies hoe je reist', html: '<p>De snelste optie staat bovenaan. Klik op een optie voor alle details, zoals de drukte per uur of de stappen van een ketenreis.</p>' },
      { target: '#kaart', title: 'Zie waar het druk is', html: '<p>De route kleurt mee met de verwachte drukte:</p><p class="tour-legend"><i style="background:#2e9e6b"></i> rustig <i style="background:#f08c2e"></i> drukker <i style="background:#d93a2f"></i> druk</p><p>Een rood uitroepteken is een afsluiting.</p>', next: 'Begrepen' },
    ],
  };

  const readSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch { return {}; } };
  const markSeen = (...names) => {
    const seen = readSeen();
    names.forEach((name) => { seen[name] = true; });
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* opslag uitgeschakeld */ }
  };

  let active = null; // { name, steps, index, root, spot, card }

  function isVisible(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  }

  function place() {
    if (!active) return;
    const { spot, card } = active;
    const step = active.steps[active.index];
    const target = step.target ? document.querySelector(step.target) : null;
    const margin = 8;
    card.classList.remove('is-centered');
    if (!isVisible(target)) {
      spot.classList.add('is-hidden');
      card.classList.add('is-centered');
      card.style.left = '';
      card.style.top = '';
      return;
    }
    const rect = target.getBoundingClientRect();
    spot.classList.remove('is-hidden');
    Object.assign(spot.style, {
      left: `${rect.left - margin}px`, top: `${rect.top - margin}px`,
      width: `${rect.width + margin * 2}px`, height: `${rect.height + margin * 2}px`,
    });
    const cardRect = card.getBoundingClientRect();
    const gap = 18;
    let top = rect.bottom + gap;
    if (top + cardRect.height > window.innerHeight - 12) top = rect.top - gap - cardRect.height;
    let left = rect.left + rect.width / 2 - cardRect.width / 2;
    if (top < 12) {
      // Geen ruimte boven of onder: naast het onderdeel, of er half overheen onderaan.
      top = Math.max(12, Math.min(window.innerHeight - cardRect.height - 12, rect.top + rect.height / 2 - cardRect.height / 2));
      left = rect.left - gap - cardRect.width;
      if (left < 12) left = rect.right + gap;
      if (left + cardRect.width > window.innerWidth - 12) { left = window.innerWidth - cardRect.width - 24; top = window.innerHeight - cardRect.height - 24; }
    }
    left = Math.max(12, Math.min(window.innerWidth - cardRect.width - 12, left));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }

  function render() {
    const { steps, index, card } = active;
    const step = steps[index];
    const last = index === steps.length - 1;
    card.classList.toggle('is-hero', Boolean(step.hero));
    card.innerHTML = `
      ${step.hero ? '<div class="tour-hero" aria-hidden="true"><svg viewBox="0 0 48 40"><path d="M4 10c7-7 13 7 21 0s13-7 19 0M4 20c7-7 13 7 21 0s13-7 19 0M4 30c7-7 13 7 21 0s13-7 19 0"/></svg></div>' : ''}
      <h2 id="tourTitle">${step.title}</h2>
      <div class="tour-text">${step.html}</div>
      <div class="tour-footer">
        <span class="tour-dots" role="img" aria-label="Stap ${index + 1} van ${steps.length}">${steps.map((_, dot) => `<i class="${dot === index ? 'on' : ''}"></i>`).join('')}</span>
        <span class="tour-actions">
          ${last ? '' : '<button type="button" class="tour-skip" data-tour="skip">Overslaan</button>'}
          ${index > 0 ? '<button type="button" class="tour-back" data-tour="back">Vorige</button>' : ''}
          <button type="button" class="tour-next" data-tour="next">${step.next || (last ? 'Klaar' : 'Volgende')}</button>
        </span>
      </div>`;
    const target = step.target ? document.querySelector(step.target) : null;
    if (isVisible(target)) target.scrollIntoView({ block: 'nearest' });
    place();
    requestAnimationFrame(place);
    card.querySelector('.tour-next').focus({ preventScroll: true });
  }

  function finish(skipped) {
    if (!active) return;
    const { name, steps, index, root } = active;
    // Overslaan betekent: geen rondleidingen meer, ook niet bij de resultaten.
    if (skipped) markSeen('start', 'results'); else markSeen(name);
    const done = !skipped && index === steps.length - 1 ? steps[index].done : null;
    root.remove();
    active = null;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    done?.();
  }

  function onKey(event) {
    if (!active) return;
    if (event.key === 'Escape') { event.preventDefault(); finish(true); }
    else if (event.key === 'ArrowRight') go(1);
    else if (event.key === 'ArrowLeft') go(-1);
    else if (event.key === 'Tab') {
      // Focus blijft binnen de kaart van de rondleiding.
      const buttons = [...active.card.querySelectorAll('button')];
      const position = buttons.indexOf(document.activeElement);
      event.preventDefault();
      buttons[(position + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
    }
  }

  function go(step) {
    if (!active) return;
    const next = active.index + step;
    if (next < 0) return;
    if (next >= active.steps.length) { finish(false); return; }
    active.index = next;
    render();
  }

  function start(name) {
    if (active || !TOURS[name]) return;
    const root = document.createElement('div');
    root.className = 'tour-root';
    root.innerHTML = '<div class="tour-shade"></div><div class="tour-spot is-hidden"></div><div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle"></div>';
    document.body.append(root);
    active = { name, steps: TOURS[name], index: 0, root, spot: root.querySelector('.tour-spot'), card: root.querySelector('.tour-card') };
    root.addEventListener('click', (event) => {
      const action = event.target.closest('[data-tour]')?.dataset.tour;
      if (action === 'next') go(1);
      else if (action === 'back') go(-1);
      else if (action === 'skip') finish(true);
    });
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    render();
  }

  // Knop rechtsboven: de rondleiding die past bij wat je nu ziet.
  document.querySelector('#tourOpen')?.addEventListener('click', () => {
    const view = document.body.dataset.view;
    start(view === 'results' ? 'results' : 'start');
  });

  // Eerste bezoek: rondleiding op het startscherm (niet als je via een link met een reis binnenkomt).
  const params = new URLSearchParams(location.search);
  window.addEventListener('load', () => {
    setTimeout(() => {
      if (!readSeen().start && document.body.dataset.view === 'start' && !params.get('van')) start('start');
    }, 600);
  });

  // Eerste keer reisresultaten: kort uitleggen wat je ziet, zodra de opties zijn berekend.
  new MutationObserver(() => {
    if (document.body.dataset.view !== 'results' || readSeen().results || active) return;
    const wait = setInterval(() => {
      if (document.body.dataset.view !== 'results') { clearInterval(wait); return; }
      const planning = document.querySelector('#planButton')?.disabled;
      if (!planning && !active) { clearInterval(wait); if (!readSeen().results) start('results'); }
    }, 500);
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
})();
