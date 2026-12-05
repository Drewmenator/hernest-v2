// ─── Calendar tools ─────────────────────────────────────────────────
// get_events reads every calendar HerNest knows about. create_calendar_event
// writes to the calendar she actually uses (Google, iPhone or HerNest's own):
// HerNest's own calendar is auto with Undo; a real calendar is proposed first
// and only written after Approve, with an idempotency key so a retry can
// never create a second event.
import { loadData, saveData } from "../../firebase";
import { bus } from "../../events";
import type { ToolDef, ToolOutcome, ToolContext } from "../types";
import { DATE_PATTERN, TIME_PATTERN } from "../validate";
import { resolveTarget, TARGET_LABEL, googleWriteState, type CalendarTarget } from "../calendarTarget";
import { connectorAction } from "./http";
import {
  expandEvents, isRepeating, parseOccurrenceId, describeRepeat, makeRule, nextOccurrenceDate, weekdayOf,
  skipOccurrence, overrideOccurrence, occurrenceOn, type RepeatRule,
} from "../../repeat";
import { todayLocal } from "../../dateAwareness";

interface CalEvent {
  id?: string; title?: string; date?: string; time?: string; endTime?: string; source?: string; location?: string; allDay?: boolean; calendarId?: string;
  // HerNest's own repeating events: the saved series has `repeat`; each day
  // of it (from expandEvents) has repeats / repeatOf / repeatDate.
  repeat?: RepeatRule; repeats?: boolean; repeatOf?: string; repeatDate?: string; repeatText?: string;
}

// "13:05", "1pm", "1:30 pm" → minutes after midnight.
export function toMinutes(t?: string): number | null {
  if (!t) return null;
  const m = String(t).trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  return h < 24 && min < 60 ? h * 60 + min : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
// "Every Tuesday" inside a sentence: "every Tuesday".
const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const sayRule = (rule: RepeatRule) => lowerFirst(describeRepeat(rule));
export const fromMinutes = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;

export function formatWhen(date: string, start?: string, end?: string): string {
  const d = new Date(`${date}T12:00:00`);
  const day = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  if (!start) return `${day}, all day`;
  const fmt = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return `${h % 12 || 12}:${pad(m)}${h < 12 ? "am" : "pm"}`;
  };
  return `${day}, ${fmt(start)}${end ? `–${fmt(end)}` : ""}`;
}

