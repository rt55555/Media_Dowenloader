/* ── YTDL App ─────────────────────────────────────────────────── */
const $ = id => document.getElementById(id);

let meta = null;
let pollTimer = null;
let activeJobId = null;
let selectedFormat = 'mp4';
let clipboardUrl = null;

// ── Theme ────────────────────────────────────────────────────────
const html = document.documentElement;
const saved = localStorage.getItem('ytdl-theme') || 'dark';
html.setAttribute('data-theme', saved);

$('themeBtn').addEventListener('click', () => {
  const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  html.setAttribute('data-theme', next);
  localStorage.setItem('ytdl-theme', next);
});

// ── Format pills ─────────────────────────────────────────────────
document.querySelectorAll('.pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    selectedFormat = btn.dataset.value;
    const qg = $('qualityGroup');
    qg.style.opacity = selectedFormat === 'mp3' ? '0.4' : '1';
    qg.style.pointerEvents = selectedFormat === 'mp3' ? 'none' : 'auto';
  });
});

// ── URL input ─────────────────────────────────────────────────────
$('urlInput').addEventListener('input', () => {
  $('clearBtn').classList.toggle('hidden', !$('urlInput').value.trim());
});
$('clearBtn').addEventListener('click', () => {
  $('urlInput').value = '';
  $('clearBtn').classList.add('hidden');
  $('urlInput').focus();
});
$('urlInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('analyzeBtn').click();
});

// ── Drag and drop ─────────────────────────────────────────────────
const dropZone = $('dropZone');
document.addEventListener('dragover', e => {
  e.preventDefault();
  const hasUrl = [...e.dataTransfer.types].includes('text/uri-list') ||
                 [...e.dataTransfer.types].includes('text/plain');
  if (hasUrl) $('dropHint').classList.remove('hidden');
});
document.addEventListener('dragleave', e => {
  if (!e.relatedTarget) $('dropHint').classList.add('hidden');
});
document.addEventListener('drop', e => {
  e.preventDefault();
  $('dropHint').classList.add('hidden');
  const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
  if (url.trim()) {
    $('urlInput').value = url.trim();
    $('clearBtn').classList.remove('hidden');
    if (isYouTubeUrl(url.trim())) $('analyzeBtn').click();
  }
});

// ── Clipboard ─────────────────────────────────────────────────────
function isYouTubeUrl(url) {
  return /^https?:\/\/(www\.)?(youtube\.com|youtu\.be)\/.+/i.test(url);
}
async function checkClipboard() {
  try {
    if (!navigator.clipboard?.readText) return;
    const text = await navigator.clipboard.readText();
    if (text && isYouTubeUrl(text.trim()) && text.trim() !== clipboardUrl) {
      clipboardUrl = text.trim();
      if (!$('urlInput').value.trim()) {
        const short = clipboardUrl.length > 55 ? clipboardUrl.slice(0, 52) + '…' : clipboardUrl;
        $('pasteBannerText').textContent = `YouTube URL detected: ${short}`;
        $('pasteBanner').classList.remove('hidden');
      }
    }
  } catch { /* permission denied */ }
}
$('pasteUseBtn').addEventListener('click', () => {
  if (clipboardUrl) {
    $('urlInput').value = clipboardUrl;
    $('clearBtn').classList.remove('hidden');
    $('pasteBanner').classList.add('hidden');
    $('analyzeBtn').click();
  }
});
$('pasteDismissBtn').addEventListener('click', () => $('pasteBanner').classList.add('hidden'));
window.addEventListener('focus', checkClipboard);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkClipboard(); });
setTimeout(checkClipboard, 800);

// ── Trim toggle ───────────────────────────────────────────────────
$('trimToggle').addEventListener('click', () => {
  const panel = $('trimPanel');
  const open = !panel.classList.contains('hidden');
  panel.classList.toggle('hidden', open);
  $('trimToggle').classList.toggle('open', !open);
});

