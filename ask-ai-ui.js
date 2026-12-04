// Venster "Vraag het de AI": vragen over verkeerssituaties, beantwoord door de server (POST /api/ask, ask-ai.js).
// Het gesprek staat alleen in dit tabblad (sessionStorage) en wordt nergens anders bewaard.
(() => {
  const KEY = 'reiswijzer-ai';
  const SUGGESTIONS = [
    'Welke wegen zijn deze week afgesloten in Dordrecht?',
    'Wanneer is het op vrijdag het rustigst op de weg?',
    'Is mijn reis sneller met het OV dan met de auto?',
  ];
  let history = [];
  try { history = JSON.parse(sessionStorage.getItem(KEY) || '[]').slice(-20); } catch { history = []; }
  let busy = false;

  const root = document.createElement('div');
  root.className = 'ask-ai';
  root.innerHTML = `
    <button class="ask-ai-open" id="askAiOpen" type="button" aria-expanded="false" aria-controls="askAiPanel"><span aria-hidden="true">✦</span> Vraag het de AI</button>
    <section class="ask-ai-panel" id="askAiPanel" role="dialog" aria-labelledby="askAiTitle" hidden>
      <header class="ask-ai-head">
        <div><h2 id="askAiTitle">Vraag het de AI</h2><p>Over drukte, afsluitingen en je reis in de Drechtsteden</p></div>
        <button class="ask-ai-icon" id="askAiReset" type="button" title="Nieuw gesprek" aria-label="Nieuw gesprek">↺</button>
        <button class="ask-ai-icon" id="askAiClose" type="button" title="Sluiten" aria-label="Sluiten">×</button>
      </header>
      <div class="ask-ai-log" id="askAiLog" aria-live="polite"></div>
      <form class="ask-ai-form" id="askAiForm">
        <textarea id="askAiInput" rows="2" maxlength="600" placeholder="Stel je vraag over het verkeer…" aria-label="Je vraag"></textarea>
        <button type="submit" id="askAiSend" aria-label="Verstuur vraag">➤</button>
      </form>
      <small class="ask-ai-note">Antwoorden komen van een open AI-model (Gemma) dat op deze computer draait, met de data van deze site: historische drukte, geplande afsluitingen en de dienstregeling. Geen live verkeer, en een AI kan zich vergissen. Een antwoord kan een halve minuut duren.</small>
    </section>`;
  document.body.append(root);

  const $ = (selector) => root.querySelector(selector);
  const panel = $('#askAiPanel');
  const log = $('#askAiLog');
  const input = $('#askAiInput');

  const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  // Alleen **vet** en lijstjes met "- ", de rest blijft gewone tekst.
  function formatAnswer(text) {
    const blocks = [];
    let list = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = escapeHtml(raw.trim()).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      if (/^[-•*] /.test(raw.trim())) {
        if (!list) { list = []; blocks.push(list); }
        list.push(line.replace(/^[-•*] /, ''));
      } else if (line) {
        list = null;
        blocks.push(line.replace(/^#+\s*/, ''));
      } else list = null;
    }
    return blocks.map((block) => Array.isArray(block) ? `<ul>${block.map((item) => `<li>${item}</li>`).join('')}</ul>` : `<p>${block}</p>`).join('');
  }

  function render() {
    if (!history.length) {
      log.innerHTML = `<div class="ask-ai-empty"><p>Stel een vraag over het verkeer in de Drechtsteden, bijvoorbeeld:</p>${SUGGESTIONS.map((text) => `<button type="button" class="ask-ai-suggestion">${escapeHtml(text)}</button>`).join('')}</div>`;
      log.querySelectorAll('.ask-ai-suggestion').forEach((button) => button.addEventListener('click', () => send(button.textContent)));
    } else {
      log.innerHTML = history.map((turn) => turn.role === 'user'
        ? `<div class="ask-ai-msg is-user">${escapeHtml(turn.text)}</div>`
        : `<div class="ask-ai-msg is-ai${turn.error ? ' is-error' : ''}">${formatAnswer(turn.text)}</div>`).join('');
    }
    if (busy) log.insertAdjacentHTML('beforeend', '<div class="ask-ai-msg is-ai is-busy"><span></span><span></span><span></span> <em>Even uitzoeken… (dit kan een halve minuut duren)</em></div>');
    log.scrollTop = log.scrollHeight;
  }

  function save() {
    try { sessionStorage.setItem(KEY, JSON.stringify(history.slice(-20))); } catch { /* opslag uitgeschakeld */ }
  }

  // De reis die nu op de site staat, zodat "mijn reis" iets betekent. Alleen wat de bezoeker zelf heeft ingevuld.
  function tripContext() {
    const view = document.body.dataset.view;
    const from = document.querySelector('#origin')?.value.trim();
    const to = document.querySelector('#destination')?.value.trim();
    if (!from || !to || !view || view === 'start' || view === 'insights') return '';
    const lines = [`Van: ${from}`, `Naar: ${to}`, `Datum: ${document.querySelector('#travelDate')?.value || ''}`, `Tijd: ${document.querySelector('#travelTime')?.value || ''}`];
    document.querySelectorAll('.option-card[data-mode]').forEach((card) => {
      if (card.hidden || !card.offsetParent) return;
      const text = card.innerText.replace(/\s+/g, ' ').trim();
      if (text) lines.push(`Optie ${card.dataset.mode}: ${text.slice(0, 180)}`);
    });
    return lines.join('\n');
  }

  async function send(text) {
    const question = String(text || '').trim();
    if (!question || busy) return;
    const previous = history.filter((turn) => !turn.error).slice(-10).map(({ role, text: content }) => ({ role, text: content }));
    history.push({ role: 'user', text: question });
    busy = true;
    input.value = '';
    render();
    try {
      const response = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, history: previous, context: tripContext() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'De AI-assistent kon nu geen antwoord geven.');
      history.push({ role: 'assistant', text: data.answer });
    } catch (error) {
      history.push({ role: 'assistant', text: error.message === 'Failed to fetch' ? 'De server is niet bereikbaar.' : error.message, error: true });
    } finally {
      busy = false;
      save();
      render();
      input.focus();
    }
  }

  function toggle(open) {
    panel.hidden = !open;
    $('#askAiOpen').setAttribute('aria-expanded', String(open));
    root.classList.toggle('is-open', open);
    if (open) { render(); input.focus(); }
  }

  $('#askAiOpen').addEventListener('click', () => toggle(panel.hidden));
  $('#askAiClose').addEventListener('click', () => toggle(false));
  $('#askAiReset').addEventListener('click', () => { if (busy) return; history = []; save(); render(); input.focus(); });
  $('#askAiForm').addEventListener('submit', (event) => { event.preventDefault(); send(input.value); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(input.value); }
    if (event.key === 'Escape') toggle(false);
  });

  // Is er nog geen sleutel ingesteld, zeg dat dan meteen in het venster in plaats van na een vraag.
  fetch('/api/ask/status').then((response) => response.json()).then((status) => {
    if (status.configured) return;
    root.classList.add('is-unconfigured');
    $('#askAiForm').insertAdjacentHTML('beforebegin', `<p class="ask-ai-setup">De AI-assistent is nu niet beschikbaar: ${escapeHtml(status.reason || 'Ollama draait niet.')} Start Ollama (gratis, ollama.com) en ververs de pagina.</p>`);
  }).catch(() => {});
})();
