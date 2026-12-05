// ─── Google Calendar writes (Cleo "add to calendar") ───────────────
// Pure-ish helpers with an injected fetchImpl, used by
// POST /api/connectors?action=calendar_write.
//
// Retries are safe: every create carries a deterministic event id derived
// from the client's idempotencyKey, so a repeat POST gets 409 from Google
// and we return the existing event instead of making a second one.
//
// create/update/delete resolve to an outcome object and never throw:
//   { status: "ok", id, htmlLink, duplicate? } | { status: "permission_required", message } |
//   { status: "authorization_expired" } | { status: "validation_failed", message } |
//   { status: "provider_unavailable", message }
import crypto from "crypto";
import { zoneOr, zonedMidnight } from "./calendarEvents.js";

const API = "https://www.googleapis.com/calendar/v3";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const PERMISSION_MESSAGE = "Google Calendar needs permission for Cleo to add events. Reconnect Google in Connections.";

export class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

/** Deterministic Google event id: base32hex chars (0-9a-v), 34 long. */
export function googleEventId(idempotencyKey) {
  return "c0" + crypto.createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 32);
}

function parseDate(date) {
  if (typeof date !== "string" || !DATE_RE.test(date)) throw new ValidationError("date must be YYYY-MM-DD");
  const [y, m, d] = date.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  if (new Date(t).toISOString().slice(0, 10) !== date) throw new ValidationError("date is not a real day");
  return t;
}
function parseTime(time, field) {
  if (typeof time !== "string" || !TIME_RE.test(time)) throw new ValidationError(`${field} must be HH:MM (24h)`);
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}
// Wall-clock "YYYY-MM-DDTHH:MM:00" for a UTC-midnight day + minutes offset (no zone math).
const wall = (dayMs, minutes) => new Date(dayMs + minutes * 60000).toISOString().slice(0, 16) + ":00";
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

