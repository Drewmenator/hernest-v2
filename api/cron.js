// ─── Overnight sync cron (Wave 1 follow-on) ────────────────────────
// Vercel Cron hits this daily (vercel.json → crons). Refreshes every
// user's Google Calendar server-side and persists events to their
// calendar_synced doc, so the morning briefing is fresh BEFORE the app is
// opened. Also clears the cached briefing so it regenerates on next open.
//
// Every other UTC hour (a daily Vercel cron per hour, see FULL_RUN_SCHEDULE),
// and ?mode=hourly from the GitHub backup workflow, skip the calendar refresh
// and only send the timed pushes: morning briefings to users whose local time
// is 7-10am, the opt-in evening recap at 7-9pm, the weekly recap on Sunday
// 5-7pm (see sendExtraPushesTo).
//
// Auth: Vercel adds `Authorization: Bearer $CRON_SECRET` when CRON_SECRET
// is set; the GitHub workflow sends the same header. We reject anything else.
import { adminDb, encryptSecret, openToken } from "./_lib/secure.js";
import { sendDailyPushesTo, sendEveningRecapTo, sendWeeklyRecapTo, pushPrefs } from "./_lib/push.js";
import { morningDue, eveningDue, weeklyDue, localParts, wallClockNow, userTimeZones, briefingZone, claimMorning, claimPush, eveningWanted } from "./_lib/localTime.js";
import { freshGoogleToken } from "./_lib/googleToken.js";
import { scanFamilyMail } from "./_lib/familyMail.js";
import { fetchGoogleEvents, mergeSyncedEvents, combineFetches, pickedCalendars } from "./_lib/calendarEvents.js";

async function refreshGoogle(uid, data) {
  let accessToken = openToken(data.accessToken);
  const refreshToken = openToken(data.refreshToken);
  if (!refreshToken) return null;
  if (Date.now() > (data.expiresAt || 0) - 60000) {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const refreshed = await r.json().catch(() => ({}));
    if (!refreshed.access_token) return null;
    accessToken = refreshed.access_token;
    await adminDb.doc(`users/${uid}/integrations/google_calendar`).update({
      accessToken: encryptSecret(accessToken),
      refreshToken: encryptSecret(refreshToken),
      expiresAt: Date.now() + (refreshed.expires_in || 3600) * 1000,
    });
  }
  return accessToken;
}

// calendar_synced is a household-scoped collection: partners' data lives
// under the primary's uid. Resolve the owner before persisting.
async function ownerFor(uid) {
  try {
    const link = await adminDb.doc(`users/${uid}/data/household_link`).get();
    const primaryUid = link.exists ? link.data()?.primaryUid : null;
    return primaryUid || uid;
  } catch { return uid; }
}

// A complete fetch REPLACES the household's Google events from today (local)
// to the end of the fetched window, so events cancelled or deleted in Google
// disappear; past events are kept. An incomplete fetch (any member's calendar
// errored, was cut off, or couldn't be refreshed) only merges by id — a
// failed fetch never wipes anything.
async function persist(owner, { events, complete, from, to }) {
  if (!events.length && !complete) return;
  const existing = ((await adminDb.doc(`users/${owner}/data/calendar_synced`).get()).data()?.events) || [];
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString().split("T")[0];
  const merged = mergeSyncedEvents(existing, events, {
    replace: complete ? { source: "google", from, to } : null,
    cutoff,
  });
  await adminDb.doc(`users/${owner}/data/calendar_synced`).set({ events: merged }, { merge: true });
}

// ── Family email scan ──────────────────────────────────────────────
// Every connected Gmail, once a night, before the morning push so its line
// can say what came in. One AI call per mailbox at most, and none when no new
// family mail arrived (each email is read once). Counts against the
// household's pilot AI limit. An expired Google sign-in (weekly while the
// Google app is in Testing) is flagged so the app shows "Reconnect Gmail".
async function scanAllGmail(integrationDocs, zones, now = new Date()) {
  let scanned = 0, needReconnect = 0;
  for (const d of integrationDocs.filter(x => x.ref.id === "gmail")) {
    const uid = d.ref.parent.parent?.id;
    if (!uid) continue;
    try {
      const tok = await freshGoogleToken(uid, "gmail");
      if (tok.error) {
        if (tok.error !== "not_connected") {
          needReconnect++;
          await d.ref.set({ lastError: "reauth_required", lastSyncedAt: Date.now() }, { merge: true });
        }
        continue;
      }
      const tz = zones.get(uid);
      const today = (tz && localParts(now, tz)?.date) || now.toISOString().slice(0, 10);
      const r = await scanFamilyMail(adminDb, { uid, accessToken: tok.accessToken, today });
      await d.ref.set({ lastSyncedAt: Date.now(), itemCount: r.scanned, lastError: r.error || null }, { merge: true });
      scanned++;
    } catch (e) {
      if (e?.reauth) {
        needReconnect++;
        await d.ref.set({ lastError: "reauth_required", lastSyncedAt: Date.now() }, { merge: true }).catch(() => {});
      } else console.error("[Cron] gmail scan failed:", e?.message);
    }
  }
  return { scanned, needReconnect };
}