// Every event between two days (inclusive). A repeating HerNest event comes
// back once for each day it falls on, with an id of "<series id>@<day>".
export async function loadAllEvents(uid: string, from: string, to: string): Promise<CalEvent[]> {
  const [own, synced] = await Promise.all([
    loadData(uid, "calendar").catch(() => null),
    loadData(uid, "calendar_synced").catch(() => null),
  ]);
  const saved = (Array.isArray(own?.events) ? own!.events : []) as CalEvent[];
  const rules = new Map(saved.filter(isRepeating).map(e => [e.id, describeRepeat(e.repeat)]));
  const a = expandEvents(saved, from, to).map(e => (e.repeatOf ? { ...e, repeatText: rules.get(e.repeatOf) || "repeats" } : e));
  const b = (Array.isArray(synced?.events) ? synced!.events : []) as CalEvent[];
  const seen = new Set<string>();
  return [...a, ...b].filter(e => {
    if (!e || !e.date) return false;
    const k = e.id || `${e.date}|${e.time}|${e.title}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

// Events on that date that overlap [start, end). Untimed events don't clash.
export function findConflicts(events: CalEvent[], date: string, start?: string, end?: string): CalEvent[] {
  const s = toMinutes(start); if (s === null) return [];
  const e = toMinutes(end) ?? s + 60;
  return events.filter(ev => {
    if (ev.date !== date || ev.allDay) return false;
    const es = toMinutes(ev.time); if (es === null) return false;
    const ee = toMinutes(ev.endTime) ?? es + 60;
    return es < e && s < ee;
  });
}

export const getEvents: ToolDef = {
  name: "get_events",
  description: "Read the household's calendar events (HerNest plus connected Google, iPhone and Outlook calendars) for a date range, to check what's on or find a free time. Use before proposing a time.",
  rung: "auto",
  readOnly: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      from: { type: "string", pattern: DATE_PATTERN, description: "First date, YYYY-MM-DD" },
      to: { type: "string", pattern: DATE_PATTERN, description: "Last date, YYYY-MM-DD (at most 14 days after from); default same as from" },
    },
    required: ["from"],
  },
  async execute(input, { uid }) {
    const from = String(input.from), to = String(input.to || input.from);
    const events = (await loadAllEvents(uid, from, to))
      .filter(e => e.date! >= from && e.date! <= to)
      .sort((x, y) => `${x.date}${x.time || ""}`.localeCompare(`${y.date}${y.time || ""}`))
      .slice(0, 40);
    if (!events.length) return { status: "ok", message: `Nothing on the calendar from ${from} to ${to}.` };
    return {
      status: "ok",
      message: events.map(e => `${e.date} ${e.allDay || !e.time ? "all day" : e.time}${e.endTime ? `-${e.endTime}` : ""} · ${e.title || "Event"}${e.location ? ` @ ${e.location}` : ""}${e.repeatText ? ` (repeats: ${lowerFirst(e.repeatText)})` : ""}${e.id ? ` [eventId=${e.id}]` : ""}`).join("\n"),
    };
  },
};

// Fills location from a place Cleo found, the end time, and where it goes.
async function prepareEvent(input: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown> | ToolOutcome> {
  const out = { ...input };
  if (out.placeId) {
    const p = ctx.run.places[String(out.placeId)];
    if (!p) return { status: "validation_failed", message: "That placeId isn't one of the places found in this conversation. Search again or use location text." };
    out.location = p.address ? `${p.name}, ${p.address}` : p.name;
    if (p.mapsUrl) out.url = p.mapsUrl;
  }
  if (out.start && !out.end) {
    const s = toMinutes(String(out.start))!;
    out.end = fromMinutes(Math.min(s + Number(out.durationMinutes || 60), 23 * 60 + 59));
  }
  if (!out.target) out.target = await resolveTarget(ctx.uid);
  if (Array.isArray(out.repeatDays) && out.repeatDays.length) {
    const rule = makeRule((out.repeatDays as string[]).map(d => DAY_CODES.indexOf(d)), out.repeatUntil as string | undefined);
    if (!rule) return { status: "validation_failed", message: "repeatDays must be weekday names like mon, tue, wed." };
    // The first day it really falls on (she may have said "every Tuesday" on a Friday).
    const first = nextOccurrenceDate({ date: String(out.date), repeat: rule }, String(out.date));
    if (!first) return { status: "validation_failed", message: "repeatUntil is before the first day it would happen. Check the dates." };
    out.date = first;
    out.repeat = rule;
    // The iPhone calendar can't take a repeating event from HerNest, so it
    // goes on HerNest's own calendar and she is told.
    if (out.target === "apple") { out.target = "hernest"; out.insteadOf = "apple"; }
  }
  delete out.repeatDays; delete out.repeatUntil;
  if (out.target === "google" && !(await googleWriteState(ctx.uid)).canWrite) {
    return { status: "permission_required", message: "Google Calendar is connected without permission for Cleo to add events. Tell her to reconnect Google in Connections, or offer to add it to the HerNest calendar instead (target hernest)." };
  }
  return out;
}

const DAY_CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function eventDetails(i: Record<string, unknown>, ctx: ToolContext): string[] {
  const rule = i.repeat as RepeatRule | undefined;
  const lines = [`${rule ? "Starts " : ""}${formatWhen(String(i.date), i.start as string | undefined, i.end as string | undefined)}`];
  if (rule) lines.push(`Repeats ${sayRule(rule)}`);
  if (i.location) lines.push(String(i.location));
  lines.push(`Adds to your ${TARGET_LABEL[(i.target as CalendarTarget) || "hernest"]}`);
  const clashes = Array.isArray(i.conflicts) ? (i.conflicts as string[]) : [];
  if (clashes.length) lines.push(`Overlaps: ${clashes.join(", ")}`);
  void ctx;
  return lines;
}

async function writeEvent(input: Record<string, unknown>, ctx: ToolContext & { idempotencyKey: string }): Promise<ToolOutcome> {
  const rule = input.repeat as RepeatRule | undefined;
  // A repeating event never goes to the iPhone calendar (it would land as a single event).
  const target = rule && input.target === "apple" ? "hernest" : (input.target as CalendarTarget) || "hernest";
  const title = String(input.title);
  const date = String(input.date);
  const start = input.start ? String(input.start) : undefined;
  const end = input.end ? String(input.end) : undefined;
  const when = rule ? `${sayRule(rule)}, starting ${formatWhen(date, start, end)}` : formatWhen(date, start, end);
  const notes = input.notes ? String(input.notes) : undefined;

  // Never write twice for one approval (a retry after a timeout, a double tap).
  const prior = ctx.run.done.find(d => d.id === ctx.idempotencyKey && !d.undone);
  if (prior) return { status: "duplicate_detected", message: `Already added: ${prior.summary}.`, undo: prior.undo };

  if (target === "google") {
    const r = await connectorAction("calendar_write", {
      provider: "google", op: "create", idempotencyKey: ctx.idempotencyKey, tz: ctx.tz,
      event: { title, date, start, end, allDay: !start, location: input.location, description: notes, url: input.url,
        ...(rule ? { repeat: { days: rule.days, ...(rule.until ? { until: rule.until } : {}) } } : {}) },
    });
    if (r.status !== "ok") return { status: r.status, message: r.message || "Google Calendar didn't take the event." };
    syncSoon(ctx.uid);
    return {
      status: "ok",
      message: `${r.duplicate ? "Already on" : "Added to"} Google Calendar: ${title}, ${when}.`,
      data: { link: r.htmlLink, eventId: r.id },
      undo: { tool: "delete_calendar_event", input: { target: "google", id: r.id } },
    };
  }

  if (target === "apple") {
    const { createDeviceEvent } = await import("../../deviceCalendar");
    const startMs = new Date(`${date}T${start || "00:00"}:00`).getTime();
    const endMs = start ? new Date(`${date}T${end || start}:00`).getTime() : startMs + 86400000;
    try {
      const id = await createDeviceEvent({ title, startDate: startMs, endDate: endMs, isAllDay: !start, location: input.location as string | undefined, description: notes, url: input.url as string | undefined });
      if (!id) return { status: "permission_required", message: "HerNest can't write to the iPhone calendar. Turn on calendar access for HerNest in iPhone Settings, or add it to the HerNest calendar instead." };
      syncSoon(ctx.uid);
      return { status: "ok", message: `Added to the iPhone calendar: ${title}, ${when}.`, undo: { tool: "delete_calendar_event", input: { target: "apple", id } } };
    } catch (e) {
      return { status: "provider_unavailable", message: `The iPhone calendar didn't take the event (${(e as Error)?.message || "error"}).` };
    }
  }

  const existing = ((await loadData(ctx.uid, "calendar"))?.events as CalEvent[]) || [];
  const event = {
    id: crypto.randomUUID(), title, date, source: "manual", allDay: !start,
    ...(start ? { time: start } : {}), ...(end ? { endTime: end } : {}),
    ...(input.location ? { location: String(input.location) } : {}),
    ...(notes ? { notes } : {}),
    ...(rule ? { repeat: rule } : {}),
    createdBy: "cleo",
    createdAt: Date.now(),
  };
  await saveData(ctx.uid, "calendar", { events: [...existing, event] });
  await bus.publish("plan.calendar.event.added", event, { userId: ctx.uid, source: "cleo" }).catch(() => {});
  const instead = input.insteadOf === "apple" || input.target === "apple" ? " It's on the HerNest calendar because Cleo can't add repeating events to the iPhone calendar yet." : "";
  return { status: "ok", message: `Added to the HerNest calendar: ${title}, ${when}.${instead}`, undo: { tool: "delete_calendar_event", input: { target: "hernest", id: event.id } } };
}