// A weekly repeat ({ days: [0-6, 0 = Sunday], until?: "YYYY-MM-DD" }, the same
// shape HerNest's own calendar uses) as the standard rule Google expects.
// UNTIL is the end of that day on her wall clock, so the last day is included
// wherever she lives.
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export function buildRecurrence(repeat, { allDay, tz } = {}) {
  if (!repeat || typeof repeat !== "object" || !Array.isArray(repeat.days)) throw new ValidationError("repeat needs the weekdays it falls on");
  const days = [...new Set(repeat.days)].sort((a, b) => a - b);
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new ValidationError("repeat days must be weekdays 0 (Sunday) to 6 (Saturday)");
  let rule = `RRULE:FREQ=WEEKLY;BYDAY=${days.map(d => BYDAY[d]).join(",")}`;
  if (repeat.until != null && repeat.until !== "") {
    const last = parseDate(repeat.until);
    if (allDay) rule += `;UNTIL=${ymd(last).replace(/-/g, "")}`;
    else {
      const end = new Date(zonedMidnight(ymd(last + 86400000), zoneOr(tz)).getTime() - 1000);
      rule += `;UNTIL=${end.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
    }
  }
  return [rule];
}

/** Turn Cleo's event input into a Google Calendar event body. Throws ValidationError. */
export function buildGoogleEvent({ title, date, start, end, durationMinutes, allDay, location, description, url, tz, repeat } = {}) {
  const summary = typeof title === "string" ? title.trim() : "";
  if (!summary || summary.length > 200) throw new ValidationError("title must be 1-200 characters");
  const day = parseDate(date);

  const body = { summary };
  if (location != null && location !== "") {
    if (typeof location !== "string" || location.length > 1024) throw new ValidationError("location must be text under 1024 characters");
    body.location = location.trim();
  }
  let desc = description == null ? "" : String(description).trim();
  if (url != null && url !== "") {
    if (typeof url !== "string" || !/^https?:\/\/\S+$/i.test(url.trim())) throw new ValidationError("url must be an http(s) link");
    desc = desc ? `${desc}\n\n${url.trim()}` : url.trim();
  }
  if (desc.length > 8000) throw new ValidationError("description is too long");
  if (desc) body.description = desc;

  if (allDay || start == null || start === "") {
    body.start = { date: ymd(day) };
    body.end = { date: ymd(day + 86400000) };
    if (repeat != null) body.recurrence = buildRecurrence(repeat, { allDay: true, tz });
    return body;
  }

  const startMin = parseTime(start, "start");
  let endMin;
  if (end != null && end !== "") {
    endMin = parseTime(end, "end");
    if (endMin === startMin) throw new ValidationError("end must differ from start");
    if (endMin < startMin) endMin += 24 * 60; // e.g. 22:00-01:00 runs past midnight
  } else {
    const dur = durationMinutes == null ? 60 : Number(durationMinutes);
    if (!Number.isInteger(dur) || dur < 1 || dur > 7 * 24 * 60) throw new ValidationError("durationMinutes must be a whole number of minutes (1 to 10080)");
    endMin = startMin + dur;
  }
  const timeZone = zoneOr(tz);
  body.start = { dateTime: wall(day, startMin), timeZone };
  body.end = { dateTime: wall(day, endMin), timeZone };
  if (repeat != null) body.recurrence = buildRecurrence(repeat, { allDay: false, tz });
  return body;
}

const unavailable = (message = "Google Calendar couldn't be reached. Try again in a moment.") => ({ status: "provider_unavailable", message });

// Google 403s that mean "this token/user can't write here" (vs rate limits).
function isPermission403(err) {
  const reasons = [
    ...(err?.error?.errors || []).map(e => e?.reason),
    ...(err?.error?.details || []).map(d => d?.reason),
  ].filter(Boolean);
  if (reasons.some(r => /rateLimit|quota|userRateLimit/i.test(r))) return false;
  if (reasons.some(r => /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|forbidden|requiredAccessLevel/i.test(r))) return true;
  return /insufficient|permission/i.test(String(err?.error?.message || "")) || err?.error?.status === "PERMISSION_DENIED";
}

async function mapFailure(r) {
  const err = await r.json().catch(() => ({}));
  if (r.status === 401) return { status: "authorization_expired" };
  if (r.status === 403 && isPermission403(err)) return { status: "permission_required", message: PERMISSION_MESSAGE };
  if (r.status === 400) return { status: "validation_failed", message: String(err?.error?.message || "Google rejected the event") };
  console.error("[CalendarWrite] google error:", r.status, err?.error?.message);
  return unavailable();
}

export async function createGoogleEvent(accessToken, input, { idempotencyKey, calendarId = "primary", fetchImpl = fetch } = {}) {
  try {
    if (typeof idempotencyKey !== "string" || !idempotencyKey) return { status: "validation_failed", message: "idempotencyKey is required" };
    let body;
    try { body = buildGoogleEvent(input); }
    catch (e) {
      if (e instanceof ValidationError) return { status: "validation_failed", message: e.message };
      throw e;
    }
    const id = googleEventId(idempotencyKey);
    const eventsUrl = `${API}/calendars/${encodeURIComponent(calendarId)}/events`;
    const headers = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };

    const r = await fetchImpl(eventsUrl, { method: "POST", headers, body: JSON.stringify({ ...body, id }) });
    if (r.ok) {
      const ev = await r.json().catch(() => ({}));
      return { status: "ok", id: ev.id || id, htmlLink: ev.htmlLink || null };
    }
    if (r.status !== 409) return await mapFailure(r);

    // 409 = this id already exists: a retry of a create that already landed.
    const g = await fetchImpl(`${eventsUrl}/${id}`, { headers });
    if (!g.ok) return await mapFailure(g);
    const existing = await g.json().catch(() => ({}));
    if (existing.status === "cancelled") {
      // Deleted events keep their id; restore it rather than report a ghost.
      const p = await fetchImpl(`${eventsUrl}/${id}`, {
        method: "PUT", headers, body: JSON.stringify({ ...body, id, status: "confirmed" }),
      });
      if (!p.ok) return await mapFailure(p);
      const restored = await p.json().catch(() => ({}));
      return { status: "ok", id, htmlLink: restored.htmlLink || existing.htmlLink || null, duplicate: true };
    }
    return { status: "ok", id, htmlLink: existing.htmlLink || null, duplicate: true };
  } catch (e) {
    console.error("[CalendarWrite] create failed:", e?.message);
    return unavailable();
  }
}

/** Move or rename an existing event (PATCH): the full new title/date/times. */
export async function updateGoogleEvent(accessToken, id, input, { calendarId = "primary", fetchImpl = fetch } = {}) {
  try {
    if (typeof id !== "string" || !id) return { status: "validation_failed", message: "id is required" };
    let body;
    try { body = buildGoogleEvent(input); }
    catch (e) {
      if (e instanceof ValidationError) return { status: "validation_failed", message: e.message };
      throw e;
    }
    const r = await fetchImpl(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (r.status === 404 || r.status === 410) return { status: "validation_failed", message: "That event isn't on Google Calendar any more." };
    if (!r.ok) return await mapFailure(r);
    const ev = await r.json().catch(() => ({}));
    return { status: "ok", id: ev.id || id, htmlLink: ev.htmlLink };
  } catch (e) {
    console.error("[CalendarWrite] update failed:", e?.message);
    return unavailable();
  }
}

export async function deleteGoogleEvent(accessToken, id, { calendarId = "primary", fetchImpl = fetch } = {}) {
  try {
    if (typeof id !== "string" || !id) return { status: "validation_failed", message: "id is required" };
    const r = await fetchImpl(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (r.ok || r.status === 204 || r.status === 404 || r.status === 410) return { status: "ok" };
    if (r.status === 401) return { status: "authorization_expired" };
    if (r.status === 403 && isPermission403(await r.json().catch(() => ({})))) {
      return { status: "permission_required", message: PERMISSION_MESSAGE };
    }
    return unavailable();
  } catch (e) {
    console.error("[CalendarWrite] delete failed:", e?.message);
    return unavailable();
  }
}
