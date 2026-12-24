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

/** Min gap between camera command dispatches (ms). Spec requires ≥130. */
export const COMMAND_INTERVAL_MS = 130;

/** UI WebSocket status broadcast rate (ms). */
export const UI_BROADCAST_MS = 100;

/** Preset recall buttons in the UI (1-based). */
export const PRESET_COUNT = 6;

/** HE130 gain options: OGU hex → label. */
export const GAIN_OPTIONS = [
  { value: '80', label: 'Auto' },
  { value: '08', label: '0 dB' },
  { value: '0B', label: '3 dB' },
  { value: '0E', label: '6 dB' },
  { value: '11', label: '9 dB' },
  { value: '14', label: '12 dB' },
  { value: '17', label: '15 dB' },
  { value: '1A', label: '18 dB' },
  { value: '20', label: '24 dB' },
  { value: '26', label: '30 dB' },
  { value: '2C', label: '36 dB' },
];

/** HE130 ND filter: OFT value → label. */
export const ND_OPTIONS = [
  { value: 0, label: 'Through' },
  { value: 1, label: '1/4' },
  { value: 2, label: '1/16' },
  { value: 3, label: '1/64' },
];

/**
 * HE130 AWB mode (OAW). `value` is the control code to send.
 * Query responses use different codes for A/B — see mapWbQueryToControl.
 */
export const WB_MODE_OPTIONS = [
  { value: 0, label: 'ATW' },
  { value: 1, label: 'AWB A' },
  { value: 2, label: 'AWB B' },
  { value: 4, label: '3200K' },
  { value: 5, label: '5600K' },
  { value: 9, label: 'VAR' },
];

/** R/B paint gain display range (ORI/OBI). */
export const RB_GAIN_MIN = -150;
export const RB_GAIN_MAX = 150;

export const defaults = {
  activeCameraId: 1,
  panTiltSpeed: 30,
  zoomSpeed: 30,
};