// ── Morning briefing push ──────────────────────────────────────────
// One "good morning" nudge per user who has a device registered, lightly
// personalized with today's calendar count (built in _lib/push.js). Tapping it
// opens the briefing tab.
//
// Timing: every trigger (the 24 daily Vercel runs, one per UTC hour, and
// GitHub's best-effort hourly backup) calls the same sendMorningBriefings, which
// only pushes to users whose LOCAL time is 7-10am and who haven't had today's
// briefing. Users with no stored zone use briefingZone's default. There is no
// "send to everyone" fallback: GitHub's hourly schedule often skips hours, and
// the old fallback then pushed US users at midnight.
// vercel.json runs /api/cron once in every UTC hour (Hobby allows daily
// crons only, up to 100). FULL_RUN_SCHEDULE is the overnight run (calendar
// refresh, Gmail scan, briefings); every other hour only sends briefings to
// users whose local time is 7-10am. Vercel names the schedule that fired in
// the x-vercel-cron-schedule header.
export const FULL_RUN_SCHEDULE = "0 6 * * *";

async function deviceZonesByUser() {
  const deviceSnap = await adminDb.collectionGroup("devices").limit(2000).get();
  return userTimeZones(deviceSnap.docs.map(d => ({ uid: d.ref.parent.parent?.id, ...d.data() })));
}

async function sendMorningTo(uid, timeZone, now, localDate) {
  const prev = await claimMorning(adminDb, uid, localDate);
  if (prev === undefined) return false;
  try {
    const r = await sendDailyPushesTo(uid, wallClockNow(now, timeZone));
    return r.digest > 0 || r.birthday > 0;
  } catch (e) {
    // Release the claim so the next run retries.
    await adminDb.doc(`users/${uid}/data/push_state`).set({ morningSentDate: prev }, { merge: true }).catch(() => {});
    throw e;
  }
}

// The two optional pushes ride on the same hourly triggers as the morning
// briefing (no new cron, no new function):
//   evening  "Tomorrow, sorted", 7-9pm local, only for users who turned it on
//            (profile.eveningPush === true)
//   weekly   "Handled", Sundays 5-7pm local, on unless profile.weeklyRecapPush
//            is false; says nothing on a week with nothing done. With both on,
//            Sunday gets one push: the recap plus tomorrow, no evening push
// The clock is checked first, so outside those two hours a user costs no
// reads. The date is claimed before sending (push_state.eveningSentDate /
// weeklySentDate), so overlapping runs can't send twice; a quiet day stays
// claimed, so it isn't rebuilt on the next run.
// Only one push on Sundays: when both are on, the weekly recap carries
// tomorrow's line and the evening push skips that day.
const EXTRA_PUSHES = [
  { name: "evening", due: eveningDue, field: "eveningSentDate",
    wanted: eveningWanted,
    send: (uid, wall) => sendEveningRecapTo(uid, wall) },
  { name: "weekly", due: weeklyDue, field: "weeklySentDate",
    wanted: p => p.weekly,
    send: (uid, wall, real, p) => sendWeeklyRecapTo(uid, wall, real, { withTomorrow: p.evening }) },
];

async function sendExtraPushesTo(uid, timeZone, now) {
  let pushed = 0, prefs = null;
  for (const extra of EXTRA_PUSHES) {
    try {
      const { send, localDate } = extra.due({ timeZone, now, lastSentDate: null });
      if (!send) continue;
      prefs = prefs || await pushPrefs(uid);
      if (!extra.wanted(prefs, localDate)) continue;
      const prev = await claimPush(adminDb, uid, extra.field, localDate);
      if (prev === undefined) continue;
      try {
        if ((await extra.send(uid, wallClockNow(now, timeZone), now, prefs)).sent > 0) pushed++;
      } catch (e) {
        // Release the claim so the next run retries.
        await adminDb.doc(`users/${uid}/data/push_state`).set({ [extra.field]: prev }, { merge: true }).catch(() => {});
        throw e;
      }
    } catch (e) {
      console.error(`[Cron] ${extra.name} push failed:`, e?.message);
    }
  }
  return pushed;
}

