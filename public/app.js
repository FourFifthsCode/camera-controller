const cameraButtons = document.getElementById('camera-buttons');
const panTiltInput = document.getElementById('pan-tilt-speed');
const zoomInput = document.getElementById('zoom-speed');
const panTiltValue = document.getElementById('pan-tilt-value');
const zoomValue = document.getElementById('zoom-value');
const controllerStatus = document.getElementById('controller-status');
const activeCameraEl = document.getElementById('active-camera');
const lastPts = document.getElementById('last-pts');
const lastZoom = document.getElementById('last-zoom');
const lastError = document.getElementById('last-error');
const leftBar = document.getElementById('left-bar');
const rightXBar = document.getElementById('right-x-bar');
const rightYBar = document.getElementById('right-y-bar');

/** @type {WebSocket|null} */
let ws = null;
let reconnectTimer = null;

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

function applyState(state) {
  renderCameras(state.cameras, state.activeCameraId);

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

  lastPts.innerHTML = `<code>${escapeHtml(state.lastPts || '#PTS5050')}</code>`;
  lastZoom.innerHTML = `<code>${escapeHtml(state.lastZoom || '#Z50')}</code>`;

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

panTiltInput.addEventListener('input', pushSpeeds);
zoomInput.addEventListener('input', pushSpeeds);

connect();
