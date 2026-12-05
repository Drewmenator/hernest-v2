// ─── Push sender (server) ──────────────────────────────────────────
// Sends FCM notifications to a user's registered devices and prunes tokens
// FCM reports as dead. Import from cron/event handlers; not a route itself.
import { getMessaging } from "firebase-admin/messaging";
import { adminDb } from "./secure.js";
import { isBirthdayToday, turningAge, daysUntilBirthday, todayISO } from "./dates.js";
import { daysUntilDue, nextDueDate, billIsFor } from "./bills.js";
import { readHouseholdItems } from "./householdItems.js";
import { taskIsFor, asksAwaiting } from "./tasks.js";
import { morningLine, eveningLine, weeklyLine } from "./pushMessages.js";
import { expandEvents } from "./repeat.js";

// Send one notification to every device registered under users/{uid}/devices.
// Returns { sent, pruned }. Safe to call when the user has no devices.
export async function sendPushToUser(uid, { title, body, data = {} }) {
  const snap = await adminDb.collection(`users/${uid}/devices`).get();
  const tokens = snap.docs.map(d => d.id).filter(Boolean);
  if (!tokens.length) return { sent: 0, pruned: 0 };

  // FCM data payload values must be strings.
  const stringData = Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, String(v)])
  );

  const res = await getMessaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    data: stringData,
    apns: { payload: { aps: { sound: "default" } } },
  });

  // Remove tokens FCM says are no longer valid so we don't keep retrying them.
  let pruned = 0;
  await Promise.all(res.responses.map(async (r, i) => {
    if (r.success) return;
    const code = r.error?.code || "";
    if (code.includes("registration-token-not-registered") || code.includes("invalid-argument")) {
      pruned++;
      await adminDb.doc(`users/${uid}/devices/${tokens[i]}`).delete().catch(() => {});
    }
  }));

  return { sent: res.successCount, pruned };
}

// calendar_synced is household-scoped (partners' data under the primary uid).
async function ownerFor(uid) {
  try {
    const link = await adminDb.doc(`users/${uid}/data/household_link`).get();
    return (link.exists ? link.data()?.primaryUid : null) || uid;
  } catch { return uid; }
}

async function docData(path) {
  try { return (await adminDb.doc(path).get()).data() || {}; } catch { return {}; }
}

// Everyone with a birthday the user tracks: household family roster (has full
// DOBs) + profile kids/parents/inlaws/partner + circle contacts. Deduped by
// name, preferring a full "YYYY-MM-DD" so we can compute the age they turn.
// family/circle are household-scoped, so read them from the household owner.
async function birthdayPeople(uid) {
  const owner = await ownerFor(uid);
  const map = new Map();
  const add = (name, date) => {
    if (!name || !date) return;
    const key = String(name).trim().toLowerCase();
    const cur = map.get(key);
    if (!cur || (String(date).length >= 10 && String(cur.date).length < 10)) map.set(key, { name, date });
  };
  const family = await docData(`users/${owner}/data/family`);
  for (const m of (family.members || [])) add(m?.name, m?.birthDate || m?.birthday);
  const profile = await docData(`users/${uid}/data/profile`);
  for (const k of (profile.kids || profile.children || [])) add(k?.name, k?.birthDate || k?.birthday);
  for (const p of (profile.parents || [])) add(p?.name, p?.birthday);
  for (const p of (profile.inlaws || [])) add(p?.name, p?.birthday);
  if (profile.partner) add(profile.partner.name, profile.partner.birthday);
  const circle = await docData(`users/${owner}/data/circle`);
  for (const c of (circle.contacts || [])) add(c?.name, c?.birthday);
  return [...map.values()];
}

// ── What's on the household's plate ────────────────────────────────
const addDaysISO = (iso, n) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const taskDone = t => t?.status === "done" || t?.status === "completed" || t?.state === "done";

// The user's own money setting (profile is personal, so a partner's pushes
// use the partner's choice) and which optional pushes they want.
//   profile.currency        ISO code, missing means USD
//   profile.eveningPush     true turns on "Tomorrow, sorted" (off by default)
//   profile.weeklyRecapPush false turns off the Sunday recap (on by default)
export async function pushPrefs(uid) {
  const profile = await docData(`users/${uid}/data/profile`);
  return {
    currency: typeof profile.currency === "string" && profile.currency ? profile.currency : "USD",
    evening: profile.eveningPush === true,
    weekly: profile.weeklyRecapPush !== false,
  };
}