function syncSoon(uid: string) {
  import("../../connectorSync").then(m => m.syncAllConnectors(uid, true)).catch(() => {});
}

export const createCalendarEvent: ToolDef = {
  name: "create_calendar_event",
  description:
    "Put an event on her calendar (the one she uses: Google, iPhone or HerNest). Use when she asks to schedule, add, book or put something on the calendar. For a place you found with search_places, pass its placeId so the real name and address are used. For something that repeats every week (\"every Tuesday\", \"every weekday\", \"every day\"), make ONE event with repeatDays. Writing to Google or the iPhone shows her a card to approve first: until she approves, it is NOT on the calendar.",
  rung: "propose",
  rungFor: (i) => (i.target === "hernest" ? "auto" : "propose"),
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 200, description: "Event title, e.g. 'Lunch at Maru Ramen'" },
      date: { type: "string", pattern: DATE_PATTERN, description: "YYYY-MM-DD, resolved from today's date in the system prompt" },
      start: { type: "string", pattern: TIME_PATTERN, description: "Start time HH:MM, 24-hour, her local time. Omit for all-day." },
      end: { type: "string", pattern: TIME_PATTERN, description: "End time HH:MM, 24-hour. Omit to use durationMinutes." },
      durationMinutes: { type: "integer", minimum: 5, maximum: 720, description: "Length when no end is given; default 60" },
      placeId: { type: "string", maxLength: 200, description: "id of a place returned by search_places in this conversation" },
      location: { type: "string", maxLength: 300, description: "Location text when there is no placeId" },
      notes: { type: "string", maxLength: 1000, description: "Notes she asked for" },
      repeatDays: { type: "array", maxItems: 7, items: { type: "string", enum: DAY_CODES }, description: "Only for an event that repeats every week: the weekdays it falls on, e.g. [\"tue\"] for every Tuesday, mon to fri for every weekday, all seven for every day. date is then the first day (the next one of those weekdays). Omit for a one-off event." },
      repeatUntil: { type: "string", pattern: DATE_PATTERN, description: "Last day of a repeating event, YYYY-MM-DD. Omit when she gave no end." },
    },
    required: ["title", "date"],
  },
  async prepare(input, ctx) {
    const out = await prepareEvent(input, ctx);
    if ("status" in out && typeof out.status === "string" && "message" in out) return out as ToolOutcome;
    const ready = out as Record<string, unknown>;
    // Conflicts are shown, not blocking: she may want it anyway.
    const events = await loadAllEvents(ctx.uid, String(ready.date), String(ready.date));
    ready.conflicts = findConflicts(events, String(ready.date), ready.start as string | undefined, ready.end as string | undefined)
      .map(c => `${c.title || "Event"}${c.time ? ` at ${c.time}` : ""}`);
    return ready;
  },
  preview: (i) => String(i.title),
  details: eventDetails,
  execute: writeEvent,
};

