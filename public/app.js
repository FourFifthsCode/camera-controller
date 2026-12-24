const cameraButtons = document.getElementById('camera-buttons');
const presetButtons = document.getElementById('preset-buttons');
const panTiltInput = document.getElementById('pan-tilt-speed');
const zoomInput = document.getElementById('zoom-speed');
const panTiltValue = document.getElementById('pan-tilt-value');
const zoomValue = document.getElementById('zoom-value');
const controllerStatus = document.getElementById('controller-status');
const activeCameraEl = document.getElementById('active-camera');
const afStatus = document.getElementById('af-status');
const lastPts = document.getElementById('last-pts');
const lastZoom = document.getElementById('last-zoom');
const lastFocus = document.getElementById('last-focus');
const lastError = document.getElementById('last-error');
const leftBar = document.getElementById('left-bar');
const rightXBar = document.getElementById('right-x-bar');
const rightYBar = document.getElementById('right-y-bar');
const gainSelect = document.getElementById('gain-select');
const ndSelect = document.getElementById('nd-select');
const wbModeSelect = document.getElementById('wb-mode-select');
const rGainInput = document.getElementById('r-gain');
const bGainInput = document.getElementById('b-gain');
const rGainValue = document.getElementById('r-gain-value');
const bGainValue = document.getElementById('b-gain-value');

const toggleButtons = {
  af: document.getElementById('btn-af'),
  autoIris: document.getElementById('btn-auto-iris'),
  tally: document.getElementById('btn-tally'),
  colorBars: document.getElementById('btn-bars'),
  digitalZoom: document.getElementById('btn-dzoom'),
  focusAdjPtz: document.getElementById('btn-focus-ptz'),
};

/** @type {WebSocket|null} */
let ws = null;
let reconnectTimer = null;
let presetsBuilt = 0;
let gainBuilt = false;
let ndBuilt = false;
let wbBuilt = false;
/** Ignore select/slider events while syncing values from the camera. */
let syncingSelects = false;
/** Only allow writes after we've read camera status at least once. */
let statusLoaded = false;
/** While user is dragging paint sliders, don't overwrite from server. */
let paintDragging = false;

/** @type {ReturnType<typeof setTimeout>|null} */
let rGainTimer = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let bGainTimer = null;
const PAINT_DEBOUNCE_MS = 180;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.addEventListener('open', () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  });

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'state') applyState(msg);
    } catch {
      /* ignore */
    }
  });

  ws.addEventListener('close', () => {
    reconnectTimer = setTimeout(connect, 1500);
  });
}

function send(msg) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function feature(action, extra = {}) {
  send({ type: 'feature', action, ...extra });
}

let lastActiveId = null;

function applyState(state) {
  if (lastActiveId !== state.activeCameraId) {
    lastActiveId = state.activeCameraId;
    statusLoaded = false;
    paintDragging = false;
    syncingSelects = true;
    try {
      if (gainBuilt) gainSelect.value = '';
      if (ndBuilt) ndSelect.value = '';
      if (wbBuilt) wbModeSelect.value = '';
      rGainInput.disabled = true;
      bGainInput.disabled = true;
      rGainValue.textContent = '—';
      bGainValue.textContent = '—';
    } finally {
      syncingSelects = false;
    }
  }

  renderCameras(state.cameras, state.activeCameraId);
  renderPresets(state.presets || 6);
  renderGain(state.gainOptions || [], state.status?.gain);
  renderNd(state.ndOptions || [], state.status?.nd);
  renderWbMode(state.wbModeOptions || [], state.status?.wbMode);
  renderRbGain(state);

  panTiltInput.value = String(state.panTiltSpeed);
  zoomInput.value = String(state.zoomSpeed);
  panTiltValue.textContent = String(state.panTiltSpeed);
  zoomValue.textContent = String(state.zoomSpeed);

  const cam = state.cameras.find((c) => c.id === state.activeCameraId);
  activeCameraEl.textContent = cam
    ? `${cam.name} (${cam.baseUrl})`
    : String(state.activeCameraId);

  const c = state.controller || {};
  controllerStatus.textContent = c.connected
    ? c.id || 'connected'
    : 'not connected';

  const st = state.status || {};
  afStatus.textContent =
    st.autoFocus == null ? '—' : st.autoFocus ? 'on' : 'off';

  setToggle(toggleButtons.af, st.autoFocus);
  setToggle(toggleButtons.autoIris, st.autoIris);
  setToggle(toggleButtons.tally, st.tally);
  setToggle(toggleButtons.colorBars, st.colorBars);
  setToggle(toggleButtons.digitalZoom, st.digitalZoom);
  setToggle(toggleButtons.focusAdjPtz, st.focusAdjPtz);

  lastPts.innerHTML = `<code>${escapeHtml(state.lastPts || '#PTS5050')}</code>`;
  lastZoom.innerHTML = `<code>${escapeHtml(state.lastZoom || '#Z50')}</code>`;
  lastFocus.innerHTML = `<code>${escapeHtml(state.lastFocus || '#F50')}</code>`;

  if (state.lastError) {
    lastError.textContent = state.lastError;
    lastError.classList.add('has-error');
  } else {
    lastError.textContent = 'none';
    lastError.classList.remove('has-error');
  }

  setBar(leftBar, -(c.leftY || 0));
  setBar(rightXBar, c.rightX || 0);
  setBar(rightYBar, -(c.rightY || 0));
}