// Events she added in the app (calendar) plus synced ones (calendar_synced),
// both household-scoped. The same event in both shows once. A repeating
// HerNest event shows on each day it falls on from `from` to `to`.
async function householdEvents(owner, from, to) {
  const [manual, synced] = await Promise.all([
    docData(`users/${owner}/data/calendar`),
    docData(`users/${owner}/data/calendar_synced`),
  ]);
  const seen = new Set();
  const out = [];
  for (const e of [...expandEvents(manual.events || [], from, to), ...(synced.events || [])]) {
    if (!e || typeof e.date !== "string" || !e.title) continue;
    const date = e.date.slice(0, 10);
    const time = typeof e.time === "string" && /^\d{1,2}:\d{2}/.test(e.time) ? e.time.slice(0, 5).padStart(5, "0") : undefined;
    const key = `${date}|${time || ""}|${String(e.title).trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: String(e.title), date, time });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time || "").localeCompare(b.time || ""));
}

// Bills that are this user's to pay, with days until due (negative = overdue).
function billsFor(bills, uid, now) {
  return bills
    // "Who pays": a bill set to one person only shows in that person's digest.
    .filter(b => billIsFor(b, uid))
    .map(b => {
      const days = daysUntilDue(b, now);
      // Autopay isn't paid until someone confirms it. Once its date has
      // passed it asks for a check; if they said it didn't go through
      // (autopayFailed on this repeat) it is simply overdue.
      const failed = !!b.autopay && b.autopayFailed === nextDueDate(b, now);
      const autopay = !!b.autopay && !failed;
      return { name: b.name, amount: b.amount, days, autopay, check: autopay && days != null && days < 0 };
    })
    .filter(b => b.days != null)
    .sort((a, b) => a.days - b.days);
}

// Morning digest: leads with the one thing that matters today (first timed
// event, a bill due, a birthday), then a short count of the rest. Wording is
// in _lib/pushMessages.js. One tap opens the briefing.
export async function buildBriefingLine(uid, now = new Date()) {
  const owner = await ownerFor(uid);
  const today = todayISO(now);
  const day = { currency: "USD" };
  try { day.currency = (await pushPrefs(uid)).currency; } catch { /* default */ }
  try {
    day.events = (await householdEvents(owner, today, today)).filter(e => e.date === today);
  } catch { /* skip */ }
  try {
    const tasks = await readHouseholdItems(adminDb, owner, "tasks");
    // A task given to someone else only counts for them once they accept it.
    day.tasksDue = tasks.filter(t => t?.dueDate === today && !taskDone(t) && taskIsFor(t, uid));
    // Until then the person asked gets a nudge to answer (never the asker).
    day.asks = asksAwaiting(tasks, uid);
  } catch { /* skip */ }
  try {
    const school = ((await docData(`users/${owner}/data/school`)).events) || [];
    day.school = school.filter(e => {
      const d = e.actionDeadline || e.date;
      if (!d || !e.requiresAction) return false;
      const days = Math.round((new Date(d).getTime() - new Date(today).getTime()) / 86400000);
      return days >= 0 && days <= 3;
    });
  } catch { /* skip */ }
  try {
    day.bills = billsFor(await readHouseholdItems(adminDb, owner, "bills"), uid, now).filter(b => b.days <= 5);
  } catch { /* skip */ }
  try {
    // Waiting in "From your email" (school forms, RSVPs, payments due).
    const items = ((await docData(`users/${uid}/data/mail_inbox`)).items) || [];
    day.mailWaiting = items.filter(t => t?.status === "pending").length;
  } catch { /* skip */ }
  try {
    const people = await birthdayPeople(uid);
    day.birthdaysToday = people.filter(p => isBirthdayToday(p.date, now)).map(p => ({ name: p.name, age: turningAge(p.date, now) }));
    day.birthdaysSoon = people
      .map(p => ({ name: p.name, days: daysUntilBirthday(p.date, now) }))
      .filter(p => p.days != null && p.days > 0 && p.days <= 7)
      .sort((a, b) => a.days - b.days)
      .slice(0, 1);
  } catch { /* skip */ }
  return morningLine(day);
}

// Send the morning digest push. Reused by the cron and the manual test action.
export async function sendMorningBriefingTo(uid, now = new Date()) {
  const body = await buildBriefingLine(uid, now);
  return sendPushToUser(uid, { title: "Good morning ☀️", body, data: { screen: "briefing" } });
}

// Evening "Tomorrow, sorted": tomorrow in short, plus anything due today
// that's still open. Null when there's nothing to say (no push goes out).
export async function buildEveningLine(uid, now = new Date()) {
  const owner = await ownerFor(uid);
  const today = todayISO(now);
  const tomorrow = addDaysISO(today, 1);
  const eve = { currency: "USD" };
  try { eve.currency = (await pushPrefs(uid)).currency; } catch { /* default */ }
  try {
    eve.events = (await householdEvents(owner, tomorrow, tomorrow)).filter(e => e.date === tomorrow);
  } catch { /* skip */ }
  try {
    const mine = (await readHouseholdItems(adminDb, owner, "tasks")).filter(t => !taskDone(t) && taskIsFor(t, uid));
    eve.tasks = mine.filter(t => t?.dueDate === tomorrow);
    eve.openTasks = mine.filter(t => t?.dueDate === today);
  } catch { /* skip */ }
  try {
    // Autopay bills look after themselves; only ones she has to pay.
    const bills = billsFor(await readHouseholdItems(adminDb, owner, "bills"), uid, now).filter(b => !b.autopay);
    eve.bills = bills.filter(b => b.days === 1);
    eve.openBills = bills.filter(b => b.days === 0);
  } catch { /* skip */ }
  return eveningLine(eve);
}

export async function sendEveningRecapTo(uid, now = new Date()) {
  const body = await buildEveningLine(uid, now);
  if (!body) return { sent: 0, pruned: 0, skipped: "nothing_to_say" };
  return sendPushToUser(uid, { title: "Tomorrow, sorted", body, data: { screen: "home" } });
}

// Weekly "Handled" recap: what the household got done in the last seven days,
// from what's already saved (bill payments, finished tasks, events added).
// `now` is the user's wall clock (for dates); `realNow` is the true instant,
// because a task's completedAt is a real timestamp.
export async function buildWeeklyLine(uid, now = new Date(), realNow = new Date()) {
  const owner = await ownerFor(uid);
  const today = todayISO(now);
  const from = addDaysISO(today, -6);
  const week = { currency: "USD" };
  try { week.currency = (await pushPrefs(uid)).currency; } catch { /* default */ }
  try {
    const since = realNow.getTime() - 7 * 86400000;
    const tasks = await readHouseholdItems(adminDb, owner, "tasks");
    week.tasksDone = tasks.filter(t => taskDone(t) && typeof t.completedAt === "number" && t.completedAt >= since && t.completedAt <= realNow.getTime()).length;
  } catch { /* skip */ }
  try {
    const bills = await readHouseholdItems(adminDb, owner, "bills");
    let count = 0, total = 0;
    for (const b of bills) for (const p of (b?.payments || [])) {
      if (typeof p?.paidOn !== "string" || p.paidOn < from || p.paidOn > today) continue;
      count++;
      const amt = Number(p.amount ?? b.amount);
      if (amt > 0) total += amt;
    }
    week.billsPaid = count;
    week.paidTotal = total;
  } catch { /* skip */ }
  try {
    // Events added this week: ones made in HerNest (by hand or by Cleo) carry
    // createdAt. Older events don't, and then events just aren't mentioned.
    const since = realNow.getTime() - 7 * 86400000;
    const made = (await docData(`users/${owner}/data/calendar`)).events || [];
    week.eventsAdded = made.filter(e => e && e.title && typeof e.createdAt === "number" && e.createdAt >= since && e.createdAt <= realNow.getTime()).length;
  } catch { /* skip */ }
  return weeklyLine(week);
}

// Sunday carries one push at most. When she also has "Tomorrow, sorted" on,
// the recap brings tomorrow along (and the evening push stays quiet that day,
// see cron.js). A week with nothing done still gets tomorrow, under its own title.
export async function buildSundayPush(uid, now = new Date(), realNow = new Date(), { withTomorrow = false } = {}) {
  const week = await buildWeeklyLine(uid, now, realNow);
  const tomorrow = withTomorrow ? await buildEveningLine(uid, now) : null;
  return combineSundayPush(week, tomorrow);
}

export function combineSundayPush(week, tomorrow) {
  if (week && tomorrow) return { title: "Handled", body: `${week} ${tomorrow}` };
  if (week) return { title: "Handled", body: week };
  if (tomorrow) return { title: "Tomorrow, sorted", body: tomorrow };
  return null;
}

export async function sendWeeklyRecapTo(uid, now = new Date(), realNow = new Date(), opts = {}) {
  const push = await buildSundayPush(uid, now, realNow, opts);
  if (!push) return { sent: 0, pruned: 0, skipped: "nothing_to_say" };
  // The recap opens the in-app "Handled" screen (the same facts, in full);
  // tomorrow on its own opens Today. Older app versions treat a screen they
  // don't know as Today.
  return sendPushToUser(uid, { ...push, data: { screen: push.title === "Handled" ? "handled" : "home" } });
}

// Celebratory birthday push(es) for anyone whose birthday is today. A tap
// opens Your family (birthdays live there now; "circle" is retired). Deduped by
// name+year in users/{uid}/data/push_state so a re-run can't double-send.
export async function sendBirthdayPushes(uid, now = new Date()) {
  const todays = (await birthdayPeople(uid)).filter(p => isBirthdayToday(p.date, now));
  if (!todays.length) return { sent: 0 };
  const yr = now.getFullYear();
  const stateRef = adminDb.doc(`users/${uid}/data/push_state`);
  const prevSent = (await docData(`users/${uid}/data/push_state`)).birthdaySent || {};
  // Prune to this year only so the map doesn't grow unbounded.
  const nextSent = Object.fromEntries(Object.entries(prevSent).filter(([k]) => k.endsWith(`:${yr}`)));
  let sent = 0;
  for (const p of todays) {
    // Firestore map keys can't contain . $ [ ] / # — sanitize the name so the
    // dedup write never fails on a name like "Dr. Smith" or "Ann/Marie".
    const key = `${String(p.name).replace(/[.$[\]/#]/g, "_")}:${yr}`;
    if (nextSent[key]) continue;
    const age = turningAge(p.date, now);
    const body = age != null ? `${p.name} turns ${age} today 🎂` : `It's ${p.name}'s birthday today 🎂`;
    const r = await sendPushToUser(uid, { title: "Happy birthday!", body, data: { screen: "family" } });
    if (r.sent > 0) { sent += r.sent; nextSent[key] = true; }
  }
  // Never let a state-write error abort the caller (which would skip the digest).
  if (sent) { try { await stateRef.set({ birthdaySent: nextSent }, { merge: true }); } catch (e) { console.error("[Push] push_state write failed:", uid, e?.message); } }
  return { sent };
}

// All uids in a user's household (primary + partners), for cross-notifying.
// Membership: a partner's users/{uid}/data/household_link points at primaryUid.
export async function householdMemberUids(uid) {
  const link = await docData(`users/${uid}/data/household_link`);
  const primaryUid = link.primaryUid || uid;
  const members = new Set([primaryUid]);
  try {
    // household_link docs live in the per-user `data` subcollection; only they
    // carry primaryUid, so a collection-group filter returns just those.
    const snap = await adminDb.collectionGroup("data").where("primaryUid", "==", primaryUid).get();
    for (const d of snap.docs) {
      if (d.id !== "household_link") continue;
      const memberUid = d.ref.parent.parent?.id;
      if (memberUid) members.add(memberUid);
    }
  } catch { /* no index / solo user — just the primary */ }
  return [...members];
}

// Notify every household member EXCEPT the actor of something they did.
export async function notifyHousehold(actorUid, { title, body, data }) {
  const members = await householdMemberUids(actorUid);
  let sent = 0;
  for (const m of members) {
    if (m === actorUid) continue;
    try { sent += (await sendPushToUser(m, { title, body, data })).sent; } catch { /* skip */ }
  }
  return { sent };
}

// Everything a user should get in the morning: birthday celebrations first,
// then the digest. Used by the daily cron.
export async function sendDailyPushesTo(uid, now = new Date()) {
  // Isolate the two: a failure in one (e.g. a birthday state-write error) must
  // never stop the other from sending. This was the cause of "got the birthday
  // push but not the morning brief".
  let birthday = 0, digest = 0;
  try { birthday = (await sendBirthdayPushes(uid, now)).sent; }
  catch (e) { console.error("[Push] birthday failed:", uid, e?.message); }
  try { digest = (await sendMorningBriefingTo(uid, now)).sent; }
  catch (e) { console.error("[Push] digest failed:", uid, e?.message); }
  return { birthday, digest };
}