// ── Analyze ───────────────────────────────────────────────────────
$('analyzeBtn').addEventListener('click', async () => {
  const url = $('urlInput').value.trim();
  if (!url) { shakeInput(); return; }

  setAnalyzeLoading(true);
  hideAlert();
  hide('metaSection');
  hide('doneSection');
  hide('progressSection');

  try {
    const res = await fetch('/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    const data = await res.json();
    if (!res.ok) { showAlert(data.detail || 'Could not analyze URL.'); return; }
    meta = data;
    renderMeta(data);
    show('metaSection');
  } catch { showAlert('Network error. Is the server running?'); }
  finally  { setAnalyzeLoading(false); }
});

function setAnalyzeLoading(on) {
  $('analyzeBtn').disabled = on;
  $('analyzeBtn').querySelector('.btn-label').textContent = on ? 'Analyzing…' : 'Analyze';
  $('analyzeBtn').querySelector('.btn-spinner').classList.toggle('hidden', !on);
}

function shakeInput() {
  const wrap = document.querySelector('.url-wrap');
  wrap.style.borderColor = 'var(--accent)';
  setTimeout(() => wrap.style.borderColor = '', 800);
}

// ── Render metadata ────────────────────────────────────────────────
function renderMeta(data) {
  const thumb = $('metaThumb');
  thumb.src = data.thumbnail || '';
  thumb.style.display = data.thumbnail ? '' : 'none';
  thumb.onerror = () => { thumb.style.display = 'none'; };

  $('metaDuration').textContent = data.duration ? fmtDuration(data.duration) : '';
  $('typeBadge').textContent = data.is_playlist ? 'PLAYLIST' : 'VIDEO';
  $('metaTitle').textContent = data.title || 'Unknown';
  $('metaUploader').textContent = data.uploader ? '↳ ' + data.uploader : '';
  $('metaViews').textContent = data.view_count ? fmtNum(data.view_count) + ' views' : '';
  $('metaCount').textContent = data.count ? data.count + ' videos' : '';

  if (data.is_playlist && data.entries?.length) {
    const list = $('playlistScroll');
    list.innerHTML = '';
    data.entries.slice(0, 60).forEach((e, i) => {
      const el = document.createElement('div');
      el.className = 'pl-item';
      el.innerHTML = `
        <span class="pl-num">${i + 1}</span>
        ${e.thumbnail ? `<img class="pl-thumb" src="${escHtml(e.thumbnail)}" onerror="this.style.display='none'" />` : ''}
        <span class="pl-title">${escHtml(e.title || 'Unknown')}</span>
        ${e.duration ? `<span class="pl-dur">${fmtDuration(e.duration)}</span>` : ''}
      `;
      list.appendChild(el);
    });
    show('playlistBlock');
    $('downloadBtnText').textContent = `Download Playlist (${data.count} videos)`;
  } else {
    hide('playlistBlock');
    $('downloadBtnText').textContent = 'Download';
  }

  // Reset trim
  $('trimStart').value = '';
  $('trimEnd').value = '';
  $('trimPanel').classList.add('hidden');
  $('trimToggle').classList.remove('open');
}

// ── Download ───────────────────────────────────────────────────────
$('downloadBtn').addEventListener('click', async () => {
  if (!meta) return;

  const url = $('urlInput').value.trim();
  const quality = $('qualitySelect').value;
  const trimStart = $('trimStart').value.trim() || null;
  const trimEnd   = $('trimEnd').value.trim()   || null;

  $('downloadBtn').disabled = true;
  show('progressSection');
  resetProgress();

  try {
    const res = await fetch('/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        format: selectedFormat,
        quality,
        is_playlist: meta.is_playlist || false,
        trim_start: trimStart,
        trim_end:   trimEnd,
      })
    });
    const data = await res.json();

    if (!res.ok) {
      showAlert(data.detail || 'Could not start download.');
      hide('progressSection');
      $('downloadBtn').disabled = false;
      return;
    }

    startPolling(data.job_id);
    activeJobId = data.job_id;
    $('cancelBtn').disabled = false;

  } catch {
    showAlert('Network error.');
    hide('progressSection');
    $('downloadBtn').disabled = false;
  }
});

