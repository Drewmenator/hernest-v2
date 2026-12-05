// ─── Push notifications endpoint ───────────────────────────────────
// POST /api/push?action=briefing|evening|weekly → preview that push now.
// POST /api/push?action=test → send a test notification to the caller's own
// devices (used to verify the APNs → FCM → device chain end-to-end).
// Real notifications are sent server-side from cron/event handlers via
// api/_lib/push.js sendPushToUser().
import { adminDb, applyCors, verifyAuth } from "./_lib/secure.js";
import { sendPushToUser, sendMorningBriefingTo, sendEveningRecapTo, sendWeeklyRecapTo, notifyHousehold, householdMemberUids } from "./_lib/push.js";
import { wallClockNow, briefingZone, pickTimeZone } from "./_lib/localTime.js";

export default async function handler(req, res) {
  if (applyCors(req, res, "POST, OPTIONS")) return;

  const uid = await verifyAuth(req);
  if (!uid) return res.status(401).json({ error: "Unauthorized" });

  const action = req.query?.action;
  try {
    if (action === "test") {
      const result = await sendPushToUser(uid, {
        title: "HerNest",
        body: "Push notifications are working ✓",
        data: { screen: "home" },
      });
      return res.json({ success: true, ...result });
    }
    // Preview the real morning-briefing push on demand (same content the cron
    // sends at each user's local 7am), so it can be verified without waiting.
    // (evening = "Tomorrow, sorted", weekly = "Handled"; both answer
    // skipped: "nothing_to_say" when there would be no push.) Dates are read
    // on the caller's own clock, like the cron does.
    if (action === "briefing" || action === "evening" || action === "weekly") {
      const realNow = new Date();
      const devices = (await adminDb.collection(`users/${uid}/devices`).get()).docs.map(d => d.data());
      const now = wallClockNow(realNow, briefingZone(pickTimeZone(devices)));
      const result = action === "briefing" ? await sendMorningBriefingTo(uid, now)
        : action === "evening" ? await sendEveningRecapTo(uid, now)
        : await sendWeeklyRecapTo(uid, now, realNow);
      return res.json({ success: true, ...result });
    }
    // Notify the OTHER household members of something the caller just did.
    // Body: { summary: "added a task: buy milk", screen?: "plan", toUid? }.
    // toUid sends it to that one person (e.g. "Sam finished what you asked"
    // goes to the asker only); they must be in the caller's household.
    if (action === "household") {
      const { summary, screen, toUid } = req.body || {};
      if (!summary) return res.status(400).json({ error: "missing_summary" });
      if (toUid !== undefined) {
        if (typeof toUid !== "string" || !toUid || toUid === uid) return res.status(400).json({ error: "bad_recipient" });
        if (!(await householdMemberUids(uid)).includes(toUid)) return res.status(403).json({ error: "not_in_household" });
      }
      let name = "Someone";
      try {
        const p = (await adminDb.doc(`users/${uid}/data/profile`).get()).data();
        name = p?.name || name;
      } catch { /* default */ }
      const message = { title: name, body: String(summary).slice(0, 140), data: { screen: screen || "home" } };
      const result = toUid ? await sendPushToUser(toUid, message) : await notifyHousehold(uid, message);
      return res.json({ success: true, ...result });
    }
    return res.status(400).json({ error: "unknown_action" });
  } catch (e) {
    console.error("[Push]", action, "error:", e?.message);
    return res.status(500).json({ error: "push_failed" });
  }
}
