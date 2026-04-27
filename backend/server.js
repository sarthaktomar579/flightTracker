/*
 * Flight Tracker Backend
 * - Polls OpenSky every 10s for flights over India
 * - Filters genuinely airborne flights
 * - Picks 2 active flights dynamically and broadcasts via WebSocket
 */

const http = require("http");
const express = require("express");
const axios = require("axios");
const WebSocket = require("ws");

const PORT = process.env.PORT || 8080;
const POLL_INTERVAL_MS = 10_000;
const OPENSKY_URL =
  "https://opensky-network.org/api/states/all?lamin=8.0&lomin=68.0&lamax=37.0&lomax=97.0";

const app = express();

app.get("/", (_req, res) => {
  res.json({
    status: "ok",
    service: "flight-tracker-backend",
    websocket: "ws://<host>:" + PORT,
    poll_interval_ms: POLL_INTERVAL_MS,
  });
});

app.get("/health", (_req, res) => res.json({ ok: true, time: Date.now() }));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Track which 2 flights we are currently following so markers don't jump around
let trackedIcao24 = [];
// Cache the last broadcast so newly-connected clients get something immediately
let lastBroadcast = null;

wss.on("connection", (ws) => {
  console.log(`[ws] client connected (total=${wss.clients.size})`);
  if (lastBroadcast) {
    try {
      ws.send(JSON.stringify(lastBroadcast));
    } catch (e) {
      console.error("[ws] failed to send cached payload:", e.message);
    }
  }
  ws.on("close", () =>
    console.log(`[ws] client disconnected (total=${wss.clients.size})`)
  );
  ws.on("error", (err) => console.error("[ws] error:", err.message));
});

function broadcast(payload) {
  lastBroadcast = payload;
  const msg = JSON.stringify(payload);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  });
}

function mapState(s) {
  return {
    icao24: s[0],
    callsign: (s[1] || "").trim() || "UNKNOWN",
    longitude: s[5],
    latitude: s[6],
    baro_altitude: s[7],
    on_ground: s[8],
    velocity: s[9],
    vertical_rate: s[11],
  };
}

function filterAirborne(states) {
  if (!Array.isArray(states)) return [];
  return states.filter((s) => {
    const onGround = s[8];
    const velocity = s[9];
    const baroAlt = s[7];
    const lon = s[5];
    const lat = s[6];
    return (
      onGround === false &&
      typeof velocity === "number" &&
      velocity > 50 &&
      typeof baroAlt === "number" &&
      baroAlt > 3000 &&
      lon !== null &&
      lon !== undefined &&
      lat !== null &&
      lat !== undefined
    );
  });
}

function pickTwoFlights(airborne) {
  if (airborne.length === 0) return [];

  // Try to keep tracking the same flights across polls for smooth movement
  const byIcao = new Map(airborne.map((s) => [s[0], s]));
  const stillThere = trackedIcao24
    .map((id) => byIcao.get(id))
    .filter(Boolean);

  if (stillThere.length === 2) return stillThere;

  // Need to (re)select — prefer keeping any survivors and fill the rest
  const survivors = new Set(stillThere.map((s) => s[0]));
  const fresh = airborne.filter((s) => !survivors.has(s[0]));

  // Light shuffle so we don't always pick the same two
  for (let i = fresh.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [fresh[i], fresh[j]] = [fresh[j], fresh[i]];
  }

  const picked = [...stillThere];
  while (picked.length < 2 && fresh.length > 0) {
    picked.push(fresh.shift());
  }

  trackedIcao24 = picked.map((s) => s[0]);
  return picked;
}

async function pollAndBroadcast() {
  try {
    const { data } = await axios.get(OPENSKY_URL, { timeout: 8000 });
    const airborne = filterAirborne(data && data.states);
    const picked = pickTwoFlights(airborne);

    const payload = {
      type: picked.length > 0 ? "flights" : "empty",
      timestamp: Date.now(),
      count: picked.length,
      flights: picked.map(mapState),
    };

    console.log(
      `[poll] airborne=${airborne.length} picked=${picked.length} clients=${wss.clients.size}`
    );
    broadcast(payload);
  } catch (err) {
    console.error("[poll] OpenSky fetch failed:", err.message);
    broadcast({
      type: "error",
      timestamp: Date.now(),
      message: "Upstream API unavailable, retrying...",
    });
  }
}

server.listen(PORT, () => {
  console.log(`Flight tracker backend listening on :${PORT}`);
  pollAndBroadcast();
  setInterval(pollAndBroadcast, POLL_INTERVAL_MS);
});