async function sendMorningBriefings(now = new Date(), zones = null) {
  zones = zones || await deviceZonesByUser();
  let pushed = 0;
  for (const [uid, deviceZone] of zones) {
    const timeZone = briefingZone(deviceZone);
    try {
      // Cheap pre-check on the clock alone; claimMorning does the real dedupe.
      const { send, localDate } = morningDue({ timeZone, now, lastSentDate: null });
      if (send && await sendMorningTo(uid, timeZone, now, localDate)) pushed++;
    } catch (e) {
      console.error("[Cron] morning push failed:", e?.message);
    }
    pushed += await sendExtraPushesTo(uid, timeZone, now);
  }
  return pushed;
}

export default async function handler(req, res) {
  const expected = process.env.CRON_SECRET;
  if (expected && req.headers["authorization"] !== `Bearer ${expected}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const firedBy = req.headers["x-vercel-cron-schedule"];
  const briefingOnly = req.query?.mode === "hourly"
    || (typeof firedBy === "string" && firedBy !== FULL_RUN_SCHEDULE);
  if (briefingOnly) {
    try {
      const pushed = await sendMorningBriefings();
      console.log(`[Cron] hourly: pushed ${pushed}`);
      return res.json({ mode: "hourly", pushed });
    } catch (e) {
      console.error("[Cron] hourly fatal:", e?.message);
      return res.status(500).json({ error: "cron_failed" });
    }
  }

  let refreshed = 0, failed = 0;
  try {
    // All google_calendar integration docs across users
    const snap = await adminDb.collectionGroup("integrations").limit(500).get();
    // Every google_calendar doc, grouped by household: calendar_synced is shared,
    // so one member's sync may only replace Google events when EVERY connected
    // member's calendar was fetched in full (else a partner's events vanish).
    const googleDocs = snap.docs.filter(d => d.ref.id === "google_calendar");
    // Each user's zone (from their devices) so dates and times are on their
    // clock. No zone → Google's own offset is read literally.
    let zones = new Map();
    try { zones = await deviceZonesByUser(); } catch (e) { console.error("[Cron] device zones failed:", e?.message); }

    const households = new Map();
    for (const d of googleDocs) {
      const uid = d.ref.parent.parent?.id;
      if (!uid) continue;
      const owner = await ownerFor(uid);
      if (!households.has(owner)) households.set(owner, []);
      households.get(owner).push({ uid, d });
    }

    for (const [owner, members] of households) {
      const parts = [];
      let allFetched = true;
      for (const { uid, d } of members) {
        if (!d.data()?.refreshToken) { allFetched = false; continue; }
        try {
          const token = await refreshGoogle(uid, d.data());
          if (!token) { failed++; allFetched = false; continue; }
          const fetched = await fetchGoogleEvents(token, { tz: zones.get(uid), choice: await pickedCalendars(adminDb, uid, "google") });
          // Who synced each event, so the app only ever clears its own.
          fetched.events = fetched.events.map(e => ({ ...e, syncedBy: uid }));
          parts.push(fetched);
          await d.ref.set({ lastSyncedAt: Date.now(), itemCount: fetched.events.length, lastError: null }, { merge: true });
          refreshed++;
        } catch (e) {
          failed++;
          allFetched = false;
          console.error("[Cron] user sync failed:", e?.message);
        }
      }
      if (!parts.length) continue;
      try {
        await persist(owner, combineFetches(parts, allFetched));
      } catch (e) {
        console.error("[Cron] persist failed:", e?.message);
      }
    }
    // Family email → calendar + "From your email". Non-fatal.
    let mail = { scanned: 0, needReconnect: 0 };
    try {
      mail = await scanAllGmail(snap.docs, zones.size ? zones : await deviceZonesByUser());
    } catch (e) {
      console.error("[Cron] gmail pass failed:", e?.message);
    }
    // Morning briefing push — after the refresh so counts are fresh. Non-fatal.
    let pushed = 0;
    try {
      pushed = await sendMorningBriefings(new Date(), zones.size ? zones : null);
    } catch (e) {
      console.error("[Cron] morning push pass failed:", e?.message);
    }
    console.log(`[Cron] refreshed ${refreshed}, failed ${failed}, gmail ${mail.scanned} (${mail.needReconnect} need reconnect), pushed ${pushed}`);
    res.json({ refreshed, failed, pushed, gmail: mail });
  } catch (e) {
    console.error("[Cron] fatal:", e?.message);
    res.status(500).json({ error: "cron_failed", refreshed, failed });
  }
}
