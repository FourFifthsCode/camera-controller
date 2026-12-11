# Camera Controller

Control Panasonic **AW-HE130K** PTZ cameras with a Bluetooth Xbox controller.

- **Left stick** — zoom (up = tele, down = wide)
- **LT / RT** — zoom out / zoom in (combined with left stick; stronger wins)
- **Right stick** — pan (X) and tilt (Y)
- **LB / RB** — previous / next camera
- **D-pad left / right** — decrease / increase pan–tilt speed
- **D-pad up / down** — increase / decrease zoom speed
- UI speed sliders (and D-pad) scale how far sticks/triggers push into the camera’s 01–99 speed range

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

If your HE130s require web login:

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

3. Confirm the pad shows up:

```bash
npx gamepad-node
```

Then start this app. The first connected gamepad is used.

If the controller connects then drops on older kernels, you may need `disable_ertm=1` for the Bluetooth module — search for Xbox Bluetooth Linux ERTM if that happens.

## Protocol notes

Commands go to `GET /cgi-bin/aw_ptz?cmd=…&res=0` (fire-and-forget) with at least **130 ms** between dispatches:

- Pan/tilt: `#PTS{pp}{tt}` (`50` = stop)
- Zoom: `#Z{zz}` (`50` = stop)

The gamepad is polled at ~60 Hz; only the latest stick values are sent (no backlog). Spacing is measured from when a command is dispatched, not when the HTTP response returns.

On camera switch, controller disconnect, or process exit (`Ctrl+C`), the app sends stop commands to the active camera.