function setToggle(btn, on) {
  if (!btn) return;
  btn.classList.toggle('active', Boolean(on));
}

function renderCameras(cameras, activeId) {
  cameraButtons.replaceChildren();
  for (const cam of cameras) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = cam.name;
    btn.classList.toggle('active', cam.id === activeId);
    btn.addEventListener('click', () => {
      send({ type: 'selectCamera', id: cam.id });
    });
    cameraButtons.appendChild(btn);
  }
}

function renderPresets(count) {
  if (presetsBuilt === count) return;
  presetsBuilt = count;
  presetButtons.replaceChildren();
  for (let n = 1; n <= count; n++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = String(n);
    btn.addEventListener('click', () => feature('preset', { n }));
    presetButtons.appendChild(btn);
  }
}

function renderGain(options, current) {
  syncingSelects = true;
  try {
    if (!gainBuilt) {
      gainBuilt = true;
      gainSelect.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '—';
      placeholder.disabled = true;
      gainSelect.appendChild(placeholder);
      for (const opt of options) {
        const el = document.createElement('option');
        el.value = opt.value;
        el.textContent = opt.label;
        gainSelect.appendChild(el);
      }
      gainSelect.value = '';
    }
    if (current != null) {
      const upper = String(current).toUpperCase();
      const match = [...gainSelect.options].find(
        (o) => o.value.toUpperCase() === upper,
      );
      if (match) gainSelect.value = match.value;
      statusLoaded = true;
    }
  } finally {
    syncingSelects = false;
  }
}

function renderNd(options, current) {
  syncingSelects = true;
  try {
    if (!ndBuilt) {
      ndBuilt = true;
      ndSelect.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '—';
      placeholder.disabled = true;
      ndSelect.appendChild(placeholder);
      for (const opt of options) {
        const el = document.createElement('option');
        el.value = String(opt.value);
        el.textContent = opt.label;
        ndSelect.appendChild(el);
      }
      ndSelect.value = '';
    }
    if (current != null) {
      ndSelect.value = String(current);
      statusLoaded = true;
    }
  } finally {
    syncingSelects = false;
  }
}

function renderWbMode(options, current) {
  syncingSelects = true;
  try {
    if (!wbBuilt) {
      wbBuilt = true;
      wbModeSelect.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '—';
      placeholder.disabled = true;
      wbModeSelect.appendChild(placeholder);
      for (const opt of options) {
        const el = document.createElement('option');
        el.value = String(opt.value);
        el.textContent = opt.label;
        wbModeSelect.appendChild(el);
      }
      wbModeSelect.value = '';
    }
    if (current != null) {
      wbModeSelect.value = String(current);
      statusLoaded = true;
    }
  } finally {
    syncingSelects = false;
  }
}

function renderRbGain(state) {
  const min = state.rbGainMin ?? -150;
  const max = state.rbGainMax ?? 150;
  rGainInput.min = String(min);
  rGainInput.max = String(max);
  bGainInput.min = String(min);
  bGainInput.max = String(max);

  const st = state.status || {};
  if (paintDragging) return;

  syncingSelects = true;
  try {
    if (st.rGain != null) {
      rGainInput.disabled = false;
      rGainInput.value = String(st.rGain);
      rGainValue.textContent = formatPaint(st.rGain);
      statusLoaded = true;
    }
    if (st.bGain != null) {
      bGainInput.disabled = false;
      bGainInput.value = String(st.bGain);
      bGainValue.textContent = formatPaint(st.bGain);
      statusLoaded = true;
    }
  } finally {
    syncingSelects = false;
  }
}

