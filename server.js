import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PORT,
  cameras,
  defaults,
  POLL_MS,
  COMMAND_INTERVAL_MS,
  UI_BROADCAST_MS,
  SPEED_STEP,
  PRESET_COUNT,
  GAIN_OPTIONS,
  ND_OPTIONS,
} from './lib/config.js';
import { CameraClient, axisToSpeed, padSpeed } from './lib/camera.js';
import { GamepadController } from './lib/gamepad.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const state = {
  activeCameraId: defaults.activeCameraId,
  panTiltSpeed: defaults.panTiltSpeed,
  zoomSpeed: defaults.zoomSpeed,
  controller: {
    connected: false,
    id: null,
    leftX: 0,
    leftY: 0,
    rightX: 0,
    rightY: 0,
  },
  lastPts: '#PTS5050',
  lastZoom: '#Z50',
  lastFocus: '#F50',
  lastError: null,
  uiDirty: true,
  /** UI-held iris: 'open' | 'close' | null */
  irisHold: null,
};

const camera = new CameraClient();
const gamepad = new GamepadController();

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (_req, res) => {
  res.json(publicState());
});

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

/** @type {Set<import('ws').WebSocket>} */
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'state', ...publicState() }));
  refreshActiveStatus();

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      handleClientMessage(msg);
    } catch (err) {
      console.error('Bad WS message:', err.message);
    }
  });

  ws.on('close', () => clients.delete(ws));
});

function handleClientMessage(msg) {
  if (msg.type === 'selectCamera') {
    const id = Number(msg.id);
    if (cameras.some((c) => c.id === id)) switchCamera(id);
    return;
  }
  if (msg.type === 'setSpeeds') {
    if (typeof msg.panTiltSpeed === 'number') {
      state.panTiltSpeed = clamp(msg.panTiltSpeed, 1, 49);
    }
    if (typeof msg.zoomSpeed === 'number') {
      state.zoomSpeed = clamp(msg.zoomSpeed, 1, 49);
    }
    state.uiDirty = true;
    return;
  }
  if (msg.type === 'feature') {
    handleFeature(msg).catch((err) => {
      state.lastError = err.message;
      state.uiDirty = true;
    });
  }
}

async function handleFeature(msg) {
  const cam = activeCamera();
  const url = cam.baseUrl;
  switch (msg.action) {
    case 'toggleAutoFocus':
      await camera.toggleAutoFocus(url);
      break;
    case 'toggleAutoIris':
      await camera.toggleAutoIris(url);
      break;
    case 'irisHold':
      state.irisHold =
        msg.dir === 'open' || msg.dir === 'close' ? msg.dir : null;
      break;
    case 'toggleTally':
      await camera.toggleTally(url);
      break;
    case 'home':
      camera.goHome(url);
      break;
    case 'preset':
      camera.recallPreset(url, Number(msg.n) || 1);
      break;
    case 'awb':
      await camera.runAwb(url);
      break;
    case 'abb':
      await camera.runAbb(url);
      break;
    case 'gain': {
      const v = String(msg.value || '').trim();
      if (!v) return;
      await camera.setGain(url, v);
      break;
    }
    case 'nd': {
      if (msg.value === '' || msg.value == null || Number.isNaN(Number(msg.value))) {
        return;
      }
      await camera.setNd(url, Number(msg.value));
      break;
    }
    case 'toggleColorBars':
      await camera.toggleColorBars(url);
      break;
    case 'toggleDigitalZoom':
      await camera.toggleDigitalZoom(url);
      break;
    case 'toggleFocusAdjPtz':
      await camera.toggleFocusAdjPtz(url);
      break;
    default:
      break;
  }
  state.uiDirty = true;
}

function activeCamera() {
  return cameras.find((c) => c.id === state.activeCameraId) || cameras[0];
}

function switchCamera(nextId) {
  if (nextId === state.activeCameraId) return;
  const prev = activeCamera();
  // Stop only the camera we're leaving — do not touch the newly selected
  // camera's PTZ or image settings (preserve what RP150 / last op left).
  camera.requestStop(prev.baseUrl);
  camera.pump(prev.baseUrl);
  state.activeCameraId = nextId;
  state.lastPts = '#PTS5050';
  state.lastZoom = '#Z50';
  state.lastFocus = '#F50';
  state.irisHold = null;
  wasMoving = false;
  wasFocusing = false;
  state.uiDirty = true;
  refreshActiveStatus();
}

function refreshActiveStatus() {
  const url = activeCamera().baseUrl;
  camera.refreshStatus(url).then(
    () => {
      state.uiDirty = true;
    },
    () => {
      state.uiDirty = true;
    },
  );
}

function publicState() {
  const cam = activeCamera();
  return {
    cameras,
    activeCameraId: state.activeCameraId,
    panTiltSpeed: state.panTiltSpeed,
    zoomSpeed: state.zoomSpeed,
    controller: state.controller,
    lastPts: state.lastPts,
    lastZoom: state.lastZoom,
    lastFocus: state.lastFocus,
    lastError: state.lastError || camera.lastError,
    status: camera.getStatus(cam.baseUrl),
    presets: PRESET_COUNT,
    gainOptions: GAIN_OPTIONS,
    ndOptions: ND_OPTIONS,
  };
}

function broadcast() {
  const payload = JSON.stringify({ type: 'state', ...publicState() });
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(payload);
  }
  state.uiDirty = false;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

let wasMoving = false;
let wasFocusing = false;
let wasConnected = false;

