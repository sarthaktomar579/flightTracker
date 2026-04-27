import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
  ActivityIndicator,
} from "react-native";
import MapView, { Marker } from "react-native-maps";
import { StatusBar } from "expo-status-bar";
import { WS_URL } from "./config";

const INDIA_REGION = {
  latitude: 22.5,
  longitude: 80.0,
  latitudeDelta: 25,
  longitudeDelta: 25,
};

const RECONNECT_DELAY_MS = 3000;

/**
 * Hook that owns one animated lat/lng pair per flight icao24.
 * When a new position comes in we animate from the old to the new
 * over ANIMATION_MS so markers glide instead of jumping.
 */
const ANIMATION_MS = 9500; // a touch shorter than the 10s poll

function useAnimatedPositions(flights) {
  const refs = useRef({}); // icao24 -> { lat: Animated.Value, lng: Animated.Value }

  flights.forEach((f) => {
    if (!refs.current[f.icao24]) {
      refs.current[f.icao24] = {
        lat: new Animated.Value(f.latitude),
        lng: new Animated.Value(f.longitude),
      };
    }
  });

  useEffect(() => {
    flights.forEach((f) => {
      const entry = refs.current[f.icao24];
      if (!entry) return;
      Animated.parallel([
        Animated.timing(entry.lat, {
          toValue: f.latitude,
          duration: ANIMATION_MS,
          easing: Easing.linear,
          useNativeDriver: false,
        }),
        Animated.timing(entry.lng, {
          toValue: f.longitude,
          duration: ANIMATION_MS,
          easing: Easing.linear,
          useNativeDriver: false,
        }),
      ]).start();
    });
  }, [flights]);

  return refs.current;
}

function ConnectionBanner({ status }) {
  if (status === "open") return null;
  const text =
    status === "connecting"
      ? "Connecting to flight server..."
      : status === "closed"
      ? "Disconnected. Reconnecting..."
      : "Connection error. Retrying...";
  return (
    <View style={styles.banner}>
      <ActivityIndicator color="#fff" size="small" />
      <Text style={styles.bannerText}>{text}</Text>
    </View>
  );
}

function FlightCard({ flight }) {
  const climbing =
    typeof flight.vertical_rate === "number" && flight.vertical_rate > 0.5;
  const descending =
    typeof flight.vertical_rate === "number" && flight.vertical_rate < -0.5;
  const trend = climbing ? "Climbing" : descending ? "Descending" : "Level";
  const trendColor = climbing
    ? "#22c55e"
    : descending
    ? "#ef4444"
    : "#94a3b8";

  return (
    <View style={styles.card}>
      <Text style={styles.callsign}>{flight.callsign}</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Alt</Text>
        <Text style={styles.value}>
          {flight.baro_altitude != null
            ? `${Math.round(flight.baro_altitude)} m`
            : "—"}
        </Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Speed</Text>
        <Text style={styles.value}>
          {flight.velocity != null
            ? `${Math.round(flight.velocity)} m/s`
            : "—"}
        </Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Trend</Text>
        <Text style={[styles.value, { color: trendColor }]}>{trend}</Text>
      </View>
    </View>
  );
}