// ── Undo handler (never offered to the model in Phase 1: deleting is "confirm") ──
export const deleteCalendarEvent: ToolDef = {
  name: "delete_calendar_event", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { target: { type: "string" }, id: { type: "string" } }, required: ["target", "id"] },
  async execute(input, { uid }) {
    const id = String(input.id);
    if (input.target === "google") {
      const r = await connectorAction("calendar_write", { provider: "google", op: "delete", id });
      if (r.status !== "ok") return { status: r.status, message: r.message || "Google Calendar didn't remove it." };
      syncSoon(uid);
      return { status: "ok", message: "Removed it from Google Calendar." };
    }
    if (input.target === "apple") {
      const { deleteDeviceEvent } = await import("../../deviceCalendar");
      return (await deleteDeviceEvent(id))
        ? { status: "ok", message: "Removed it from the iPhone calendar." }
        : { status: "provider_unavailable", message: "Couldn't remove it from the iPhone calendar." };
    }
    const existing = ((await loadData(uid, "calendar"))?.events as CalEvent[]) || [];
    await saveData(uid, "calendar", { events: existing.filter(e => e.id !== id) });
    return { status: "ok", message: "Removed it from the HerNest calendar." };
  },
};

// ── Move or cancel an event already on her calendar ─────────────────
// Always "confirm": she sees exactly what changes and taps Confirm. Works on
// HerNest's own calendar, Google Calendar (events synced from her Google
// account) and the iPhone calendar. Outlook, shared/subscribed calendars
// and school or email dates can't be changed from HerNest.
//
// A repeating HerNest event: "this" (the default) changes or skips only that
// day and leaves the rest; "all" changes or removes the whole series.
type Scope = "this" | "all";
type Where =
  | { kind: "hernest" | "google" | "apple"; providerId: string; calendarId?: string; label: string;
      occurrence?: string; scope?: Scope; days?: number[]; ruleText?: string }
  | { kind: "readonly"; label: string };

function whereIs(e: CalEvent, ownIds: Set<string>): Where {
  const id = e.id || "";
  if (ownIds.has(id)) return { kind: "hernest", providerId: id, label: "HerNest calendar" };
  if (id.startsWith("google_")) return { kind: "google", providerId: id.slice("google_".length), calendarId: e.calendarId, label: "Google Calendar" };
  if (id.startsWith("device_")) {
    const rest = id.slice("device_".length);
    const cut = rest.lastIndexOf("_");
    return { kind: "apple", providerId: cut > 0 ? rest.slice(0, cut) : rest, label: "iPhone calendar" };
  }
  const label = id.startsWith("outlook_") ? "Outlook" : e.source === "school" ? "the school calendar" : e.source === "email" ? "an email HerNest read" : "a calendar HerNest only reads";
  return { kind: "readonly", label };
}

