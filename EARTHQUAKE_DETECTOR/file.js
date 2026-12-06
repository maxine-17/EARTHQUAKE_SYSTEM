const themeBtn = document.getElementById('themeBtn');
const loader = document.getElementById('loader');
const links = document.querySelectorAll('.menu a');
const pages = document.querySelectorAll('.page');
const infoAside = document.querySelector('aside.info');

const STORAGE_KEY = 'seismic_records_v1';
const MAX_POINTS = 120;         // Rolling live window size
const STA_WINDOW = 10;          // Short-term average window
const LTA_WINDOW = 80;          // Long-term average baseline window
const TRIGGER_RATIO = 3.2;      // Tremor detection ratio threshold
const CAPTURE_AFTER_SAMPLES = 35;

const sampleHistory = [];
let savedRecords = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
let viewingRecordId = null;     // null = live moving graph; string = viewing saved timestamp graph
let pendingCapture = null;
let isQuakeActive = false;
let testTremorFrames = 0;

function getThemeColors() {
  const isDark = document.documentElement.classList.contains('dark');
  return {
    line: isDark ? '#f3e9d8' : '#3b2a25',
    grid: isDark ? 'rgba(243, 233, 216, 0.15)' : 'rgba(59, 42, 37, 0.15)',
    alert: '#e63946'
  };
}

const canvas = document.getElementById('seismicCanvas');
let seismicChart = null;

if (canvas && typeof Chart !== 'undefined') {
  const colors = getThemeColors();
  seismicChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: Array(MAX_POINTS).fill(''),
      datasets: [{
        label: 'Ground Acceleration (m/s²)',
        data: Array(MAX_POINTS).fill(0),
        borderColor: colors.line,
        borderWidth: 2,
        pointRadius: 0,
        tension: 0.15
      }]
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: colors.line, font: { family: 'Courier New' } } }
      },
      scales: {
        x: { display: false },
        y: {
          min: -1.5,
          max: 1.5,
          ticks: { color: colors.line, font: { family: 'Courier New' } },
          grid: { color: colors.grid }
        }
      }
    }
  });
}

function saveRecordsToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(savedRecords));
}

function renderSavedRecords() {
  const logList = document.getElementById('seismicLog');
  if (!logList) return;

  logList.innerHTML = '';

  savedRecords.forEach(rec => {
    const li = document.createElement('li');
    li.className = 'quake' + (viewingRecordId === rec.id ? ' selected' : '');
    li.dataset.id = rec.id;
    li.textContent = `[${rec.time}] ⚠️ Peak: ${rec.peakAmplitude.toFixed(3)} | STA/LTA: ${rec.ratio.toFixed(2)}`;

    li.onclick = () => {
      viewingRecordId = rec.id;
      renderSavedRecords();
      showSavedRecordGraph(rec);
    };

    logList.appendChild(li);
  });
}

function showSavedRecordGraph(rec) {
  const titleEl = document.getElementById('graphTitle');
  if (titleEl) {
    titleEl.textContent = `Motion Graph — ${rec.time}`;
  }

  if (!seismicChart) return;
  const colors = getThemeColors();
  seismicChart.data.labels = rec.samples.map((_, idx) => `${idx + 1}`);
  seismicChart.data.datasets[0].data = [...rec.samples];
  seismicChart.data.datasets[0].borderColor = colors.alert;
  seismicChart.update('none');
}

function switchToLiveGraph() {
  viewingRecordId = null;
  const titleEl = document.getElementById('graphTitle');
  if (titleEl) {
    titleEl.textContent = 'Motion Graph (Live)';
  }
  renderSavedRecords();

  if (!seismicChart) return;
  const colors = getThemeColors();
  const recent = sampleHistory.slice(-MAX_POINTS);
  const padded = Array(Math.max(0, MAX_POINTS - recent.length)).fill(0).concat(recent);
  seismicChart.data.labels = Array(MAX_POINTS).fill('');
  seismicChart.data.datasets[0].data = padded;
  seismicChart.data.datasets[0].borderColor = isQuakeActive ? colors.alert : colors.line;
  seismicChart.update('none');
}

function finalizePendingCapture() {
  if (!pendingCapture) return;

  savedRecords.unshift({
    id: pendingCapture.id,
    time: pendingCapture.time,
    peakAmplitude: pendingCapture.peakAmplitude,
    ratio: pendingCapture.ratio,
    samples: pendingCapture.samples
  });

  if (savedRecords.length > 50) {
    savedRecords.pop();
  }

  saveRecordsToStorage();
  renderSavedRecords();
  pendingCapture = null;
}

function updateAside(amplitude, ratio, isQuake) {
  if (!infoAside) return;
  infoAside.innerHTML = `
    <h3>LIVE MONITOR</h3>
    <p><strong>Status:</strong><br>${isQuake ? '<span style="color:#e63946;">⚠️ SEISMIC WAVE</span>' : 'NORMAL'}</p>
    <p><strong>Amplitude:</strong><br>${amplitude.toFixed(4)} m/s²</p>
    <p><strong>STA/LTA Ratio:</strong><br>${ratio.toFixed(2)}</p>
    <p><strong>Saved Records:</strong><br>${savedRecords.length}</p>
  `;
}

