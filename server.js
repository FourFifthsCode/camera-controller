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
} from './lib/config.js';
import { CameraClient } from './lib/camera.js';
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
  lastError: null,
  uiDirty: true,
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
    if (cameras.some((c) => c.id === id)) {
      switchCamera(id);
    }
  } else if (msg.type === 'setSpeeds') {
    if (typeof msg.panTiltSpeed === 'number') {
      state.panTiltSpeed = clamp(msg.panTiltSpeed, 1, 49);
    }
    if (typeof msg.zoomSpeed === 'number') {
      state.zoomSpeed = clamp(msg.zoomSpeed, 1, 49);
    }
    state.uiDirty = true;
  }
}

function activeCamera() {
  return cameras.find((c) => c.id === state.activeCameraId) || cameras[0];
}

/** Non-blocking camera switch: stop previous cam, flip selection. */
function switchCamera(nextId) {
  if (nextId === state.activeCameraId) return;
  const prev = activeCamera();
  // Queue stop on the camera we're leaving, and try to dispatch immediately.
  camera.requestStop(prev.baseUrl);
  camera.pump(prev.baseUrl);
  state.activeCameraId = nextId;
  state.lastPts = '#PTS5050';
  state.lastZoom = '#Z50';
  // New cam starts stopped; remaining stop cmds flush via pumpAll().
  camera.requestStop(activeCamera().baseUrl);
  camera.pump(activeCamera().baseUrl);
  wasMoving = false;
  state.uiDirty = true;
}

function publicState() {
  return {
    cameras,
    activeCameraId: state.activeCameraId,
    panTiltSpeed: state.panTiltSpeed,
    zoomSpeed: state.zoomSpeed,
    controller: state.controller,
    lastPts: state.lastPts,
    lastZoom: state.lastZoom,
    lastError: state.lastError || camera.lastError,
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
let wasConnected = false;

/** Fast stick poll — never awaits camera IO. */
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
    const next = cameras[(idx - 1 + cameras.length) % cameras.length];
    switchCamera(next.id);
  } else if (stick.cameraSwitch === 'next') {
    const idx = cameras.findIndex((c) => c.id === state.activeCameraId);
    const next = cameras[(idx + 1) % cameras.length];
    switchCamera(next.id);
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
  const moving =
    stick.pan !== 50 || stick.tilt !== 50 || stick.zoom !== 50;

  if (!stick.connected) {
    if (wasConnected || wasMoving) {
      camera.requestStop(cam.baseUrl);
      state.lastPts = '#PTS5050';
      state.lastZoom = '#Z50';
      state.uiDirty = true;
    }
    wasMoving = false;
    wasConnected = false;
    return;
  }

  wasConnected = true;

  if (moving) {
    camera.setMotion(cam.baseUrl, {
      ptsCmd: stick.ptsCmd,
      zoomCmd: stick.zoomCmd,
    });
    wasMoving = true;
  } else if (wasMoving) {
    // Stick returned to center — prioritize hard stop.
    camera.requestStop(cam.baseUrl);
    wasMoving = false;
  }
}

/** Camera send cadence — flush every cam with pending cmds (incl. prev-cam stops). */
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
    if (cmd.startsWith('#PTS') || cmd.startsWith('#pts')) {
      state.lastPts = cmd;
    } else if (cmd.startsWith('#Z') || cmd.startsWith('#z')) {
      state.lastZoom = cmd;
    }
  }
  state.lastError = camera.lastError;
  state.uiDirty = true;
}

function uiTick() {
  if (state.uiDirty || clients.size > 0) {
    // Always refresh while clients are connected so stick bars stay live,
    // but only build/send when dirty to cut event-loop work.
    if (state.uiDirty) broadcast();
  }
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
});
