// ─── Places: Apple Maps Server API adapter ──────────────────────────
// Used by Cleo's place-search and travel-time tools via
// POST /api/connectors?action=places.
//
// Auth: we sign a short ES256 JWT with the Maps key (.p8) and swap it at
// /v1/token for a ~30-minute access token, cached in module memory.
//
// NOTE: request params and response field names (results[].coordinate,
// formattedAddressLines, poiCategory, etas[].expectedTravelTimeSeconds, …)
// follow Apple's Maps Server API docs and were NOT verified against a live
// key. If something comes back empty in production, check those first.
//
// Every exported function resolves to an outcome object and never throws:
//   { status: "ok", ... } | { status: "no_results" } |
//   { status: "validation_failed", message } | { status: "provider_unavailable", message }
import crypto from "crypto";
import { cleanPlace } from "./placeText.js";

const BASE = "https://maps-api.apple.com/v1";
const MAX_QUERY = 200;
const MAX_LIMIT = 10;
const MAX_DESTINATIONS = 10;
const TRANSPORT_TYPES = ["Automobile", "Walking", "Transit", "Cycling"];

let cached = null; // { who, token, expiresAt }

/** Test hook: forget the cached access token. */
export function _resetPlacesCache() { cached = null; }

const unavailable = (message = "Place search isn't available right now.") => ({ status: "provider_unavailable", message });
const invalid = (message) => ({ status: "validation_failed", message });

function credentials(env) {
  const teamId = env.APPLE_MAPS_TEAM_ID;
  const keyId = env.APPLE_MAPS_KEY_ID;
  const pem = env.APPLE_MAPS_PRIVATE_KEY;
  if (!teamId || !keyId || !pem) return null;
  return { teamId, keyId, pem: String(pem).replace(/\\n/g, "\n") };
}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** ES256 JWT that Apple's /v1/token accepts. Exported for tests. */
export function signMapsJwt({ teamId, keyId, pem }, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = { alg: "ES256", kid: keyId, typ: "JWT" };
  const payload = { iss: teamId, iat: nowSeconds, exp: nowSeconds + 1800 };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = crypto.createPrivateKey(pem);
  const sig = crypto.sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
  return `${data}.${b64url(sig)}`;
}

async function accessToken(creds, fetchImpl) {
  const who = `${creds.teamId}:${creds.keyId}`;
  if (cached && cached.who === who && Date.now() < cached.expiresAt - 60_000) return cached.token;
  const jwt = signMapsJwt(creds);
  const r = await fetchImpl(`${BASE}/token`, { headers: { Authorization: `Bearer ${jwt}` } });
  if (!r.ok) {
    console.error("[Places] token exchange failed:", r.status);
    return null;
  }
  const body = await r.json().catch(() => ({}));
  if (!body.accessToken) return null;
  cached = { who, token: body.accessToken, expiresAt: Date.now() + (Number(body.expiresInSeconds) || 1800) * 1000 };
  return cached.token;
}

// GET an Apple Maps endpoint. Returns { ok: true, body } or an outcome.
async function mapsGet(path, params, { fetchImpl, env }) {
  const creds = credentials(env);
  if (!creds) return unavailable("Place search isn't set up yet.");
  let token;
  try { token = await accessToken(creds, fetchImpl); }
  catch (e) {
    console.error("[Places] token error:", e?.message);
    return unavailable();
  }
  if (!token) return unavailable();
  const r = await fetchImpl(`${BASE}${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (r.status === 401 || r.status === 403) {
    cached = null;
    return unavailable();
  }
  if (!r.ok) {
    console.error("[Places] upstream error:", path, r.status);
    return unavailable();
  }
  return { ok: true, body: await r.json().catch(() => ({})) };
}

function validCoord(c) {
  if (!c || typeof c !== "object") return null;
  const lat = Number(c.lat), lng = Number(c.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Great-circle distance in metres. */
export function haversineMeters(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Map one Apple search result to our place shape (null if unusable). */
export function normalizePlace(result, origin) {
  const lat = Number(result?.coordinate?.latitude), lng = Number(result?.coordinate?.longitude);
  const name = String(result?.name || "").trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const id = result.id
    ? String(result.id)
    : "am_" + crypto.createHash("sha256").update(`${name}|${lat}|${lng}`).digest("hex").slice(0, 16);
  const place = {
    id, name,
    address: (result.formattedAddressLines || []).join(", "),
    lat, lng,
    category: result.poiCategory || null,
    mapsUrl: `https://maps.apple.com/?q=${encodeURIComponent(name)}&ll=${lat},${lng}`,
  };
  if (origin) place.distanceMeters = Math.round(haversineMeters(origin, { lat, lng }));
  // Business names are written by anyone: strip instruction-like text before
  // it reaches Cleo, a card or a calendar event.
  return cleanPlace(place);
}