function pollTick() {
  const stick = gamepad.poll({
    panTiltSpeed: state.panTiltSpeed,
    zoomSpeed: state.zoomSpeed,
  });

  const prev = state.controller;
  state.controller = {
    connected: stick.connected,
    id: stick.id,
    leftX: stick.leftX,
    leftY: stick.leftY,
    rightX: stick.rightX,
    rightY: stick.rightY,
  };

  if (
    prev.connected !== stick.connected ||
    prev.id !== stick.id ||
    Math.abs(prev.leftY - stick.leftY) > 0.02 ||
    Math.abs(prev.rightX - stick.rightX) > 0.02 ||
    Math.abs(prev.rightY - stick.rightY) > 0.02
  ) {
    state.uiDirty = true;
  }

  if (stick.cameraSwitch === 'prev') {
    const idx = cameras.findIndex((c) => c.id === state.activeCameraId);
    switchCamera(cameras[(idx - 1 + cameras.length) % cameras.length].id);
  } else if (stick.cameraSwitch === 'next') {
    const idx = cameras.findIndex((c) => c.id === state.activeCameraId);
    switchCamera(cameras[(idx + 1) % cameras.length].id);
  }

  const adj = stick.speedAdjust || { panTilt: 0, zoom: 0 };
  if (adj.panTilt) {
    state.panTiltSpeed = clamp(
      state.panTiltSpeed + adj.panTilt * SPEED_STEP,
      1,
      49,
    );
    state.uiDirty = true;
  }
  if (adj.zoom) {
    state.zoomSpeed = clamp(state.zoomSpeed + adj.zoom * SPEED_STEP, 1, 49);
    state.uiDirty = true;
  }

  const cam = activeCamera();

  if (stick.focusToggle) {
    camera.toggleAutoFocus(cam.baseUrl).then(
      () => {
        state.uiDirty = true;
      },
      (err) => {
        state.lastError = err.message;
        state.uiDirty = true;
      },
    );
  }

  if (stick.awb) {
    camera.runAwb(cam.baseUrl).catch((err) => {
      state.lastError = err.message;
      state.uiDirty = true;
    });
  }

  // Iris hold from UI
  let irisCmd;
  if (state.irisHold === 'open') {
    irisCmd = `#I${padSpeed(axisToSpeed(1, state.zoomSpeed, 0))}`;
  } else if (state.irisHold === 'close') {
    irisCmd = `#I${padSpeed(axisToSpeed(-1, state.zoomSpeed, 0))}`;
  } else {
    irisCmd = '#I50';
  }

  const moving =
    stick.pan !== 50 || stick.tilt !== 50 || stick.zoom !== 50;
  const focusing = stick.focus !== 50;
  const irising = state.irisHold != null;

  if (!stick.connected) {
    if (wasConnected || wasMoving || wasFocusing) {
      camera.requestStop(cam.baseUrl);
      state.lastPts = '#PTS5050';
      state.lastZoom = '#Z50';
      state.lastFocus = '#F50';
      state.uiDirty = true;
    }
    wasMoving = false;
    wasFocusing = false;
    wasConnected = false;
    return;
  }

  wasConnected = true;

  // Manual focus: disable AF if racking while AF on
  if (focusing) {
    const st = camera.getStatus(cam.baseUrl);
    if (st.autoFocus) {
      camera.setAutoFocus(cam.baseUrl, false);
      state.uiDirty = true;
    }
  }

  if (moving || focusing || irising) {
    camera.setMotion(cam.baseUrl, {
      ptsCmd: stick.ptsCmd,
      zoomCmd: stick.zoomCmd,
      focusCmd: stick.focusCmd,
      irisCmd,
    });
    wasMoving = moving;
    wasFocusing = focusing || irising;
  } else if (wasMoving || wasFocusing) {
    camera.requestStop(cam.baseUrl);
    wasMoving = false;
    wasFocusing = false;
  }
}

function sendTick() {
  const active = activeCamera();
  const sent = camera.pumpAll();
  if (sent.length === 0) {
    if (camera.lastError !== state.lastError) {
      state.lastError = camera.lastError;
      state.uiDirty = true;
    }
    return;
  }

  for (const { baseUrl, cmd } of sent) {
    if (baseUrl !== active.baseUrl) continue;
    const upper = cmd.toUpperCase();
    if (upper.startsWith('#PTS')) state.lastPts = cmd;
    else if (upper.startsWith('#Z')) state.lastZoom = cmd;
    else if (upper.startsWith('#F')) state.lastFocus = cmd;
  }
  state.lastError = camera.lastError;
  state.uiDirty = true;
}

function uiTick() {
  if (state.uiDirty) broadcast();
}

setInterval(pollTick, POLL_MS);
setInterval(sendTick, Math.min(20, COMMAND_INTERVAL_MS));
setInterval(uiTick, UI_BROADCAST_MS);

async function shutdown() {
  console.log('Stopping cameras…');
  await camera.stop(activeCamera().baseUrl).catch(() => {});
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  console.log(`Camera controller UI: http://localhost:${PORT}`);
  console.log(
    `Cameras: ${cameras.map((c) => `${c.name}=${c.baseUrl}`).join(', ')}`,
  );
  console.log(
    `Timing: poll=${POLL_MS}ms send≥${COMMAND_INTERVAL_MS}ms ui=${UI_BROADCAST_MS}ms`,
  );
  refreshActiveStatus();
});
