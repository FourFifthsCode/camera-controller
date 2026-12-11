import { installNavigatorShim } from 'gamepad-node';
import { DEADZONE } from './config.js';
import { axisToSpeed, padSpeed } from './camera.js';

/** Standard mapping: LB=4, RB=5, D-pad 12–15. */
const BTN = {
  LB: 4,
  RB: 5,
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
 * @property {number} pan
 * @property {number} tilt
 * @property {number} zoom
 * @property {string} ptsCmd
 * @property {string} zoomCmd
 * @property {'prev'|'next'|null} cameraSwitch
 */

export class GamepadController {
  constructor() {
    this.manager = installNavigatorShim();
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

    // Right stick: pan (X), tilt (Y inverted so up = tilt up = higher code)
    const pan = axisToSpeed(rightX, speeds.panTiltSpeed, DEADZONE);
    const tilt = axisToSpeed(-rightY, speeds.panTiltSpeed, DEADZONE);
    // Left stick Y: up = tele (positive after invert), down = wide
    const zoom = axisToSpeed(-leftY, speeds.zoomSpeed, DEADZONE);

    const ptsCmd = `#PTS${padSpeed(pan)}${padSpeed(tilt)}`;
    const zoomCmd = `#Z${padSpeed(zoom)}`;

    const cameraSwitch = this._edgeCameraSwitch(pad);

    return {
      connected: true,
      id: pad.id,
      leftX,
      leftY,
      rightX,
      rightY,
      pan,
      tilt,
      zoom,
      ptsCmd,
      zoomCmd,
      cameraSwitch,
    };
  }

  /** Rising-edge detect for LB/RB (and D-pad L/R) camera switch. */
  _edgeCameraSwitch(pad) {
    const pressed = (i) => Boolean(pad.buttons[i]?.pressed);
    const edge = (i) => {
      const now = pressed(i);
      const was = this._prevButtons[i] || false;
      this._prevButtons[i] = now;
      return now && !was;
    };

    // Update all watched buttons even if unused this frame
    const lb = edge(BTN.LB);
    const rb = edge(BTN.RB);
    const left = edge(BTN.DPAD_LEFT);
    const right = edge(BTN.DPAD_RIGHT);
    // Keep other dpad tracked so release doesn't false-trigger later
    edge(BTN.DPAD_UP);
    edge(BTN.DPAD_DOWN);

    if (lb || left) return 'prev';
    if (rb || right) return 'next';
    return null;
  }
}

function emptyState() {
  return {
    connected: false,
    id: null,
    leftX: 0,
    leftY: 0,
    rightX: 0,
    rightY: 0,
    pan: 50,
    tilt: 50,
    zoom: 50,
    ptsCmd: '#PTS5050',
    zoomCmd: '#Z50',
    cameraSwitch: null,
  };
}
