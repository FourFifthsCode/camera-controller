export const PORT = Number(process.env.PORT) || 3000;

export const cameras = [
  { id: 1, name: 'Cam 1', baseUrl: 'http://172.16.4.211' },
  { id: 2, name: 'Cam 2', baseUrl: 'http://172.16.4.212' },
  { id: 3, name: 'Cam 3', baseUrl: 'http://172.16.4.213' },
];

export const cameraAuth = {
  user: process.env.CAMERA_USER || '',
  pass: process.env.CAMERA_PASS || '',
};

/** Stick deadzone (0–1). */
export const DEADZONE = 0.12;

/** Trigger deadzone (0–1). */
export const TRIGGER_DEADZONE = 0.05;

/** D-pad speed nudge per press (1–49 scale). */
export const SPEED_STEP = 2;

/** Gamepad poll rate (ms). */
export const POLL_MS = 16;

/** Min gap between aw_ptz command dispatches (ms). Spec requires ≥130. */
export const COMMAND_INTERVAL_MS = 130;

/** UI WebSocket status broadcast rate (ms). */
export const UI_BROADCAST_MS = 100;

export const defaults = {
  activeCameraId: 1,
  panTiltSpeed: 30,
  zoomSpeed: 30,
};
