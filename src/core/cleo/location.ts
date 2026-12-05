// ─── Where to search ────────────────────────────────────────────────
// Only asked for when she says "near me" (or gives no place). Rounded to
// about 100 m before it leaves the phone, used for that one search, and
// never shown to the model or saved in the run.
export type LocationResult = { ok: true; lat: number; lng: number } | { ok: false; reason: "denied" | "unavailable" };

const round = (n: number) => Math.round(n * 1000) / 1000;

export function currentLocation(timeoutMs = 8000): Promise<LocationResult> {
  return new Promise(resolve => {
    if (typeof navigator === "undefined" || !navigator.geolocation) { resolve({ ok: false, reason: "unavailable" }); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ ok: true, lat: round(p.coords.latitude), lng: round(p.coords.longitude) }),
      e => resolve({ ok: false, reason: e?.code === 1 ? "denied" : "unavailable" }),
      { timeout: timeoutMs, maximumAge: 10 * 60000, enableHighAccuracy: false },
    );
  });
}
