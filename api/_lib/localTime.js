// ─── Local-morning timing for the briefing push ────────────────────
// Each device stores its IANA time zone (e.g. "America/New_York") when it
// registers for push. An hourly trigger asks, per user: is it morning where
// they are, and have they already had today's briefing? Pure functions only,
// so the rules are unit-tested without Firestore.

// Briefing goes out at the first hourly run from 7:00 local. The window runs
// to 10:00 so a late or skipped run (GitHub's hourly schedule can slip by tens
// of minutes) still delivers; the per-date dedupe keeps it to one per day.
export const MORNING_HOUR = 7;
export const MORNING_WINDOW_END = 10;

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

// { date: "YYYY-MM-DD", hour: 0-23, minute, second } as seen on a wall clock in
// `tz` at the instant `now`. Null for an unknown zone.
export function localParts(now, tz) {
  if (!isValidTimeZone(tz)) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(now).map(p => [p.type, p.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

// A Date whose clock reads the user's local wall time. The digest builders
// (todayISO, birthdays, bill due days) read "today" from the Date they're
// given; on the server (UTC) this makes them see the user's own date, so a
// Sydney user's 7am briefing lists Tuesday's events, not Monday's.
export function wallClockNow(now, tz) {
  const p = localParts(now, tz);
  if (!p) return now;
  const [y, m, d] = p.date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, p.hour, p.minute, p.second));
}

// The zone to use for a user: from their most recently updated device that
// has a valid one. `devices` is [{ timeZone, updatedAt }]. Null if none.
export function pickTimeZone(devices) {
  let best = null;
  for (const d of devices || []) {
    if (!isValidTimeZone(d?.timeZone)) continue;
    if (!best || (d.updatedAt || 0) > (best.updatedAt || 0)) best = d;
  }
  return best ? best.timeZone : null;
}

// Should this user get the briefing on this run? `lastSentDate` is the local
// date (YYYY-MM-DD) of the last briefing we sent them. Returns
// { send, localDate } so the caller can record localDate after sending.
export function morningDue({ timeZone, now, lastSentDate }) {
  const p = localParts(now, timeZone);
  if (!p) return { send: false, localDate: null };
  const inWindow = p.hour >= MORNING_HOUR && p.hour < MORNING_WINDOW_END;
  return { send: inWindow && lastSentDate !== p.date, localDate: p.date };
}

// Group device rows ({ uid, timeZone, updatedAt }) into Map uid -> zone|null.
export function userTimeZones(rows) {
  const byUid = new Map();
  for (const r of rows || []) {
    if (!r?.uid) continue;
    if (!byUid.has(r.uid)) byUid.set(r.uid, []);
    byUid.get(r.uid).push(r);
  }
  return new Map([...byUid].map(([uid, devices]) => [uid, pickTimeZone(devices)]));
}

// Zone used for a user's briefing: their device's zone, else a default
// (DEFAULT_TIME_ZONE env var, or America/Chicago) so nobody with an older
// build is pushed on UTC's clock, which is the middle of the night in the US.
export const FALLBACK_TIME_ZONE = "America/Chicago";
export function briefingZone(tz, fallback = process.env.DEFAULT_TIME_ZONE) {
  if (isValidTimeZone(tz)) return tz;
  return isValidTimeZone(fallback) ? fallback : FALLBACK_TIME_ZONE;
}

// Claim today's briefing for this user BEFORE sending, in a transaction, so two
// overlapping runs can't both send. Stored as users/{uid}/data/push_state
// .morningSentDate (the user's local date). Returns the previous date (so the
// caller can roll back if the send throws), or undefined if already claimed.
export async function claimMorning(db, uid, localDate) {
  const ref = db.doc(`users/${uid}/data/push_state`);
  return db.runTransaction(async tx => {
    const prev = (await tx.get(ref)).data()?.morningSentDate ?? null;
    if (prev === localDate) return undefined;
    tx.set(ref, { morningSentDate: localDate }, { merge: true });
    return prev;
  });
}

// ── Evening and weekly pushes ───────────────────────────────────────
// Same idea as the morning: the hourly trigger asks whether it's the right
// local hour, and a per-date claim keeps it to one. Each window is two hours
// wide because Vercel Hobby fires a cron anywhere inside its hour: two hours
// always contain one full UTC hour, so every zone (half-hour ones too) gets
// exactly one chance or more, and never outside the window.
//
// "Tomorrow, sorted": 7pm to 9pm local. Never overnight.
export const EVENING_HOUR = 19;
export const EVENING_WINDOW_END = 21;
export function eveningDue({ timeZone, now, lastSentDate }) {
  const p = localParts(now, timeZone);
  if (!p) return { send: false, localDate: null };
  const inWindow = p.hour >= EVENING_HOUR && p.hour < EVENING_WINDOW_END;
  return { send: inWindow && lastSentDate !== p.date, localDate: p.date };
}

// "Handled" weekly recap: Sunday, 5pm to 7pm local, so it lands before the
// evening push rather than on top of it.
export const WEEKLY_DAY = 0; // Sunday
export const WEEKLY_HOUR = 17;
export const WEEKLY_WINDOW_END = 19;
export function weeklyDue({ timeZone, now, lastSentDate }) {
  const p = localParts(now, timeZone);
  if (!p) return { send: false, localDate: null };
  const [y, m, d] = p.date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const inWindow = weekday === WEEKLY_DAY && p.hour >= WEEKLY_HOUR && p.hour < WEEKLY_WINDOW_END;
  return { send: inWindow && lastSentDate !== p.date, localDate: p.date };
}

// claimMorning for any once-a-day push: `field` is the push_state key that
// holds the local date it last went out (e.g. "eveningSentDate"). Returns the
// previous value (to roll back if the send throws), or undefined if this date
// is already claimed.
export async function claimPush(db, uid, field, localDate) {
  const ref = db.doc(`users/${uid}/data/push_state`);
  return db.runTransaction(async tx => {
    const prev = (await tx.get(ref)).data()?.[field] ?? null;
    if (prev === localDate) return undefined;
    tx.set(ref, { [field]: localDate }, { merge: true });
    return prev;
  });
}

// Only one push on Sundays: with the weekly recap on, it carries tomorrow's
// line, so "Tomorrow, sorted" stays quiet that day.
export const isSundayISO = iso => {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
};
export const eveningWanted = (prefs, localDate) => !!prefs?.evening && !(prefs.weekly && isSundayISO(localDate));
