import { cameraAuth, COMMAND_INTERVAL_MS } from './config.js';

/** @typedef {'pts'|'zoom'|'focus'|'iris'} Channel */

/**
 * @typedef {object} CamSlot
 * @property {number} lastSentAt
 * @property {Record<Channel, string>} values
 * @property {Record<Channel, boolean>} dirty
 * @property {Record<Channel, boolean>} priority
 * @property {Channel|null} lastChanged
 */

/**
 * @typedef {object} CamStatus
 * @property {boolean|null} autoFocus
 * @property {boolean|null} autoIris
 * @property {boolean|null} tally
 * @property {number|null} nd
 * @property {string|null} gain
 * @property {boolean|null} colorBars
 * @property {boolean|null} digitalZoom
 * @property {boolean|null} focusAdjPtz
 * @property {number|null} wbMode control code (0/1/2/4/5/9)
 * @property {number|null} rGain display −150…+150
 * @property {number|null} bGain display −150…+150
 * @property {number|null} irisPos #I position 01–99
 */

const CHANNELS = /** @type {Channel[]} */ (['pts', 'zoom', 'focus', 'iris']);

const STOP = {
  pts: '#PTS5050',
  zoom: '#Z50',
  focus: '#F50',
  iris: '#I50',
};

/**
 * Panasonic AW-HE130 client: coalesced continuous PTZ/focus/iris + one-shot
 * aw_ptz / aw_cam features.
 */
export class CameraClient {
  constructor() {
    /** @type {Map<string, CamSlot>} */
    this._slots = new Map();
    /** @type {Map<string, CamStatus>} */
    this._status = new Map();
    this.lastError = null;
    this.lastCommand = null;
  }

  /** @param {string} baseUrl */
  _slot(baseUrl) {
    let s = this._slots.get(baseUrl);
    if (!s) {
      s = {
        lastSentAt: 0,
        values: { ...STOP },
        dirty: { pts: false, zoom: false, focus: false, iris: false },
        priority: { pts: false, zoom: false, focus: false, iris: false },
        lastChanged: null,
      };
      this._slots.set(baseUrl, s);
    }
    return s;
  }

  /** @param {string} baseUrl @returns {CamStatus} */
  getStatus(baseUrl) {
    let st = this._status.get(baseUrl);
    if (!st) {
      st = emptyStatus();
      this._status.set(baseUrl, st);
    }
    return st;
  }

  /**
   * @param {string} baseUrl
   * @param {{ ptsCmd?: string, zoomCmd?: string, focusCmd?: string, irisCmd?: string, priority?: boolean }} opts
   */
  setMotion(
    baseUrl,
    { ptsCmd, zoomCmd, focusCmd, irisCmd, priority = false } = {},
  ) {
    const s = this._slot(baseUrl);
    this._setChannel(s, 'pts', ptsCmd, priority);
    this._setChannel(s, 'zoom', zoomCmd, priority);
    this._setChannel(s, 'focus', focusCmd, priority);
    this._setChannel(s, 'iris', irisCmd, priority);
  }

  /**
   * @param {CamSlot} s
   * @param {Channel} channel
   * @param {string|undefined} cmd
   * @param {boolean} priority
   */
  _setChannel(s, channel, cmd, priority) {
    if (typeof cmd !== 'string') return;
    if (cmd !== s.values[channel] || priority) {
      s.values[channel] = cmd;
      s.dirty[channel] = true;
      s.lastChanged = channel;
      if (priority) s.priority[channel] = true;
    }
  }

  /** Hard stop PTZ + focus. Iris is positional — leave it where it is. */
  requestStop(baseUrl) {
    this.setMotion(baseUrl, {
      ptsCmd: STOP.pts,
      zoomCmd: STOP.zoom,
      focusCmd: STOP.focus,
      priority: true,
    });
  }

