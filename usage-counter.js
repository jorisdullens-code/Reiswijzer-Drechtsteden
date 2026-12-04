// Gebruikstelling: telt geplande reizen en bekeken reisopties (zonder adressen of persoonsgegevens)
// en toont het totaal op de pagina Inzichten (#gebruik), om meer mensen aan te sporen vooruit te plannen.
(() => {
  const MODE_NAMES = { car: 'Auto', bike: 'Fiets', park: 'Parkeer & reis', transit: 'OV', ferry: 'Veerpont' };
  const counted = new Set(); // per paginabezoek niet dubbel tellen

  function count(type, key, mode) {
    const id = `${type}|${key}|${mode || ''}`;
    if (!key || counted.has(id)) return;
    counted.add(id);
    fetch('/api/usage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, mode }),
      keepalive: true,
    }).catch(() => { /* tellen is nooit belangrijker dan plannen */ });
  }

  const format = (value) => new Intl.NumberFormat('nl-NL').format(value);

  function countUp(element, target) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || target < 10) { element.textContent = format(target); return; }
    const start = performance.now();
    const duration = 900;
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      element.textContent = format(Math.round(target * (1 - (1 - progress) ** 3)));
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  async function render() {
    const section = document.querySelector('#gebruik');
    if (!section) return;
    try {
      const response = await fetch('/api/usage');
      if (!response.ok) throw new Error();
      const data = await response.json();
      countUp(section.querySelector('#usageTotal'), data.total);
      section.querySelector('#usageLead').textContent = data.total === 1 ? 'reis gepland met de Reiswijzer' : 'reizen gepland met de Reiswijzer';
      section.querySelector('#usageToday').textContent = format(data.today);
      section.querySelector('#usageWeek').textContent = format(data.week);
      const top = Object.entries(data.modes || {}).sort((a, b) => b[1] - a[1])[0];
      section.querySelector('#usageTop').textContent = top && top[1] > 0 ? MODE_NAMES[top[0]] || top[0] : '—';
      const max = Math.max(1, ...data.perDay.map((day) => day.trips));
      const dayName = new Intl.DateTimeFormat('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });
      section.querySelector('#usageSpark').innerHTML = data.perDay.map((day) => {
        const label = `${dayName.format(new Date(`${day.date}T12:00:00`))}: ${day.trips} ${day.trips === 1 ? 'reis' : 'reizen'}`;
        return `<span role="img" title="${label}" aria-label="${label}"><i style="height:${Math.max(4, Math.round((day.trips / max) * 100))}%"></i></span>`;
      }).join('');
      const since = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${data.since}T12:00:00`));
      section.querySelector('#usageSince').textContent = `Geteld sinds ${since}.`;
      section.querySelector('#usageCta').textContent = data.total === 0
        ? 'Nog niemand gaat je voor. Plan als eerste je reis vooruit!'
        : 'Plan jij je volgende rit ook vooruit? Hoe meer mensen de drukte ontwijken, hoe rustiger het wordt op de weg in de Drechtsteden.';
    } catch {
      section.querySelector('#usageTotal').textContent = '—';
      section.querySelector('#usageLead').textContent = 'De telling is nu niet beschikbaar';
    }
  }

  window.reiswijzerUsage = { count, render };
  window.addEventListener('hashchange', () => { if (location.hash === '#inzichten') render(); });
  if (location.hash === '#inzichten') render();
})();
