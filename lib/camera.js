import { cameraAuth, COMMAND_INTERVAL_MS } from './config.js';

/**
 * @typedef {object} CamSlot
 * @property {number} lastSentAt
 * @property {string} pts
 * @property {string} zoom
 * @property {boolean} ptsDirty
 * @property {boolean} zoomDirty
 * @property {boolean} ptsPriority
 * @property {boolean} zoomPriority
 * @property {'pts'|'zoom'|null} lastChanged
 */

/**
 * Panasonic AW-HE130 aw_ptz client: latest-wins coalescing, dispatch-timed
 * spacing, res=0 fire-and-forget (no RTT on the hot path).
 */
export class CameraClient {
  constructor() {
    /** @type {Map<string, CamSlot>} */
    this._slots = new Map();
    this.lastError = null;
    this.lastCommand = null;
  }

  /** @param {string} baseUrl */
  _slot(baseUrl) {
    let s = this._slots.get(baseUrl);
    if (!s) {
      s = {
        lastSentAt: 0,
        pts: '#PTS5050',
        zoom: '#Z50',
        ptsDirty: false,
        zoomDirty: false,
        ptsPriority: false,
        zoomPriority: false,
        lastChanged: null,
      };
      this._slots.set(baseUrl, s);
    }
    return s;
  }

  /**
   * Update desired continuous commands. Newer values replace older ones;
   * nothing is queued behind stale stick samples.
   *
   * @param {string} baseUrl
   * @param {{ ptsCmd?: string, zoomCmd?: string, priority?: boolean }} opts
   */
  setMotion(baseUrl, { ptsCmd, zoomCmd, priority = false } = {}) {
    const s = this._slot(baseUrl);

    if (typeof ptsCmd === 'string' && ptsCmd !== s.pts) {
      s.pts = ptsCmd;
      s.ptsDirty = true;
      s.lastChanged = 'pts';
      if (priority) s.ptsPriority = true;
    } else if (priority && typeof ptsCmd === 'string') {
      s.pts = ptsCmd;
      s.ptsDirty = true;
      s.ptsPriority = true;
    }

    if (typeof zoomCmd === 'string' && zoomCmd !== s.zoom) {
      s.zoom = zoomCmd;
      s.zoomDirty = true;
      s.lastChanged = 'zoom';
      if (priority) s.zoomPriority = true;
    } else if (priority && typeof zoomCmd === 'string') {
      s.zoom = zoomCmd;
      s.zoomDirty = true;
      s.zoomPriority = true;
    }
  }

  /** Mark hard stop for both axes (high priority). */
  requestStop(baseUrl) {
    this.setMotion(baseUrl, {
      ptsCmd: '#PTS5050',
      zoomCmd: '#Z50',
      priority: true,
    });
  }

  /**
   * Dispatch at most one pending command if spacing allows.
   * Prefer stop priority, then most recently changed axis.
   * @returns {string|null} command sent, or null
   */
  pump(baseUrl) {
    const s = this._slot(baseUrl);
    if (!s.ptsDirty && !s.zoomDirty) return null;

    const now = Date.now();
    if (now - s.lastSentAt < COMMAND_INTERVAL_MS) return null;

    let kind = null;
    if (s.ptsPriority && s.ptsDirty) kind = 'pts';
    else if (s.zoomPriority && s.zoomDirty) kind = 'zoom';
    else if (s.lastChanged === 'pts' && s.ptsDirty) kind = 'pts';
    else if (s.lastChanged === 'zoom' && s.zoomDirty) kind = 'zoom';
    else if (s.ptsDirty) kind = 'pts';
    else if (s.zoomDirty) kind = 'zoom';

    if (!kind) return null;

    const cmd = kind === 'pts' ? s.pts : s.zoom;
    if (kind === 'pts') {
      s.ptsDirty = false;
      s.ptsPriority = false;
    } else {
      s.zoomDirty = false;
      s.zoomPriority = false;
    }

    this._dispatch(baseUrl, cmd);
    return cmd;
  }

  /**
   * Flush pending commands for every camera that has dirty state.
   * Needed so a previous camera's stop still sends after a switch.
   * @returns {{ baseUrl: string, cmd: string }[]}
   */
  pumpAll() {
    /** @type {{ baseUrl: string, cmd: string }[]} */
    const sent = [];
    for (const baseUrl of this._slots.keys()) {
      const cmd = this.pump(baseUrl);
      if (cmd) sent.push({ baseUrl, cmd });
    }
    return sent;
  }

  /** Whether this camera still has unsent commands. */
  hasPending(baseUrl) {
    const s = this._slots.get(baseUrl);
    return Boolean(s && (s.ptsDirty || s.zoomDirty));
  }

  /**
   * Fire-and-forget aw_ptz with res=0. Spacing clock starts at dispatch.
   * @param {string} baseUrl
   * @param {string} cmd
   */
  _dispatch(baseUrl, cmd) {
    const s = this._slot(baseUrl);
    s.lastSentAt = Date.now();

    const url = new URL('/cgi-bin/aw_ptz', baseUrl);
    url.searchParams.set('cmd', cmd);
    url.searchParams.set('res', '0');

    const headers = {};
    if (cameraAuth.user) {
      const token = Buffer.from(
        `${cameraAuth.user}:${cameraAuth.pass}`,
      ).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }

    this.lastCommand = { baseUrl, cmd, ok: true, pending: true };

    fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(2000),
    })
      .then((res) => {
        this.lastCommand = {
          baseUrl,
          cmd,
          ok: res.ok,
          status: res.status,
        };
        if (!res.ok) {
          this.lastError = `HTTP ${res.status} for ${cmd} @ ${baseUrl}`;
        } else {
          this.lastError = null;
        }
        // Drain body so the socket can be reused; ignore contents (res=0).
        return res.arrayBuffer().catch(() => {});
      })
      .catch((err) => {
        this.lastCommand = { baseUrl, cmd, ok: false, error: err.message };
        this.lastError = err.message;
      });
  }

  /**
   * Blocking stop for shutdown / rare sync paths. Still respects spacing.
   * @param {string} baseUrl
   */
  async stop(baseUrl) {
    this.requestStop(baseUrl);
    const deadline = Date.now() + COMMAND_INTERVAL_MS * 4 + 500;
    while (Date.now() < deadline) {
      const s = this._slot(baseUrl);
      if (!s.ptsDirty && !s.zoomDirty) break;
      this.pump(baseUrl);
      await sleep(Math.min(20, COMMAND_INTERVAL_MS));
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Map stick axis (-1..1) to Panasonic speed code 01–99 (50 = stop).
 * Positive axis → 51–99, negative → 49–01.
 *
 * @param {number} axis
 * @param {number} maxSpeed 1–49
 * @param {number} deadzone
 */
export function axisToSpeed(axis, maxSpeed, deadzone) {
  const capped = Math.max(1, Math.min(49, Math.round(maxSpeed)));
  if (Math.abs(axis) < deadzone) return 50;

  const sign = axis > 0 ? 1 : -1;
  const mag = (Math.abs(axis) - deadzone) / (1 - deadzone);
  const steps = Math.max(1, Math.round(mag * capped));
  const code = 50 + sign * steps;
  return Math.max(1, Math.min(99, code));
}

/** Pad speed integer to two digits. */
export function padSpeed(n) {
  return String(n).padStart(2, '0');
}
