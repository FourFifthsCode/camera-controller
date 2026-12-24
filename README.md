# Camera Controller

Control Panasonic **AW-HE130K** PTZ cameras with a Bluetooth Xbox controller.

## Controller map

- **Left stick** — zoom (up = tele, down = wide)
- **LT / RT** — zoom out / zoom in (combined with left stick; stronger wins)
- **Right stick** — pan (X) and tilt (Y)
- **LB / RB** — previous / next camera
- **X** — toggle auto focus
- **A / Y** — hold to focus near / far (turns AF off if needed)
- **B** — one-shot auto white balance (AWB)
- **D-pad left / right** — decrease / increase pan–tilt speed
- **D-pad up / down** — increase / decrease zoom (also focus/iris) speed

UI speed sliders and D-pad scale how far sticks/triggers push into the camera’s 01–99 speed range.

## UI features (active camera)

**High:** auto focus, auto iris, iris open/close (hold), presets 1–6, tally, home  
**Medium:** AWB, ABB, WB mode (ATW / AWB A/B / 3200K / 5600K / VAR), R/B gain paint (−150…+150), gain, ND filter, color bars, digital zoom, focus adjust with PTZ

No video preview — use your existing preview tool alongside this app.

## Cameras

| Name  | Address              |
|-------|----------------------|
| Cam 1 | http://172.16.4.211  |
| Cam 2 | http://172.16.4.212  |
| Cam 3 | http://172.16.4.213  |

## Requirements

- Node.js 18+
- Xbox controller paired over Bluetooth (or USB)
- Network reachability to the camera IPs

## Setup

```bash
npm install
# If gamepad-node's SDL binary did not download (npm blocked install scripts):
npm install-scripts approve @kmamal/sdl
node node_modules/@kmamal/sdl/scripts/install.mjs

npm start
```

Open [http://localhost:3000](http://localhost:3000).

Controller input is read **on the server** (SDL via `gamepad-node`), so sticks keep working while another window shows camera preview.

### Optional camera login

```bash
CAMERA_USER=admin CAMERA_PASS=yourpassword npm start
```

### Port

```bash
PORT=3080 npm start
```

## Bluetooth pairing (Linux)

1. Put the Xbox controller in pairing mode (hold the Xbox + pair buttons until it blinks quickly).
2. Pair with your desktop Bluetooth settings, or:

```bash
bluetoothctl
power on
scan on
# wait for Xbox Wireless Controller
pair <MAC>
trust <MAC>
connect <MAC>
```

3. Confirm the pad shows up with `npx gamepad-node`, then start this app.

## Protocol notes

Continuous motion uses `GET /cgi-bin/aw_ptz?cmd=…&res=0` with ≥130 ms between dispatches:

- Pan/tilt `#PTS`, zoom `#Z`, focus `#F`, iris `#I` (`50` = stop)

One-shots also use `aw_cam` (`OWS` AWB, `OAW` WB mode, `ORI`/`OBI` R/B gain, `OGU` gain, `OFT` ND, `DCB` bars, `OSE:70` digital zoom, `OAZ` focus-with-PTZ, etc.).

The gamepad is polled at ~60 Hz; only the latest stick values are sent (no backlog). On camera switch, disconnect, or exit, the previous/active camera gets stop commands (including focus).