  /**
   * @param {string} baseUrl
   * @returns {string|null}
   */
  pump(baseUrl) {
    const s = this._slot(baseUrl);
    const anyDirty = CHANNELS.some((c) => s.dirty[c]);
    if (!anyDirty) return null;

    const now = Date.now();
    if (now - s.lastSentAt < COMMAND_INTERVAL_MS) return null;

    /** @type {Channel|null} */
    let kind = null;
    for (const c of CHANNELS) {
      if (s.priority[c] && s.dirty[c]) {
        kind = c;
        break;
      }
    }
    if (!kind && s.lastChanged && s.dirty[s.lastChanged]) {
      kind = s.lastChanged;
    }
    if (!kind) {
      for (const c of CHANNELS) {
        if (s.dirty[c]) {
          kind = c;
          break;
        }
      }
    }
    if (!kind) return null;

    const cmd = s.values[kind];
    s.dirty[kind] = false;
    s.priority[kind] = false;
    this._dispatchPtz(baseUrl, cmd, false);
    return cmd;
  }

  /** @returns {{ baseUrl: string, cmd: string }[]} */
  pumpAll() {
    /** @type {{ baseUrl: string, cmd: string }[]} */
    const sent = [];
    for (const baseUrl of this._slots.keys()) {
      const cmd = this.pump(baseUrl);
      if (cmd) sent.push({ baseUrl, cmd });
    }
    return sent;
  }

  /**
   * Fire-and-forget aw_ptz. When waitResponse=false uses res=0.
   * @param {string} baseUrl
   * @param {string} cmd
   * @param {boolean} [waitResponse]
   */
  _dispatchPtz(baseUrl, cmd, waitResponse = false) {
    const s = this._slot(baseUrl);
    s.lastSentAt = Date.now();

    const url = new URL('/cgi-bin/aw_ptz', baseUrl);
    url.searchParams.set('cmd', cmd);
    url.searchParams.set('res', waitResponse ? '1' : '0');

    this.lastCommand = { baseUrl, cmd, ok: true, pending: true };
    this._fetch(url)
      .then(async (res) => {
        const body = waitResponse ? await res.text() : '';
        if (!waitResponse) await res.arrayBuffer().catch(() => {});
        this.lastCommand = {
          baseUrl,
          cmd,
          ok: res.ok,
          status: res.status,
          body,
        };
        if (!res.ok) {
          this.lastError = `HTTP ${res.status} for ${cmd} @ ${baseUrl}`;
        } else {
          this.lastError = null;
        }
        return body;
      })
      .catch((err) => {
        this.lastCommand = { baseUrl, cmd, ok: false, error: err.message };
        this.lastError = err.message;
      });
  }

  /**
   * Rate-limited one-shot aw_ptz (res=0) that respects spacing.
   * @param {string} baseUrl
   * @param {string} cmd
   */
  sendPtz(baseUrl, cmd) {
    const s = this._slot(baseUrl);
    const now = Date.now();
    const wait = Math.max(0, COMMAND_INTERVAL_MS - (now - s.lastSentAt));
    setTimeout(() => this._dispatchPtz(baseUrl, cmd, false), wait);
  }

  /**
   * One-shot aw_cam command.
   * @param {string} baseUrl
   * @param {string} cmd
   * @param {{ res?: '0'|'1' }} [opts]
   * @returns {Promise<string>}
   */
  async sendCam(baseUrl, cmd, { res = '1' } = {}) {
    const s = this._slot(baseUrl);
    const now = Date.now();
    const wait = Math.max(0, COMMAND_INTERVAL_MS - (now - s.lastSentAt));
    if (wait > 0) await sleep(wait);
    s.lastSentAt = Date.now();

    const url = new URL('/cgi-bin/aw_cam', baseUrl);
    url.searchParams.set('cmd', cmd);
    url.searchParams.set('res', res);

    this.lastCommand = { baseUrl, cmd, ok: true, pending: true };
    try {
      const response = await this._fetch(url);
      const body = await response.text();
      this.lastCommand = {
        baseUrl,
        cmd,
        ok: response.ok,
        status: response.status,
        body,
      };
      if (!response.ok) {
        this.lastError = `HTTP ${response.status} for ${cmd} @ ${baseUrl}`;
        throw new Error(this.lastError);
      }
      this.lastError = null;
      return body;
    } catch (err) {
      this.lastCommand = { baseUrl, cmd, ok: false, error: err.message };
      this.lastError = err.message;
      throw err;
    }
  }