async function findEvent(uid: string, eventId: string): Promise<{ event: CalEvent; where: Where; series?: CalEvent } | null> {
  const own = ((await loadData(uid, "calendar").catch(() => null))?.events as CalEvent[]) || [];
  // One day of a repeating HerNest event: "<series id>@<day>".
  const occ = parseOccurrenceId(eventId);
  const series = own.find(e => isRepeating(e) && (e.id === eventId || (occ && e.id === occ.id)));
  if (series) {
    const day = occ && series.id === occ.id ? occ.date : nextOccurrenceDate(series, todayLocal()) || series.date!;
    const event = occurrenceOn(series, day);
    if (!event) return null;
    const whole = !(occ && series.id === occ.id);   // no day given: it can only mean all of them
    return { event, series, where: { kind: "hernest", providerId: series.id!, label: "HerNest calendar", occurrence: day, ...(whole ? { scope: "all" as Scope } : {}), ruleText: describeRepeat(series.repeat) } };
  }
  const synced = ((await loadData(uid, "calendar_synced").catch(() => null))?.events as CalEvent[]) || [];
  const event = [...own, ...synced].find(e => e?.id === eventId && e.date);
  if (!event) return null;
  return { event, where: whereIs(event, new Set(own.map(e => e.id || ""))) };
}

const snapshot = (e: CalEvent) => ({ title: e.title || "Event", date: e.date!, start: e.allDay ? undefined : e.time, end: e.allDay ? undefined : e.endTime, location: e.location });
type Snap = ReturnType<typeof snapshot>;

const sayTimes = (s: Snap) => (s.start ? formatWhen(s.date, s.start, s.end).split(", ").slice(2).join(", ") : "all day");
// One day of a Google repeating event, as the sync hands it over.
const googleInstance = (id: string) => /_\d{8}(T\d{6}Z)?$/.test(id);