export async function searchPlaces({ query, near, nearText, limit = 5 } = {}, { fetchImpl = fetch, env = process.env } = {}) {
  try {
    const q = typeof query === "string" ? query.trim() : "";
    if (!q) return invalid("Say what kind of place to look for.");
    if (q.length > MAX_QUERY) return invalid("That search is too long.");
    const max = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(limit)) || 5));

    let origin = null;
    if (near != null) {
      origin = validCoord(near);
      if (!origin) return invalid("That location isn't a valid lat/lng.");
    } else if (typeof nearText === "string" && nearText.trim()) {
      const area = nearText.trim();
      if (area.length > MAX_QUERY) return invalid("That area name is too long.");
      const geo = await mapsGet("/geocode", { q: area, lang: "en-US" }, { fetchImpl, env });
      if (!geo.ok) return geo;
      const c = geo.body?.results?.[0]?.coordinate;
      origin = c ? validCoord({ lat: c.latitude, lng: c.longitude }) : null;
      if (!origin) return { status: "no_results", message: "Couldn't find that area" };
    }

    const params = { q };
    if (origin) params.searchLocation = `${origin.lat},${origin.lng}`;
    params.resultTypeFilter = "Poi";
    params.lang = "en-US";
    const res = await mapsGet("/search", params, { fetchImpl, env });
    if (!res.ok) return res;

    let places = (res.body?.results || []).map(r => normalizePlace(r, origin)).filter(Boolean);
    if (origin) places = places.map((p, i) => [p, i]).sort((a, b) => a[0].distanceMeters - b[0].distanceMeters || a[1] - b[1]).map(([p]) => p);
    places = places.slice(0, max);
    if (!places.length) return { status: "no_results" };
    return { status: "ok", places };
  } catch (e) {
    console.error("[Places] search failed:", e?.message);
    return unavailable();
  }
}

export async function travelTimes({ origin, destinations, mode = "Automobile" } = {}, { fetchImpl = fetch, env = process.env } = {}) {
  try {
    const from = validCoord(origin);
    if (!from) return invalid("Need a starting point (lat/lng).");
    if (!Array.isArray(destinations) || !destinations.length) return invalid("Need at least one destination.");
    if (destinations.length > MAX_DESTINATIONS) return invalid(`At most ${MAX_DESTINATIONS} destinations.`);
    const dests = destinations.map(validCoord);
    if (dests.some(d => !d)) return invalid("Every destination needs a valid lat/lng.");
    if (!TRANSPORT_TYPES.includes(mode)) return invalid(`mode must be one of ${TRANSPORT_TYPES.join(", ")}.`);

    const res = await mapsGet("/etas", {
      origin: `${from.lat},${from.lng}`,
      destinations: dests.map(d => `${d.lat},${d.lng}`).join("|"),
      transportType: mode,
    }, { fetchImpl, env });
    if (!res.ok) return res;

    // Apple returns etas in the same order as the destinations we sent.
    const etas = (res.body?.etas || []).map((e, index) => ({
      index,
      minutes: Math.round(Number(e.expectedTravelTimeSeconds) / 60),
      distanceMeters: Number.isFinite(Number(e.distanceMeters)) ? Math.round(Number(e.distanceMeters)) : null,
    })).filter(e => Number.isFinite(e.minutes));
    if (!etas.length) return { status: "no_results" };
    return { status: "ok", etas };
  } catch (e) {
    console.error("[Places] eta failed:", e?.message);
    return unavailable();
  }
}
