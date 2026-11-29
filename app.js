// Browser speed test using Cloudflare's public speed endpoints (CORS-enabled).
const SERVER = new URLSearchParams(location.search).get('server') || 'https://speed.cloudflare.com';
const PING_SAMPLES = 20;
const TEST_SECONDS = 10;       // duration of each download/upload phase
const STREAMS = 4;             // parallel connections
const DL_CHUNK = 25_000_000;   // bytes per download request
const UL_CHUNK = 4_000_000;    // bytes per upload request
const GAUGE_MAX = 500;         // Mbps at full gauge (log-scaled)
const HISTORY_KEY = 'speedtest-history';

const $ = (id) => document.getElementById(id);
const fill = $('gaugeFill');
const gauge = document.querySelector('.gauge');
const arcLen = fill.getTotalLength();
fill.style.strokeDasharray = arcLen;
fill.style.strokeDashoffset = arcLen;

const toMbps = (bytes, ms) => (bytes * 8) / (ms / 1000) / 1e6;
const fmt = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const bust = () => `${Date.now()}${Math.random().toString(36).slice(2)}`;

function setGauge(mbps) {
  const ratio = Math.min(1, Math.log10(1 + mbps) / Math.log10(1 + GAUGE_MAX));
  fill.style.strokeDashoffset = arcLen * (1 - ratio);
  $('speedValue').textContent = fmt(mbps);
}
const setPhase = (t) => ($('phase').textContent = t);

// ---- Ping & jitter ----
async function measurePing() {
  const times = [];
  for (let i = 0; i < PING_SAMPLES; i++) {
    const t0 = performance.now();
    await fetch(`${SERVER}/__down?bytes=0&r=${bust()}`, { cache: 'no-store' });
    times.push(performance.now() - t0);
  }
  times.shift(); // first request includes connection setup
  const sorted = [...times].sort((a, b) => a - b);
  const ping = sorted[Math.floor(sorted.length / 2)];
  let diff = 0;
  for (let i = 1; i < times.length; i++) diff += Math.abs(times[i] - times[i - 1]);
  return { ping, jitter: diff / (times.length - 1) };
}

// Shared sampling loop: tracks total bytes and updates the gauge with a
// rolling rate; returns the average over the phase (excluding warm-up).
function createMeter() {
  const start = performance.now();
  const warmup = 1000;
  let bytes = 0, warmBytes = 0, warmTime = null;
  const samples = [];
  const timer = setInterval(() => {
    const now = performance.now();
    samples.push([now, bytes]);
    while (samples.length && now - samples[0][0] > 2000) samples.shift();
    if (samples.length > 1) {
      const [t0, b0] = samples[0];
      setGauge(toMbps(bytes - b0, now - t0));
    }
    if (warmTime === null && now - start >= warmup) { warmTime = now; warmBytes = bytes; }
  }, 100);
  return {
    add: (n) => { bytes += n; },
    elapsed: () => performance.now() - start,
    stop() {
      clearInterval(timer);
      const end = performance.now();
      if (warmTime === null) return toMbps(bytes, end - start);
      return toMbps(bytes - warmBytes, end - warmTime);
    },
  };
}

// ---- Download ----
async function measureDownload() {
  const meter = createMeter();
  const deadline = TEST_SECONDS * 1000;
  const controllers = new Set();

  async function worker() {
    while (meter.elapsed() < deadline) {
      const ctrl = new AbortController();
      controllers.add(ctrl);
      try {
        const res = await fetch(`${SERVER}/__down?bytes=${DL_CHUNK}&r=${bust()}`, {
          cache: 'no-store', signal: ctrl.signal,
        });
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          meter.add(value.byteLength);
          if (meter.elapsed() >= deadline) { ctrl.abort(); break; }
        }
      } catch (e) {
        if (e.name !== 'AbortError') throw e;
      } finally {
        controllers.delete(ctrl);
      }
    }
  }
  await Promise.all(Array.from({ length: STREAMS }, worker));
  controllers.forEach((c) => c.abort());
  return meter.stop();
}

// ---- Upload (XHR so we get progress events) ----
function makePayload(size) {
  const buf = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(buf.subarray(i, Math.min(i + 65536, size)));
  return new Blob([buf]);
}

async function measureUpload() {
  const payload = makePayload(UL_CHUNK);
  const meter = createMeter();
  const deadline = TEST_SECONDS * 1000;
  const xhrs = new Set();

  function uploadOnce() {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhrs.add(xhr);
      let last = 0;
      xhr.upload.onprogress = (e) => {
        meter.add(e.loaded - last);
        last = e.loaded;
        if (meter.elapsed() >= deadline) xhr.abort();
      };
      const done = () => { xhrs.delete(xhr); resolve(); };
      xhr.onloadend = done;
      xhr.open('POST', `${SERVER}/__up?r=${bust()}`);
      xhr.send(payload);
    });
  }
  async function worker() {
    while (meter.elapsed() < deadline) await uploadOnce();
  }
  await Promise.all(Array.from({ length: STREAMS }, worker));
  xhrs.forEach((x) => x.abort());
  return meter.stop();
}

// ---- History ----
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
}
function saveHistory(list) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 20))); } catch {}
}
function renderHistory() {
  const list = loadHistory();
  const body = $('historyBody');
  if (!list.length) {
    body.innerHTML = '<tr class="empty"><td colspan="4">No tests yet</td></tr>';
    return;
  }
  body.innerHTML = list.map((r) => `
    <tr>
      <td>${new Date(r.time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
      <td>${r.ping.toFixed(0)} ms</td>
      <td>${fmt(r.down)}</td>
      <td>${fmt(r.up)}</td>
    </tr>`).join('');
}

// ---- Run ----
async function runTest() {
  const btn = $('startBtn');
  btn.disabled = true;
  btn.textContent = 'Testing…';
  ['ping', 'jitter', 'download', 'upload'].forEach((id) => ($(id).textContent = '–'));
  gauge.classList.remove('upload');
  setGauge(0);

  try {
    setPhase('Measuring ping');
    const { ping, jitter } = await measurePing();
    $('ping').textContent = ping.toFixed(0);
    $('jitter').textContent = jitter.toFixed(1);

    setPhase('Download');
    const down = await measureDownload();
    $('download').textContent = fmt(down);
    setGauge(0);

    setPhase('Upload');
    gauge.classList.add('upload');
    const up = await measureUpload();
    $('upload').textContent = fmt(up);
    setGauge(up);

    setPhase('Complete');
    saveHistory([{ time: Date.now(), ping, jitter, down, up }, ...loadHistory()]);
    renderHistory();
  } catch (err) {
    console.error(err);
    setPhase('Test failed, check your connection');
    setGauge(0);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test again';
  }
}

$('startBtn').addEventListener('click', runTest);
$('clearBtn').addEventListener('click', () => { saveHistory([]); renderHistory(); });
renderHistory();

// ---- Installable app (PWA) ----
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(console.error));
}

(() => {
  const box = $('installBox');
  const btn = $('installBtn');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return;

  let deferred = null;
  // Android / Chrome / Edge: native install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    box.hidden = false;
  });
  btn.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    box.hidden = true;
  });
  window.addEventListener('appinstalled', () => { box.hidden = true; });

  // iPhone / iPad Safari: no prompt API, so show instructions instead
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) {
    $('installText').textContent = 'To install: tap Share, then "Add to Home Screen"';
    btn.hidden = true;
    box.hidden = false;
  }
})();