export default function App() {
  const [flights, setFlights] = useState([]);
  const [status, setStatus] = useState("connecting");
  const [empty, setEmpty] = useState(false);
  const wsRef = useRef(null);
  const reconnectTimer = useRef(null);

  const animated = useAnimatedPositions(flights);

  useEffect(() => {
    let cancelled = false;

    function connect() {
      setStatus("connecting");
      try {
        const ws = new WebSocket(WS_URL);
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled) return;
          setStatus("open");
        };

        ws.onmessage = (evt) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(evt.data);
            if (msg.type === "flights" && Array.isArray(msg.flights)) {
              setEmpty(msg.flights.length === 0);
              setFlights(msg.flights);
            } else if (msg.type === "empty") {
              setEmpty(true);
              setFlights([]);
            } else if (msg.type === "error") {
              // Upstream issue — keep last known flights, just flag empty if none.
              if (flights.length === 0) setEmpty(true);
            }
          } catch (e) {
            // Ignore malformed payload
          }
        };

        ws.onerror = () => {
          if (cancelled) return;
          setStatus("error");
        };

        ws.onclose = () => {
          if (cancelled) return;
          setStatus("closed");
          reconnectTimer.current = setTimeout(connect, RECONNECT_DELAY_MS);
        };
      } catch (e) {
        setStatus("error");
        reconnectTimer.current = setTimeout(connect, RECONNECT_DELAY_MS);
      }
    }

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      if (wsRef.current) wsRef.current.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <MapView style={StyleSheet.absoluteFill} initialRegion={INDIA_REGION}>
        {flights.map((f) => {
          const entry = animated[f.icao24];
          if (!entry) return null;
          return (
            <AnimatedMarker
              key={f.icao24}
              latitude={entry.lat}
              longitude={entry.lng}
              title={f.callsign}
              description={`Alt ${Math.round(
                f.baro_altitude || 0
              )}m · ${Math.round(f.velocity || 0)}m/s`}
            />
          );
        })}
      </MapView>

      <ConnectionBanner status={status} />

      {status === "open" && empty && (
        <View style={styles.emptyOverlay}>
          <Text style={styles.emptyTitle}>No active flights right now</Text>
          <Text style={styles.emptySub}>
            Waiting for the next update from the server...
          </Text>
        </View>
      )}

      <View style={styles.cards} pointerEvents="none">
        {flights.map((f) => (
          <FlightCard key={f.icao24} flight={f} />
        ))}
      </View>
    </View>
  );
}

/**
 * react-native-maps doesn't (cleanly) accept Animated.Values for
 * coordinate, so we listen to the animated values and call
 * setNativeProps on the marker for smooth movement.
 */
function AnimatedMarker({ latitude, longitude, title, description }) {
  const markerRef = useRef(null);
  const [coord, setCoord] = useState({
    latitude: latitude.__getValue(),
    longitude: longitude.__getValue(),
  });

  useEffect(() => {
    const idLat = latitude.addListener(({ value }) => {
      setCoord((c) => ({ ...c, latitude: value }));
    });
    const idLng = longitude.addListener(({ value }) => {
      setCoord((c) => ({ ...c, longitude: value }));
    });
    return () => {
      latitude.removeListener(idLat);
      longitude.removeListener(idLng);
    };
  }, [latitude, longitude]);

  return (
    <Marker
      ref={markerRef}
      coordinate={coord}
      title={title}
      description={description}
      pinColor="#2563eb"
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0b1020" },
  banner: {
    position: "absolute",
    top: 40,
    left: 16,
    right: 16,
    backgroundColor: "rgba(15,23,42,0.92)",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  bannerText: { color: "#fff", marginLeft: 8, fontWeight: "600" },
  cards: {
    position: "absolute",
    bottom: 24,
    left: 12,
    right: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  card: {
    flex: 1,
    backgroundColor: "rgba(15,23,42,0.92)",
    borderRadius: 12,
    padding: 12,
    marginHorizontal: 4,
  },
  callsign: { color: "#fff", fontSize: 16, fontWeight: "700", marginBottom: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 },
  label: { color: "#94a3b8", fontSize: 12 },
  value: { color: "#e2e8f0", fontSize: 13, fontWeight: "600" },
  emptyOverlay: {
    position: "absolute",
    top: "40%",
    left: 24,
    right: 24,
    backgroundColor: "rgba(15,23,42,0.92)",
    padding: 18,
    borderRadius: 14,
    alignItems: "center",
  },
  emptyTitle: { color: "#fff", fontSize: 16, fontWeight: "700" },
  emptySub: { color: "#94a3b8", marginTop: 6, textAlign: "center" },
});
