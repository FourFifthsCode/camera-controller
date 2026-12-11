import { closeSync, dupSync, dup2Sync, openSync } from 'node:fs';
import { DEADZONE, TRIGGER_DEADZONE } from './config.js';
import { axisToSpeed, padSpeed } from './camera.js';
import { installNavigatorShim } from 'gamepad-node';

/**
 * @kmamal/sdl fprintf's leftover SDL_GetError() text after successful
 * GameControllerOpen/AddMapping ("Unexpected controller element crc").
 * Harmless — SDL 2 doesn't use the crc metadata field. Mute stderr only
 * around init (native code bypasses process.stderr).
 */
function withSilentStderr(fn) {
  const devNull = openSync('/dev/null', 'w');
  const saved = dupSync(2);
  try {
    dup2Sync(devNull, 2);
    return fn();
  } finally {
    dup2Sync(saved, 2);
    closeSync(saved);
    closeSync(devNull);
  }
}

/** Standard mapping: LB=4, RB=5, LT=6, RT=7, D-pad 12–15. */
const BTN = {
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  DPAD_UP: 12,
  DPAD_DOWN: 13,
  DPAD_LEFT: 14,
  DPAD_RIGHT: 15,
};

/**
 * @typedef {object} StickState
 * @property {boolean} connected
 * @property {string|null} id
 * @property {number} leftX
 * @property {number} leftY
 * @property {number} rightX
 * @property {number} rightY
 * @property {number} leftTrigger
 * @property {number} rightTrigger
 * @property {number} pan
 * @property {number} tilt
 * @property {number} zoom
 * @property {string} ptsCmd
 * @property {string} zoomCmd
 * @property {'prev'|'next'|null} cameraSwitch
 * @property {{ panTilt: number, zoom: number }} speedAdjust
 */

export class GamepadController {
  constructor() {
    this.manager = withSilentStderr(() => installNavigatorShim());
    this.connected = false;
    this.gamepadId = null;
    /** @type {Record<number, boolean>} */
    this._prevButtons = {};

    this.manager.on('gamepadconnected', (event) => {
      this.connected = true;
      this.gamepadId = event.gamepad.id;
      console.log(`Gamepad connected: ${event.gamepad.id}`);
    });

    this.manager.on('gamepaddisconnected', (event) => {
      console.log(`Gamepad disconnected: ${event.gamepad.id}`);
      const pads = navigator.getGamepads().filter(Boolean);
      if (pads.length === 0) {
        this.connected = false;
        this.gamepadId = null;
      } else {
        this.gamepadId = pads[0].id;
      }
    });
  }

  /**
   * @param {{ panTiltSpeed: number, zoomSpeed: number }} speeds
   * @returns {StickState}
   */
  poll(speeds) {
    const pads = navigator.getGamepads().filter(Boolean);
    const pad = pads[0] || null;

    if (!pad) {
      this.connected = false;
      this.gamepadId = null;
      return emptyState();
    }

    this.connected = true;
    this.gamepadId = pad.id;

    const leftX = pad.axes[0] ?? 0;
    const leftY = pad.axes[1] ?? 0;
    const rightX = pad.axes[2] ?? 0;
    const rightY = pad.axes[3] ?? 0;
    const leftTrigger = triggerValue(pad, BTN.LT);
    const rightTrigger = triggerValue(pad, BTN.RT);

    // Right stick: pan (X), tilt (Y inverted so up = tilt up = higher code)
    const pan = axisToSpeed(rightX, speeds.panTiltSpeed, DEADZONE);
    const tilt = axisToSpeed(-rightY, speeds.panTiltSpeed, DEADZONE);

    // Left stick Y + triggers share zoom (stronger deflection wins)
    const stickZoom = axisToSpeed(-leftY, speeds.zoomSpeed, DEADZONE);
    // RT = tele (positive), LT = wide (negative)
    const triggerZoom = axisToSpeed(
      rightTrigger - leftTrigger,
      speeds.zoomSpeed,
      TRIGGER_DEADZONE,
    );
    const zoom =
      Math.abs(stickZoom - 50) >= Math.abs(triggerZoom - 50)
        ? stickZoom
        : triggerZoom;

    const ptsCmd = `#PTS${padSpeed(pan)}${padSpeed(tilt)}`;
    const zoomCmd = `#Z${padSpeed(zoom)}`;

    const edges = this._edgeButtons(pad);

    return {
      connected: true,
      id: pad.id,
      leftX,
      leftY,
      rightX,
      rightY,
      leftTrigger,
      rightTrigger,
      pan,
      tilt,
      zoom,
      ptsCmd,
      zoomCmd,
      cameraSwitch: edges.cameraSwitch,
      speedAdjust: edges.speedAdjust,
    };
  }

  /**
   * Rising-edge: LB/RB = camera, D-pad = speed nudges.
   * @returns {{ cameraSwitch: 'prev'|'next'|null, speedAdjust: { panTilt: number, zoom: number } }}
   */
  _edgeButtons(pad) {
    const edge = (i) => {
      const now = Boolean(pad.buttons[i]?.pressed);
      const was = this._prevButtons[i] || false;
      this._prevButtons[i] = now;
      return now && !was;
    };

    const lb = edge(BTN.LB);
    const rb = edge(BTN.RB);
    const up = edge(BTN.DPAD_UP);
    const down = edge(BTN.DPAD_DOWN);
    const left = edge(BTN.DPAD_LEFT);
    const right = edge(BTN.DPAD_RIGHT);

    let cameraSwitch = null;
    if (lb) cameraSwitch = 'prev';
    else if (rb) cameraSwitch = 'next';

    let panTilt = 0;
    let zoom = 0;
    if (left) panTilt = -1;
    else if (right) panTilt = 1;
    if (up) zoom = 1;
    else if (down) zoom = -1;

    return {
      cameraSwitch,
      speedAdjust: { panTilt, zoom },
    };
  }
}

/** Analog trigger 0–1 (falls back to digital pressed). */
function triggerValue(pad, index) {
  const btn = pad.buttons[index];
  if (!btn) return 0;
  if (typeof btn.value === 'number') return Math.max(0, Math.min(1, btn.value));
  return btn.pressed ? 1 : 0;
}

function emptyState() {
  return {
    connected: false,
    id: null,
    leftX: 0,
    leftY: 0,
    rightX: 0,
    rightY: 0,
    leftTrigger: 0,
    rightTrigger: 0,
    pan: 50,
    tilt: 50,
    zoom: 50,
    ptsCmd: '#PTS5050',
    zoomCmd: '#Z50',
    cameraSwitch: null,
    speedAdjust: { panTilt: 0, zoom: 0 },
  };
}