  /**
   * Query aw_ptz with res=1 and return body text.
   * @param {string} baseUrl
   * @param {string} cmd
   */
  async queryPtz(baseUrl, cmd) {
    const s = this._slot(baseUrl);
    const now = Date.now();
    const wait = Math.max(0, COMMAND_INTERVAL_MS - (now - s.lastSentAt));
    if (wait > 0) await sleep(wait);
    s.lastSentAt = Date.now();

    const url = new URL('/cgi-bin/aw_ptz', baseUrl);
    url.searchParams.set('cmd', cmd);
    url.searchParams.set('res', '1');

    const response = await this._fetch(url);
    const body = (await response.text()).trim();
    if (!response.ok) {
      this.lastError = `HTTP ${response.status} for ${cmd} @ ${baseUrl}`;
      throw new Error(this.lastError);
    }
    this.lastError = null;
    return body;
  }

  /** @param {URL} url */
  _fetch(url) {
    const headers = {};
    if (cameraAuth.user) {
      const token = Buffer.from(
        `${cameraAuth.user}:${cameraAuth.pass}`,
      ).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }
    return fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(3000),
    });
  }

  // --- Feature helpers ---

  async setAutoFocus(baseUrl, on) {
    this.sendPtz(baseUrl, on ? '#D11' : '#D10');
    this.getStatus(baseUrl).autoFocus = on;
  }

  async toggleAutoFocus(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.autoFocus;
    if (current == null) {
      try {
        const body = await this.queryPtz(baseUrl, '#D1');
        current = /d1\s*1/i.test(body);
      } catch {
        current = true;
      }
    }
    const next = !current;
    await this.setAutoFocus(baseUrl, next);
    return next;
  }

  async setAutoIris(baseUrl, on) {
    this.sendPtz(baseUrl, on ? '#D31' : '#D30');
    this.getStatus(baseUrl).autoIris = on;
  }

  /**
   * Step manual iris toward open/close. `#I` is position, so we send a new
   * 01–99 target rather than a speed code.
   * @param {string} baseUrl
   * @param {'open'|'close'} dir
   * @param {number} speed 1–49
   * @returns {string} `#Ixx` command
   */
  nudgeIris(baseUrl, dir, speed) {
    const st = this.getStatus(baseUrl);
    const step = Math.max(1, Math.round(Math.max(1, Math.min(49, speed)) / 8));
    let pos = st.irisPos == null ? 50 : st.irisPos;
    if (dir === 'open') pos = Math.min(99, pos + step);
    else pos = Math.max(1, pos - step);
    st.irisPos = pos;
    return `#I${padSpeed(pos)}`;
  }

  async toggleAutoIris(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.autoIris;
    if (current == null) {
      try {
        const body = await this.queryPtz(baseUrl, '#D3');
        current = /d3\s*1/i.test(body);
      } catch {
        current = true;
      }
    }
    const next = !current;
    await this.setAutoIris(baseUrl, next);
    return next;
  }

  async setTally(baseUrl, on) {
    this.sendPtz(baseUrl, on ? '#DA1' : '#DA0');
    this.getStatus(baseUrl).tally = on;
  }

  async toggleTally(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.tally;
    if (current == null) {
      try {
        const body = await this.queryPtz(baseUrl, '#DA');
        current = /dA\s*1/i.test(body);
      } catch {
        current = false;
      }
    }
    const next = !current;
    await this.setTally(baseUrl, next);
    return next;
  }

  goHome(baseUrl) {
    this.sendPtz(baseUrl, '#APC80008000');
  }

  recallPreset(baseUrl, n) {
    const idx = Math.max(0, Math.min(99, n - 1));
    this.sendPtz(baseUrl, `#R${String(idx).padStart(2, '0')}`);
  }

  savePreset(baseUrl, n) {
    const idx = Math.max(0, Math.min(99, n - 1));
    this.sendPtz(baseUrl, `#M${String(idx).padStart(2, '0')}`);
  }

  async runAwb(baseUrl) {
    await this.sendCam(baseUrl, 'OWS', { res: '0' }).catch(() => {});
    // AWB OK clears R/B gain toward zero — refresh paint after a short delay.
    setTimeout(() => {
      this.refreshRbGain(baseUrl)
        .then(() => {})
        .catch(() => {});
    }, 800);
  }

  async runAbb(baseUrl) {
    await this.sendCam(baseUrl, 'OAS', { res: '0' }).catch(() => {});
  }

  /**
   * @param {string} baseUrl
   * @param {number} controlValue OAW control code
   */
  async setWbMode(baseUrl, controlValue) {
    const n = Number(controlValue);
    await this.sendCam(baseUrl, `OAW:${n}`);
    this.getStatus(baseUrl).wbMode = n;
  }

  /**
   * @param {string} baseUrl
   * @param {number} display −150…+150
   */
  async setRGain(baseUrl, display) {
    const d = clampRbGain(display);
    await this.sendCam(baseUrl, `ORI:${encodeRbGain(d)}`);
    this.getStatus(baseUrl).rGain = d;
  }

  /**
   * @param {string} baseUrl
   * @param {number} display −150…+150
   */
  async setBGain(baseUrl, display) {
    const d = clampRbGain(display);
    await this.sendCam(baseUrl, `OBI:${encodeRbGain(d)}`);
    this.getStatus(baseUrl).bGain = d;
  }

  async refreshRbGain(baseUrl) {
    const st = this.getStatus(baseUrl);
    try {
      const rb = await this.sendCam(baseUrl, 'QRI');
      const m = rb.match(/ORI:([0-9A-Fa-f]+)/i);
      if (m) st.rGain = decodeRbGain(m[1]);
    } catch {
      /* ignore */
    }
    try {
      const bb = await this.sendCam(baseUrl, 'QBI');
      const m = bb.match(/OBI:([0-9A-Fa-f]+)/i);
      if (m) st.bGain = decodeRbGain(m[1]);
    } catch {
      /* ignore */
    }
    return st;
  }

  async setGain(baseUrl, hex) {
    await this.sendCam(baseUrl, `OGU:${hex}`);
    this.getStatus(baseUrl).gain = hex.toUpperCase();
  }

  async setNd(baseUrl, value) {
    const v = Math.max(0, Math.min(3, Number(value)));
    await this.sendCam(baseUrl, `OFT:${v}`);
    this.getStatus(baseUrl).nd = v;
  }

  async setColorBars(baseUrl, on) {
    await this.sendCam(baseUrl, `DCB:${on ? 1 : 0}`);
    this.getStatus(baseUrl).colorBars = on;
  }

  async toggleColorBars(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.colorBars;
    if (current == null) {
      try {
        const body = await this.sendCam(baseUrl, 'QBR');
        current = /:1\b/.test(body) || /DCB:1/i.test(body);
        st.colorBars = current;
      } catch {
        current = false;
      }
    }
    const next = !current;
    await this.setColorBars(baseUrl, next);
    return next;
  }

  async setDigitalZoom(baseUrl, on) {
    await this.sendCam(baseUrl, `OSE:70:${on ? 1 : 0}`);
    this.getStatus(baseUrl).digitalZoom = on;
  }

  async toggleDigitalZoom(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.digitalZoom;
    if (current == null) {
      try {
        const body = await this.sendCam(baseUrl, 'QSE:70');
        current = /OSE:70:1/i.test(body);
        st.digitalZoom = current;
      } catch {
        current = false;
      }
    }
    const next = !current;
    await this.setDigitalZoom(baseUrl, next);
    return next;
  }

  async setFocusAdjPtz(baseUrl, on) {
    await this.sendCam(baseUrl, `OAZ:${on ? 1 : 0}`);
    this.getStatus(baseUrl).focusAdjPtz = on;
  }

  async toggleFocusAdjPtz(baseUrl) {
    const st = this.getStatus(baseUrl);
    let current = st.focusAdjPtz;
    if (current == null) {
      try {
        const body = await this.sendCam(baseUrl, 'QAZ');
        current = /OAZ:1/i.test(body);
        st.focusAdjPtz = current;
      } catch {
        current = false;
      }
    }
    const next = !current;
    await this.setFocusAdjPtz(baseUrl, next);
    return next;
  }

  /** Best-effort status refresh for UI. */
  async refreshStatus(baseUrl) {
    const st = this.getStatus(baseUrl);
    const tasks = [
      this.queryPtz(baseUrl, '#D1')
        .then((b) => {
          st.autoFocus = /d1\s*1/i.test(b);
        })
        .catch(() => {}),
      this.queryPtz(baseUrl, '#D3')
        .then((b) => {
          st.autoIris = /d3\s*1/i.test(b);
        })
        .catch(() => {}),
      this.queryPtz(baseUrl, '#GI')
        .then((b) => {
          const m = b.match(/gi\s*([0-9A-Fa-f]{3})\s*([01])?/i);
          if (!m) return;
          st.irisPos = axiToIrisPos(m[1]);
          if (m[2] != null) st.autoIris = m[2] === '1';
        })
        .catch(() => {}),
      this.queryPtz(baseUrl, '#DA')
        .then((b) => {
          st.tally = /dA\s*1/i.test(b);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QFT')
        .then((b) => {
          const m = b.match(/OFT:(\d)/i);
          if (m) st.nd = Number(m[1]);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QGU')
        .then((b) => {
          const m = b.match(/OGU:([0-9A-Fa-f]+)/i);
          if (m) st.gain = m[1].toUpperCase();
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QBR')
        .then((b) => {
          st.colorBars = /:1\b/.test(b) || /DCB:1/i.test(b);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QSE:70')
        .then((b) => {
          st.digitalZoom = /OSE:70:1/i.test(b);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QAZ')
        .then((b) => {
          st.focusAdjPtz = /OAZ:1/i.test(b);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QAW')
        .then((b) => {
          const m = b.match(/OAW:(\d+)/i);
          if (m) st.wbMode = mapWbQueryToControl(Number(m[1]));
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QRI')
        .then((b) => {
          const m = b.match(/ORI:([0-9A-Fa-f]+)/i);
          if (m) st.rGain = decodeRbGain(m[1]);
        })
        .catch(() => {}),
      this.sendCam(baseUrl, 'QBI')
        .then((b) => {
          const m = b.match(/OBI:([0-9A-Fa-f]+)/i);
          if (m) st.bGain = decodeRbGain(m[1]);
        })
        .catch(() => {}),
    ];
    // Run sequentially-ish via shared rate limit inside each call;
    // kicking them in parallel still self-serializes on lastSentAt waits.
    await Promise.all(tasks);
    return st;
  }

  async stop(baseUrl) {
    this.requestStop(baseUrl);
    const deadline = Date.now() + COMMAND_INTERVAL_MS * 6 + 500;
    while (Date.now() < deadline) {
      const s = this._slot(baseUrl);
      if (!CHANNELS.some((c) => s.dirty[c])) break;
      this.pump(baseUrl);
      await sleep(Math.min(20, COMMAND_INTERVAL_MS));
    }
  }
}

function emptyStatus() {
  return {
    autoFocus: null,
    autoIris: null,
    tally: null,
    nd: null,
    gain: null,
    colorBars: null,
    digitalZoom: null,
    focusAdjPtz: null,
    wbMode: null,
    rGain: null,
    bGain: null,
    irisPos: null,
  };
}

/** Map #GI / #AXI hex 555h–FFFh onto #I position 01–99. */
function axiToIrisPos(hex) {
  const v = parseInt(String(hex), 16);
  if (Number.isNaN(v)) return 50;
  const t = (v - 0x555) / (0xfff - 0x555);
  return Math.max(1, Math.min(99, Math.round(1 + t * 98)));
}

/** HE130 query codes for AWB A/B differ from control codes. */
export function mapWbQueryToControl(queryCode) {
  const n = Number(queryCode);
  if (n === 2) return 1; // AWB A
  if (n === 3) return 2; // AWB B
  return n;
}

export function encodeRbGain(display) {
  const d = clampRbGain(display);
  return (d + 0x96).toString(16).padStart(3, '0').toUpperCase();
}

export function decodeRbGain(hex) {
  return clampRbGain(parseInt(String(hex), 16) - 0x96);
}

function clampRbGain(n) {
  const v = Math.round(Number(n));
  if (Number.isNaN(v)) return 0;
  return Math.max(-150, Math.min(150, v));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Map stick axis (-1..1) to Panasonic speed code 01–99 (50 = stop).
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
