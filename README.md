# Flight Tracker — Macro Rides Assignment

Real-time flight tracking over India built with a Node.js + WebSocket backend and a React Native (Expo) frontend.

## What this is

- **Backend** polls the OpenSky Network every 10 seconds for live aircraft over India, filters genuinely airborne flights, dynamically picks 2 of them, and broadcasts their positions over WebSocket.
- **Frontend** opens a WebSocket to the backend on launch and renders the 2 flights as markers on a map. Markers glide smoothly between updates and each flight shows callsign, altitude, speed, and climb/descent trend.

## How it works

```
OpenSky REST  ──poll every 10s──►  Node.js backend  ──WebSocket broadcast──►  React Native app
                                       │
                                       ├── filters airborne flights
                                       │     on_ground == false
                                       │     velocity   > 50 m/s
                                       │     baro_alt   > 3000 m
                                       │     lat/lon    not null
                                       └── picks 2 flights (sticky across polls)
```

### Backend filtering rules

Only states that satisfy **all** of the following are kept:

| OpenSky field | Index | Rule |
| --- | --- | --- |
| `on_ground` | 8 | must be `false` |
| `velocity` (m/s) | 9 | `> 50` |
| `baro_altitude` (m) | 7 | `> 3000` |
| `longitude` | 5 | not null |
| `latitude` | 6 | not null |

### Picking 2 flights

Two flights are picked per poll. The selection is "sticky": if a flight we were already tracking is still airborne in the next poll, we keep tracking it (so the marker animates smoothly instead of jumping to a different aircraft). If a tracked flight disappears, a new one is picked from the remaining airborne flights via a small shuffle so the choice is dynamic and not always the first two in the response.

### WebSocket payload

Each broadcast looks like:

```json
{
  "type": "flights",
  "timestamp": 1714200000000,
  "count": 2,
  "flights": [
    {
      "icao24": "800abc",
      "callsign": "IGO573V",
      "longitude": 77.21,
      "latitude": 28.61,
      "baro_altitude": 10650,
      "on_ground": false,
      "velocity": 232.4,
      "vertical_rate": 1.2
    }
  ]
}
```

Other `type` values: `empty` (no airborne flights this cycle) and `error` (upstream API call failed; the app keeps the last known positions and shows a banner if needed).

## How to run the backend

```bash
cd backend
npm install
npm start
```

The server listens on `http://localhost:8080` and exposes:

- `GET /` — service info
- `GET /health` — health check
- `ws://localhost:8080` — live flight feed

You can override the port with `PORT=9000 npm start`.

## How to run the React Native app

The app uses Expo, so you can run it on iOS, Android, or Web with no native build setup.

```bash
cd frontend
npm install
npm start
```

Then press `a` for Android emulator, `i` for iOS simulator, or scan the QR code with Expo Go.

### Pointing the app at the backend

Edit `frontend/config.js` and set `WS_URL` based on where you're running it:

| Where you run the app | `WS_URL` |
| --- | --- |
| Android emulator (local backend) | `ws://10.0.2.2:8080` |
| iOS simulator / Web (local backend) | `ws://localhost:8080` |
| Physical device on same Wi-Fi | `ws://<your-LAN-IP>:8080` |
| Deployed backend | `wss://<your-deployed-host>` |

## Edge cases handled

- **WebSocket disconnects** — the app shows a "Disconnected. Reconnecting..." banner and auto-reconnects every 3 seconds.
- **No active flights** — when the backend reports `type: "empty"`, the app shows a centered empty-state card.
- **OpenSky API unavailable** — the backend logs the error, broadcasts a non-fatal `error` message, and keeps polling. The app does not crash and keeps the last known marker positions.
- **Smooth marker movement** — positions are animated linearly over ~9.5s (just under the 10s poll interval) using `Animated.Value`s wired into `react-native-maps` markers.
- **Sticky tracking** — the same 2 flights are followed across polls when possible so the markers don't teleport to different aircraft every cycle.

## Assumptions / decisions

- "Pick any 2 active flights (should be dynamic)" — interpreted as: the choice should adapt as flights leave the airspace, but it shouldn't randomly swap aircraft every 10s. Hence the sticky-picker.
- Altitude is shown in **meters** and speed in **m/s**, matching the OpenSky raw units, to avoid silent unit conversions.
- Vertical rate threshold for "Climbing" / "Descending" is ±0.5 m/s; anything in between is shown as "Level".
- The backend caches the last broadcast so a freshly connected client sees flights immediately instead of having to wait up to 10s for the next poll.
- Expo + `react-native-maps` is used so the app runs on both iOS and Android without ejecting.

## What I'd improve given more time

- Authenticated OpenSky requests for higher rate limits and finer-grained data.
- Rotate icon heading using the `true_track` field (OpenSky index 10) so the marker points where the plane is actually going.
- Use the timestamps in the OpenSky payload (`time_position`) to dead-reckon the aircraft forward between polls instead of just linearly interpolating between two snapshots.
- Persistent reconnect with exponential backoff and a manual "retry now" button.
- A small admin/debug panel in the app showing raw last message, latency, and number of airborne flights seen.
- Unit tests around `filterAirborne` and `pickTwoFlights` (the two pure functions in the backend) and an integration test that mocks OpenSky.
- Dockerfile + GitHub Actions deploy to Railway/Render.

## Project structure

```
flight-tracker/
├── backend/
│   ├── server.js        # Express + ws server, OpenSky poller
│   └── package.json
├── frontend/
│   ├── App.js           # WebSocket client, map, animated markers, UI
│   ├── config.js        # WS_URL config
│   ├── app.json
│   ├── babel.config.js
│   └── package.json
└── README.md
```