function formatPaint(n) {
  const v = Number(n);
  if (v > 0) return `+${v}`;
  return String(v);
}

function setBar(el, value) {
  const v = Math.max(-1, Math.min(1, value));
  const pct = Math.abs(v) * 50;
  el.classList.toggle('neg', v < 0);
  if (v >= 0) {
    el.style.left = '50%';
    el.style.width = `${pct}%`;
  } else {
    el.style.left = `${50 - pct}%`;
    el.style.width = `${pct}%`;
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function pushSpeeds() {
  panTiltValue.textContent = panTiltInput.value;
  zoomValue.textContent = zoomInput.value;
  send({
    type: 'setSpeeds',
    panTiltSpeed: Number(panTiltInput.value),
    zoomSpeed: Number(zoomInput.value),
  });
}

/**
 * @param {HTMLInputElement} input
 * @param {HTMLElement} labelEl
 * @param {'rGain'|'bGain'} action
 * @param {'r'|'b'} which
 */
function bindPaintSlider(input, labelEl, action, which) {
  const onInput = () => {
    if (syncingSelects) return;
    paintDragging = true;
    labelEl.textContent = formatPaint(input.value);
    const prev = which === 'r' ? rGainTimer : bGainTimer;
    clearTimeout(prev);
    const t = setTimeout(() => {
      if (!statusLoaded || input.disabled) return;
      feature(action, { value: Number(input.value) });
    }, PAINT_DEBOUNCE_MS);
    if (which === 'r') rGainTimer = t;
    else bGainTimer = t;
  };
  const onEnd = () => {
    paintDragging = false;
    const prev = which === 'r' ? rGainTimer : bGainTimer;
    clearTimeout(prev);
    if (which === 'r') rGainTimer = null;
    else bGainTimer = null;
    if (!statusLoaded || input.disabled || syncingSelects) return;
    feature(action, { value: Number(input.value) });
  };
  input.addEventListener('input', onInput);
  input.addEventListener('change', onEnd);
  input.addEventListener('pointerup', () => {
    paintDragging = false;
  });
  input.addEventListener('touchend', () => {
    paintDragging = false;
  });
}

panTiltInput.addEventListener('input', pushSpeeds);
zoomInput.addEventListener('input', pushSpeeds);

document.getElementById('btn-af').addEventListener('click', () => {
  feature('toggleAutoFocus');
});
document.getElementById('btn-auto-iris').addEventListener('click', () => {
  feature('toggleAutoIris');
});
document.getElementById('btn-tally').addEventListener('click', () => {
  feature('toggleTally');
});
document.getElementById('btn-home').addEventListener('click', () => {
  feature('home');
});
document.getElementById('btn-awb').addEventListener('click', () => {
  feature('awb');
});
document.getElementById('btn-abb').addEventListener('click', () => {
  feature('abb');
});
document.getElementById('btn-bars').addEventListener('click', () => {
  feature('toggleColorBars');
});
document.getElementById('btn-dzoom').addEventListener('click', () => {
  feature('toggleDigitalZoom');
});
document.getElementById('btn-focus-ptz').addEventListener('click', () => {
  feature('toggleFocusAdjPtz');
});

function bindIrisHold(btn, dir) {
  const start = (e) => {
    e.preventDefault();
    feature('irisHold', { dir });
  };
  const stop = (e) => {
    e.preventDefault();
    feature('irisHold', { dir: null });
  };
  btn.addEventListener('mousedown', start);
  btn.addEventListener('mouseup', stop);
  btn.addEventListener('mouseleave', stop);
  btn.addEventListener('touchstart', start, { passive: false });
  btn.addEventListener('touchend', stop);
  btn.addEventListener('touchcancel', stop);
}

bindIrisHold(document.getElementById('btn-iris-close'), 'close');
bindIrisHold(document.getElementById('btn-iris-open'), 'open');

gainSelect.addEventListener('change', () => {
  if (syncingSelects || !statusLoaded || !gainSelect.value) return;
  feature('gain', { value: gainSelect.value });
});
ndSelect.addEventListener('change', () => {
  if (syncingSelects || !statusLoaded || ndSelect.value === '') return;
  feature('nd', { value: Number(ndSelect.value) });
});
wbModeSelect.addEventListener('change', () => {
  if (syncingSelects || !statusLoaded || wbModeSelect.value === '') return;
  feature('wbMode', { value: Number(wbModeSelect.value) });
});

bindPaintSlider(rGainInput, rGainValue, 'rGain', 'r');
bindPaintSlider(bGainInput, bGainValue, 'bGain', 'b');

connect();