// ── Polling ────────────────────────────────────────────────────────
function startPolling(jobId) {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  setStep(1);

  pollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/progress/${jobId}`);
      const job = await res.json();

      if (job.status === 'queued') {
        $('progressMsg').textContent = 'In queue…';

      } else if (job.status === 'downloading') {
        setStep(2);
        setProgress(job.progress, job.message || `Downloading… ${job.progress}%`);
        updateSpeedEta(job.speed, job.eta);
        if (job.message?.includes('Processing') || job.message?.includes('Trimming')) setStep(3);

      } else if (job.status === 'done') {
        clearInterval(pollTimer);
        pollTimer = null;
        $('cancelBtn').disabled = true;
        activeJobId = null;
        setStep(4);
        setProgress(100, 'Done');
        updateSpeedEta(null, null);
        setTimeout(() => {
          hide('progressSection');
          showDone(jobId, job);
          $('downloadBtn').disabled = false;
        }, 500);

      } else if (job.status === 'cancelled') {
        clearInterval(pollTimer);
        pollTimer = null;
        activeJobId = null;
        $('cancelBtn').disabled = true;
        updateSpeedEta(null, null);
        hide('progressSection');
        $('downloadBtn').disabled = false;
        showAlert('Download cancelled.', 'info');

      } else if (job.status === 'error') {
        clearInterval(pollTimer);
        pollTimer = null;
        activeJobId = null;
        $('cancelBtn').disabled = true;
        updateSpeedEta(null, null);
        hide('progressSection');
        showAlert(job.error || 'Download failed.');
        $('downloadBtn').disabled = false;
      }
    } catch { /* retry next tick */ }
  }, 700);
}

function updateSpeedEta(speed, eta) {
  const speedBadge = $('speedBadge');
  const etaBadge   = $('etaBadge');

  if (speed) {
    $('speedVal').textContent = speed;
    speedBadge.classList.remove('hidden');
  } else {
    speedBadge.classList.add('hidden');
  }

  if (eta) {
    $('etaVal').textContent = eta;
    etaBadge.classList.remove('hidden');
  } else {
    etaBadge.classList.add('hidden');
  }
}

function resetProgress() {
  setProgress(0, 'Starting…');
  updateSpeedEta(null, null);
  $('cancelBtn').disabled = false;
  $('cancelBtn').textContent = 'Cancel';
  document.querySelectorAll('.pstep').forEach(s => s.classList.remove('active', 'done'));
}

function setStep(n) {
  const steps = document.querySelectorAll('.pstep');
  steps.forEach((s, idx) => {
    s.classList.remove('active', 'done');
    if (idx + 1 < n)  s.classList.add('done');
    if (idx + 1 === n) s.classList.add('active');
  });
}

function setProgress(pct, msg) {
  $('progressFill').style.width = pct + '%';
  $('progressNum').textContent  = Math.round(pct) + '%';
  $('progressMsg').textContent  = msg;
}

// ── Done ───────────────────────────────────────────────────────────
function showDone(jobId, job) {
  $('doneFile').textContent = job.filename || 'file';
  const link = $('saveLink');
  link.href = `/file/${jobId}`;
  link.setAttribute('download', job.filename || 'download');
  show('doneSection');
}

$('newBtn').addEventListener('click', () => {
  hide('doneSection');
  hide('metaSection');
  hide('progressSection');
  $('urlInput').value = '';
  $('clearBtn').classList.add('hidden');
  $('trimStart').value = '';
  $('trimEnd').value   = '';
  $('trimPanel').classList.add('hidden');
  $('trimToggle').classList.remove('open');
  activeJobId = null;
  meta = null;
  $('urlInput').focus();
});

// ── Cancel ─────────────────────────────────────────────────────────
$('cancelBtn').addEventListener('click', async () => {
  if (!activeJobId) return;
  const jobId = activeJobId;
  $('cancelBtn').disabled = true;
  $('cancelBtn').textContent = 'Cancelling…';

  try { await fetch(`/cancel/${jobId}`, { method: 'POST' }); } catch {}

  clearInterval(pollTimer);
  pollTimer = null;
  activeJobId = null;
  updateSpeedEta(null, null);
  hide('progressSection');
  $('downloadBtn').disabled = false;
  $('cancelBtn').textContent = 'Cancel';
  showAlert('Download cancelled.', 'info');
});

// ── Helpers ────────────────────────────────────────────────────────
function show(id) { $(id)?.classList.remove('hidden'); }
function hide(id) { $(id)?.classList.add('hidden'); }

function showAlert(msg, type = 'error') {
  const banner = $('errorBanner');
  $('errorText').textContent = msg;
  banner.classList.remove('alert-info');
  if (type === 'info') banner.classList.add('alert-info');
  show('errorBanner');
  setTimeout(() => hide('errorBanner'), type === 'info' ? 4000 : 7000);
}
function hideAlert() { hide('errorBanner'); }
$('errorClose').addEventListener('click', hideAlert);

function fmtDuration(secs) {
  if (!secs) return '';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  return `${m}:${String(s).padStart(2,'0')}`;
}

function fmtNum(n) {
  if (n >= 1e9) return (n/1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n/1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n/1e3).toFixed(1) + 'K';
  return n;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
