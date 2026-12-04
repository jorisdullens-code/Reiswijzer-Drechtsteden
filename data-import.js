// Pagina "Data bijwerken": bestand uploaden naar /api/import en de voortgang volgen via /api/import/status.
(() => {
  const $ = (selector) => document.querySelector(selector);
  const fileInput = $('#fileInput');
  const dropZone = $('#dropZone');
  const dropLabel = $('#dropLabel');
  const importButton = $('#importButton');
  const progressCard = $('#progressCard');
  const number = new Intl.NumberFormat('nl-NL');
  let selectedFile = null;
  let pollTimer = null;
  let lastStatus = null;

  const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const formatBytes = (bytes) => bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`;
  const formatDate = (value, withTime = false) => {
    if (!value) return '—';
    const date = new Date(String(value).replace(' ', 'T'));
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString('nl-NL', withTime
      ? { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'long', year: 'numeric' });
  };
  const duration = (from, to) => {
    const seconds = Math.max(0, Math.round(((to ? new Date(to) : new Date()) - new Date(from)) / 1000));
    return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
  };
  const isRunning = (job) => job && (job.status === 'uploading' || job.status === 'processing');

  function chooseFile(file) {
    if (!file) return;
    if (!/\.(xlsx|xlsm|csv)$/i.test(file.name)) {
      dropLabel.textContent = 'Dit bestandstype wordt niet ondersteund. Kies een .xlsx, .xlsm of .csv.';
      selectedFile = null;
    } else {
      selectedFile = file;
      dropLabel.textContent = `${file.name} · ${formatBytes(file.size)}`;
    }
    updateButton();
  }

  function updateButton() {
    importButton.disabled = !selectedFile || isRunning(lastStatus?.job);
  }

  function renderCurrent(status) {
    const f = status.forecast;
    const facts = [
      ['Forecastbestand', f.file || 'Geen forecast gevonden'],
      ['Data van', formatDate(f.dataFrom)],
      ['Data tot en met', formatDate(f.dataUntil)],
      ['Meetpunten', f.locations ? number.format(f.locations) : '—'],
      ['Uurwaarden', f.hourValues ? number.format(f.hourValues) : '—'],
      ['Berekend op', formatDate(f.generatedAt, true)],
      ['Geschiedenis voor updates', status.historyAvailable ? 'Aanwezig ✓' : 'Ontbreekt: een import gebruikt dan alleen het nieuwe bestand'],
    ];
    $('#currentFacts').innerHTML = facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
  }

  function renderJob(job) {
    if (!job) { progressCard.hidden = true; return; }
    progressCard.hidden = false;
    progressCard.dataset.status = job.status;
    $('#progressTitle').textContent = { uploading: 'Bestand uploaden', processing: 'Bezig met importeren', done: 'Import geslaagd', error: 'Import mislukt' }[job.status] || 'Import';
    $('#progressTime').textContent = `${escapeHtml(job.fileName)} · ${duration(job.startedAt, job.finishedAt)}`;
    $('#progressStep').textContent = job.status === 'error' ? job.error : job.step;
    $('#progressBar').classList.toggle('is-indeterminate', job.status === 'processing');
    $('#progressFill').style.width = job.status === 'done' || job.status === 'error' ? '100%' : job.status === 'processing' ? '100%' : '0%';
    $('#progressLog').textContent = job.log.join('\n');
    const result = $('#progressResult');
    if (job.status === 'done' && job.ingest) {
      const before = job.before || {};
      const after = job.after || {};
      result.hidden = false;
      result.innerHTML = `
        <div><b>${number.format(job.ingest.hourValuesInFile)}</b><span>uurwaarden in het bestand</span></div>
        <div><b>${number.format(Math.max(0, job.ingest.added))}</b><span>${job.ingest.added > 0 ? 'nieuwe uren toegevoegd' : 'nieuwe uren: deze periode stond er al in en is bijgewerkt'}</span></div>
        <div><b>${formatDate(after.dataUntil)}</b><span>data loopt nu tot (was ${formatDate(before.dataUntil)})</span></div>
        <div><b>${number.format(job.ingest.locations)}</b><span>meetpunten in de geschiedenis</span></div>
        <a class="result-link" href="index.html#drukte">Bekijk de bijgewerkte drukte →</a>`;
    } else {
      result.hidden = true;
    }
  }

  function renderHistory(history) {
    const container = $('#importHistory');
    if (!history.length) { container.innerHTML = '<p class="muted">Nog geen imports via deze pagina.</p>'; return; }
    container.innerHTML = `<table><thead><tr><th>Datum</th><th>Bestand</th><th>Grootte</th><th>Resultaat</th><th>Data t/m</th></tr></thead><tbody>${history.map((item) => `
      <tr><td>${formatDate(item.at, true)}</td><td>${escapeHtml(item.file)}</td><td>${formatBytes(item.sizeBytes || 0)}</td>
      <td>${item.status === 'done' ? `<span class="tag ok">Geslaagd</span> ${item.ingest ? `${number.format(Math.max(0, item.ingest.added))} uren toegevoegd` : ''}` : `<span class="tag err">Mislukt</span> <small>${escapeHtml(item.error || '')}</small>`}</td>
      <td>${formatDate(item.after?.dataUntil)}</td></tr>`).join('')}</tbody></table>`;
  }

  function render(status) {
    lastStatus = status;
    renderCurrent(status);
    renderJob(status.job);
    renderHistory(status.history || []);
    updateButton();
    clearTimeout(pollTimer);
    if (isRunning(status.job)) pollTimer = setTimeout(refresh, 2000);
  }

  const toLogin = () => location.replace('login.html');

  async function refresh() {
    try {
      const response = await fetch('/api/import/status');
      if (response.status === 401) return toLogin();
      render(await response.json());
    } catch {
      $('#currentFacts').innerHTML = '<div><dt>Status</dt><dd>De lokale server is niet bereikbaar. Start hem met <code>node server.js</code>.</dd></div>';
    }
  }

  function upload() {
    if (!selectedFile) return;
    importButton.disabled = true;
    const file = selectedFile;
    renderJob({ status: 'uploading', fileName: file.name, startedAt: new Date().toISOString(), step: 'Uploaden… 0%', log: [] });
    const request = new XMLHttpRequest();
    request.open('POST', `/api/import?name=${encodeURIComponent(file.name)}`);
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      $('#progressStep').textContent = `Uploaden… ${percent}% (${formatBytes(event.loaded)} van ${formatBytes(event.total)})`;
      $('#progressFill').style.width = `${percent}%`;
    });
    request.addEventListener('load', () => {
      let body = {};
      try { body = JSON.parse(request.responseText); } catch { /* leeg antwoord */ }
      if (request.status === 401) return toLogin();
      if (request.status >= 400) {
        renderJob({ status: 'error', fileName: file.name, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: body.error || 'Uploaden is mislukt.', log: [] });
        updateButton();
        return;
      }
      selectedFile = null;
      fileInput.value = '';
      dropLabel.textContent = 'Sleep een bestand hierheen of klik om te kiezen';
      render(body);
    });
    request.addEventListener('error', () => {
      renderJob({ status: 'error', fileName: file.name, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: 'De verbinding met de server is verbroken tijdens het uploaden.', log: [] });
      updateButton();
    });
    request.send(file);
  }

  fileInput.addEventListener('change', () => chooseFile(fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((type) => dropZone.addEventListener(type, (event) => { event.preventDefault(); dropZone.classList.add('is-dragging'); }));
  ['dragleave', 'drop'].forEach((type) => dropZone.addEventListener(type, () => dropZone.classList.remove('is-dragging')));
  dropZone.addEventListener('drop', (event) => { event.preventDefault(); chooseFile(event.dataTransfer.files[0]); });
  importButton.addEventListener('click', upload);
  document.querySelector('#logoutButton')?.addEventListener('click', async () => {
    await fetch('/api/admin/logout', { method: 'POST' }).catch(() => {});
    toLogin();
  });
  refresh();
})();