export const changeCalendarEvent: ToolDef = {
  name: "change_calendar_event",
  description:
    "Move or cancel an event that's already on her calendar. Get its eventId from get_events first. She always confirms on a card before anything changes. For a move, give the new date and/or start; the length stays the same unless you give an end. For an event that repeats, scope says whether it's just that day (the default) or all of them.",
  rung: "confirm",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      eventId: { type: "string", maxLength: 400, description: "eventId from get_events (for a repeating event, the one on the day she means)" },
      action: { type: "string", enum: ["move", "cancel"] },
      date: { type: "string", pattern: DATE_PATTERN, description: "New date YYYY-MM-DD (move only; default: same day)" },
      start: { type: "string", pattern: TIME_PATTERN, description: "New start HH:MM 24-hour (move only; default: same time)" },
      end: { type: "string", pattern: TIME_PATTERN, description: "New end HH:MM (move only; default: keeps the length)" },
      scope: { type: "string", enum: ["this", "all"], description: "Repeating events only. 'this' (default): only that one day changes, the rest stay. 'all': every day of it. Use 'all' only when she says all, every, always, from now on or the whole thing." },
    },
    required: ["eventId", "action"],
  },
  async prepare(input, ctx) {
    const found = await findEvent(ctx.uid, String(input.eventId));
    if (!found) return { status: "validation_failed", message: "No event with that eventId. Call get_events and use an eventId from it." };
    const { event, series } = found;
    let where = found.where;
    if (where.kind === "readonly") {
      return { status: "permission_required", message: `"${event.title}" comes from ${where.label}, which HerNest can't change. Tell her to change it there.` };
    }
    if (where.kind === "google" && !(await googleWriteState(ctx.uid)).canWrite) {
      return { status: "permission_required", message: "Google Calendar is connected without permission for Cleo to change events. Tell her to reconnect Google in Connections." };
    }
    if (input.scope === "all" && where.kind === "google" && googleInstance(where.providerId)) {
      return { status: "permission_required", message: `"${event.title}" repeats on Google Calendar. HerNest can change one day of it, not all of them. Offer to change just this one, or tell her to change the whole thing in Google Calendar.` };
    }
    const repeating = where.kind === "hernest" && !!where.occurrence;
    const scope: Scope | undefined = repeating ? (where.scope || (input.scope === "all" ? "all" : "this")) : undefined;
    if (scope) where = { ...where, scope };
    const before = snapshot(event);
    const out: Record<string, unknown> = { ...input, title: before.title, before, where };
    if (scope) out.scope = scope; else delete out.scope;
    if (input.action === "move") {
      const date = String(input.date || before.date);
      const start = (input.start as string | undefined) || before.start;
      if (!start && !input.date) return { status: "validation_failed", message: "Give a new date or start time for the move." };
      let end = input.end as string | undefined;
      if (start && !end) {
        const s0 = toMinutes(before.start), e0 = toMinutes(before.end);
        const len = s0 != null && e0 != null && e0 > s0 ? e0 - s0 : 60;
        end = fromMinutes(Math.min(toMinutes(start)! + len, 23 * 60 + 59));
      }
      if (date === before.date && start === before.start && end === before.end) return { status: "validation_failed", message: "That's the time it already has." };
      if (scope === "all" && date !== before.date) {
        // All of them to another day only makes sense for a once-a-week event.
        const days = series?.repeat?.days || [];
        if (days.length !== 1) return { status: "validation_failed", message: `"${before.title}" falls on several days a week, so Cleo can't move all of them to one new day. Change the time for all of them, move just this one, or tell her to edit it in Plan, on the calendar.` };
        where = { ...where, days: [weekdayOf(date)] };
        out.where = where;
      }
      out.after = { ...before, date, start, end };
      const others = (await loadAllEvents(ctx.uid, date, date)).filter(e => e.id !== event.id && !(scope === "all" && e.repeatOf === series?.id));
      out.conflicts = findConflicts(others, date, start, end).map(c => `${c.title || "Event"}${c.time ? ` at ${c.time}` : ""}`);
    }
    return out;
  },
  preview: (i) => {
    const w = i.where as Extract<Where, { providerId: string }>;
    const all = w.scope === "all";
    if (i.action === "cancel") return `${w.scope === "this" ? "Skip" : "Cancel"} ${all ? "every " : ""}${String(i.title)}`;
    return `Move ${all ? "every " : ""}${String(i.title)}`;
  },
  details: (i) => {
    const b = i.before as Snap, a = i.after as Snap | undefined;
    const wh = i.where as Extract<Where, { providerId: string }>;
    const w = wh.label;
    let lines: string[];
    if (wh.scope === "all") {
      const rule = wh.ruleText || "Repeats";
      lines = i.action === "cancel"
        ? [`Was: ${rule}, ${sayTimes(b)}`, `Removes every one of them from your ${w}`]
        : [`From: ${rule}, ${sayTimes(b)}`,
           `To: ${wh.days ? describeRepeat({ days: wh.days }) : rule.replace(/ until .*$/, "")}, ${sayTimes(a!)}`,
           `Changes every one of them on your ${w}`];
    } else if (wh.scope === "this") {
      lines = i.action === "cancel"
        ? [`Skips: ${formatWhen(b.date, b.start, b.end)}`, `Just this one. The other days stay on your ${w}`]
        : [`From: ${formatWhen(b.date, b.start, b.end)}`, `To: ${formatWhen(a!.date, a!.start, a!.end)}`, `Just this one. The other days stay as they are on your ${w}`];
    } else {
      lines = i.action === "cancel"
        ? [`Was: ${formatWhen(b.date, b.start, b.end)}`, `Removes it from your ${w}`]
        : [`From: ${formatWhen(b.date, b.start, b.end)}`, `To: ${formatWhen(a!.date, a!.start, a!.end)}`, `On your ${w}`];
    }
    const clashes = Array.isArray(i.conflicts) ? (i.conflicts as string[]) : [];
    if (clashes.length) lines.push(`Overlaps: ${clashes.join(", ")}`);
    return lines;
  },
  async execute(input, ctx) {
    const where = input.where as Exclude<Where, { kind: "readonly" }>;
    const before = input.before as Snap;
    const after = input.after as Snap | undefined;
    const r = await applyChange(ctx, where, before, after, input.action === "cancel" ? "cancel" : "move");
    if (r.status !== "ok") return r;
    return {
      ...r,
      undo: { tool: "restore_calendar_event", input: {
        where, before, action: input.action,
        ...(after ? { after: r.data?.afterId ? { ...after, id: r.data.afterId } : after } : {}),
        ...(r.data?.removed ? { removed: r.data.removed } : {}),
        ...(r.data?.prior ? { prior: r.data.prior } : {}),
      } },
    };
  },
};