function computeStaLta(samples) {
  if (samples.length < LTA_WINDOW) return 1.0;
  const ltaSlice = samples.slice(-LTA_WINDOW);
  const staSlice = samples.slice(-STA_WINDOW);

  const lta = ltaSlice.reduce((sum, v) => sum + Math.abs(v), 0) / LTA_WINDOW;
  const sta = staSlice.reduce((sum, v) => sum + Math.abs(v), 0) / STA_WINDOW;

  return lta > 0.001 ? sta / lta : 1.0;
}

// Single entry point: call from mock stream or incoming Wokwi/ESP32 readings
function ingestSeismicSample(amplitude) {
  sampleHistory.push(amplitude);
  if (sampleHistory.length > LTA_WINDOW * 2) sampleHistory.shift();

  const ratio = computeStaLta(sampleHistory);
  const detected = ratio >= TRIGGER_RATIO;
  const colors = getThemeColors();

  if (detected && !isQuakeActive) {
    isQuakeActive = true;
    const preWave = sampleHistory.slice(-40);
    pendingCapture = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: new Date().toLocaleTimeString(),
      peakAmplitude: Math.abs(amplitude),
      ratio: ratio,
      samples: [...preWave],
      remainingAfter: CAPTURE_AFTER_SAMPLES
    };
  } else if (!detected) {
    isQuakeActive = false;
  }

  if (pendingCapture) {
    if (Math.abs(amplitude) > pendingCapture.peakAmplitude) {
      pendingCapture.peakAmplitude = Math.abs(amplitude);
    }
    if (ratio > pendingCapture.ratio) {
      pendingCapture.ratio = ratio;
    }

    if (pendingCapture.remainingAfter > 0) {
      pendingCapture.samples.push(amplitude);
      pendingCapture.remainingAfter--;
      if (pendingCapture.remainingAfter === 0) {
        finalizePendingCapture();
      }
    } else {
      finalizePendingCapture();
    }
  }

  updateAside(amplitude, ratio, detected);

  // Keep live graph moving continuously whenever not viewing a specific saved timestamp
  if (seismicChart && viewingRecordId === null) {
    const series = seismicChart.data.datasets[0].data;
    series.push(amplitude);
    series.shift();
    seismicChart.data.datasets[0].borderColor = detected ? colors.alert : colors.line;
    seismicChart.update('none');
  }
}

const testTremorBtn = document.getElementById('testTremorBtn');
if (testTremorBtn) {
  testTremorBtn.onclick = () => {
    testTremorFrames = 35;
  };
}

const liveModeBtn = document.getElementById('liveModeBtn');
if (liveModeBtn) {
  liveModeBtn.onclick = () => switchToLiveGraph();
}

const clearLogBtn = document.getElementById('clearLogBtn');
if (clearLogBtn) {
  clearLogBtn.onclick = () => {
    savedRecords = [];
    pendingCapture = null;
    localStorage.removeItem(STORAGE_KEY);
    renderSavedRecords();
    switchToLiveGraph();
  };
}

// Simulated 25 Hz stream — replace with Wokwi/API data source when ready
let phase = 0;
setInterval(() => {
  phase += 0.65;
  let value = (Math.random() - 0.5) * 0.08;

  if (testTremorFrames > 0) {
    const envelope = Math.sin((testTremorFrames / 35) * Math.PI);
    value += Math.sin(phase * 3.2) * 0.95 * envelope;
    testTremorFrames--;
  }

  ingestSeismicSample(value);
}, 40);

// Navigation & theme logic
links.forEach(a => a.onclick = e => {
  e.preventDefault();
  loader.classList.remove('hide');
  document.body.classList.add('loading');
  setTimeout(() => {
    links.forEach(l => l.classList.toggle('active', l === a));
    pages.forEach(p => p.classList.toggle('show', p.id === a.dataset.page));
    loader.classList.add('hide');
    document.body.classList.remove('loading');

    if (a.dataset.page === 'info' && seismicChart) {
      seismicChart.resize();
    }
  }, 1200);
});

const setTheme = dark => {
  document.documentElement.classList.toggle('dark', dark);
  themeBtn.textContent = dark ? '☀️' : '🌑';
  localStorage.setItem('dark', dark);

  if (seismicChart) {
    const colors = getThemeColors();
    seismicChart.options.plugins.legend.labels.color = colors.line;
    seismicChart.options.scales.y.ticks.color = colors.line;
    seismicChart.options.scales.y.grid.color = colors.grid;
    if (viewingRecordId === null && !isQuakeActive) {
      seismicChart.data.datasets[0].borderColor = colors.line;
    }
    seismicChart.update('none');
  }
};

themeBtn.onclick = () => setTheme(!document.documentElement.classList.contains('dark'));
setTheme(localStorage.getItem('dark') === 'true');
renderSavedRecords();