// Firestore refuses undefined values; drop them before saving.
const clean = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

async function applyChange(
  ctx: ToolContext, where: Exclude<Where, { kind: "readonly" }>, before: Snap,
  after: Snap | undefined, action: "move" | "cancel",
): Promise<ToolOutcome> {
  const title = before.title;
  if (where.kind === "google") {
    const r = action === "cancel"
      ? await connectorAction("calendar_write", { provider: "google", op: "delete", id: where.providerId, calendarId: where.calendarId })
      : await connectorAction("calendar_write", { provider: "google", op: "update", id: where.providerId, calendarId: where.calendarId, tz: ctx.tz,
          event: { title, date: after!.date, start: after!.start, end: after!.end, allDay: !after!.start, location: before.location } });
    if (r.status !== "ok") return { status: r.status, message: r.message || "Google Calendar didn't take the change." };
    syncSoon(ctx.uid);
    return { status: "ok", message: action === "cancel" ? `Cancelled on Google Calendar: ${title}.` : `Moved on Google Calendar: ${title} to ${formatWhen(after!.date, after!.start, after!.end)}.` };
  }
  if (where.kind === "apple") {
    const dc = await import("../../deviceCalendar");
    let newId: string | null = null;
    if (action === "move") {
      const s = new Date(`${after!.date}T${after!.start || "00:00"}:00`).getTime();
      const e = after!.start ? new Date(`${after!.date}T${after!.end || after!.start}:00`).getTime() : s + 86400000;
      newId = await dc.createDeviceEvent({ title, startDate: s, endDate: e, isAllDay: !after!.start, location: before.location }).catch(() => null);
      if (!newId) return { status: "permission_required", message: "HerNest can't write to the iPhone calendar. Turn on calendar access for HerNest in iPhone Settings." };
    }
    if (!(await dc.deleteDeviceEvent(where.providerId).catch(() => false))) {
      if (newId) await dc.deleteDeviceEvent(newId).catch(() => false);
      return { status: "provider_unavailable", message: "The iPhone calendar didn't take the change." };
    }
    syncSoon(ctx.uid);
    return {
      status: "ok",
      message: action === "cancel" ? `Cancelled on the iPhone calendar: ${title}.` : `Moved on the iPhone calendar: ${title} to ${formatWhen(after!.date, after!.start, after!.end)}.`,
      data: newId ? { afterId: newId } : undefined,
    };
  }
  const existing = ((await loadData(ctx.uid, "calendar"))?.events as (CalEvent & Record<string, unknown>)[]) || [];
  const idx = existing.findIndex(e => e.id === where.providerId);
  if (idx < 0) return { status: "validation_failed", message: "That event isn't on the HerNest calendar any more." };
  const cur = existing[idx];
  const put = async (next: (CalEvent & Record<string, unknown>) | null) =>
    saveData(ctx.uid, "calendar", { events: clean(next ? existing.map((e, i) => (i === idx ? next : e)) : existing.filter((_, i) => i !== idx)) });

  // A repeating event: one day of it, or all of them.
  if (where.occurrence && isRepeating(cur)) {
    const day = where.occurrence;
    if (where.scope === "all") {
      if (action === "cancel") {
        await put(null);
        return { status: "ok", message: `Cancelled on the HerNest calendar: every ${title}.`, data: { removed: cur } };
      }
      const rule: RepeatRule = where.days ? { ...cur.repeat!, days: where.days } : cur.repeat!;
      await put({ ...cur, allDay: !after!.start, time: after!.start, endTime: after!.end, repeat: rule });
      return { status: "ok", message: `Changed on the HerNest calendar: every ${title}, now ${sayRule(rule)}, ${sayTimes(after!)}.`, data: { prior: cur } };
    }
    if (action === "cancel") {
      await put(skipOccurrence(cur, day));
      return { status: "ok", message: `Skipped on the HerNest calendar: ${title}, ${formatWhen(before.date, before.start, before.end)}. The other days stay.`, data: { prior: cur } };
    }
    await put(overrideOccurrence(cur, day, { date: after!.date, ...(after!.start ? { time: after!.start, endTime: after!.end } : { allDay: true }) }));
    return { status: "ok", message: `Moved on the HerNest calendar: ${title} from ${formatWhen(before.date, before.start, before.end)} to ${formatWhen(after!.date, after!.start, after!.end)}. The other days stay the same.`, data: { prior: cur } };
  }

  await put(action === "cancel" ? null : { ...cur, date: after!.date, allDay: !after!.start, time: after!.start, endTime: after!.end });
  return {
    status: "ok",
    message: action === "cancel" ? `Cancelled on the HerNest calendar: ${title}.` : `Moved on the HerNest calendar: ${title} to ${formatWhen(after!.date, after!.start, after!.end)}.`,
    data: action === "cancel" ? { removed: cur } : undefined,
  };
}

// Undo for change_calendar_event: put it back the way it was.
export const restoreCalendarEvent: ToolDef = {
  name: "restore_calendar_event", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { where: { type: "object" }, before: { type: "object" }, after: { type: "object" }, removed: { type: "object" }, prior: { type: "object" }, action: { type: "string" } }, required: ["where", "before", "action"] },
  async execute(input, ctx) {
    const where = input.where as Exclude<Where, { kind: "readonly" }>;
    const before = input.before as Snap;
    const after = input.after as (Snap & { id?: string }) | undefined;
    const title = before.title;
    // A repeating HerNest event that was changed in place: put the saved
    // record back exactly as it was (the rule, skipped days and all).
    const prior = input.prior as CalEvent | undefined;
    if (where.kind === "hernest" && prior && prior.id === where.providerId) {
      const existing = ((await loadData(ctx.uid, "calendar"))?.events as CalEvent[]) || [];
      const there = existing.some(e => e.id === prior.id);
      await saveData(ctx.uid, "calendar", { events: there ? existing.map(e => (e.id === prior.id ? prior : e)) : [...existing, prior] });
      return { status: "ok", message: `Put ${title} back the way it was.` };
    }
    if (input.action === "move") {
      if (where.kind === "apple" && after?.id) {
        // The move made a new iPhone event: put the old one back, remove the new one.
        const r = await applyChange(ctx, { ...where, providerId: after.id }, after, before, "move");
        return r.status === "ok" ? { status: "ok", message: `Put ${title} back to ${formatWhen(before.date, before.start, before.end)}.` } : r;
      }
      const r = await applyChange(ctx, where, before, before, "move");
      return r.status === "ok" ? { status: "ok", message: `Put ${title} back to ${formatWhen(before.date, before.start, before.end)}.` } : r;
    }
    // Undo a cancel: add it again.
    if (where.kind === "google") {
      const r = await connectorAction("calendar_write", { provider: "google", op: "create", idempotencyKey: `restore:${where.providerId}:${before.date}`, tz: ctx.tz,
        calendarId: where.calendarId, event: { title, date: before.date, start: before.start, end: before.end, allDay: !before.start, location: before.location } });
      if (r.status !== "ok") return { status: r.status, message: r.message || "Google Calendar didn't take it back." };
      syncSoon(ctx.uid);
      return { status: "ok", message: `${title} is back on Google Calendar.` };
    }
    if (where.kind === "apple") {
      const { createDeviceEvent } = await import("../../deviceCalendar");
      const s = new Date(`${before.date}T${before.start || "00:00"}:00`).getTime();
      const e = before.start ? new Date(`${before.date}T${before.end || before.start}:00`).getTime() : s + 86400000;
      const id = await createDeviceEvent({ title, startDate: s, endDate: e, isAllDay: !before.start, location: before.location }).catch(() => null);
      return id ? { status: "ok", message: `${title} is back on the iPhone calendar.` } : { status: "provider_unavailable", message: "Couldn't put it back on the iPhone calendar." };
    }
    const existing = ((await loadData(ctx.uid, "calendar"))?.events as CalEvent[]) || [];
    const removed = input.removed as CalEvent | undefined;
    const back = removed && removed.id === where.providerId ? removed
      : { id: where.providerId, title, date: before.date, source: "manual", allDay: !before.start, ...(before.start ? { time: before.start } : {}), ...(before.end ? { endTime: before.end } : {}) };
    await saveData(ctx.uid, "calendar", { events: [...existing.filter(e => e.id !== where.providerId), back] });
    return { status: "ok", message: `${title} is back on the HerNest calendar.` };
  },
};
