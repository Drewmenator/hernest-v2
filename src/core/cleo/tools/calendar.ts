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

interface CalEvent { id?: string; title?: string; date?: string; time?: string; endTime?: string; source?: string; location?: string; allDay?: boolean; calendarId?: string }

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

export async function loadAllEvents(uid: string): Promise<CalEvent[]> {
  const [own, synced] = await Promise.all([
    loadData(uid, "calendar").catch(() => null),
    loadData(uid, "calendar_synced").catch(() => null),
  ]);
  const a = (Array.isArray(own?.events) ? own!.events : []) as CalEvent[];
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
    const events = (await loadAllEvents(uid))
      .filter(e => e.date! >= from && e.date! <= to)
      .sort((x, y) => `${x.date}${x.time || ""}`.localeCompare(`${y.date}${y.time || ""}`))
      .slice(0, 40);
    if (!events.length) return { status: "ok", message: `Nothing on the calendar from ${from} to ${to}.` };
    return {
      status: "ok",
      message: events.map(e => `${e.date} ${e.allDay || !e.time ? "all day" : e.time}${e.endTime ? `-${e.endTime}` : ""} · ${e.title || "Event"}${e.location ? ` @ ${e.location}` : ""}${e.id ? ` [eventId=${e.id}]` : ""}`).join("\n"),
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
  if (out.target === "google" && !(await googleWriteState(ctx.uid)).canWrite) {
    return { status: "permission_required", message: "Google Calendar is connected without permission for Cleo to add events. Tell her to reconnect Google in Connections, or offer to add it to the HerNest calendar instead (target hernest)." };
  }
  return out;
}

function eventDetails(i: Record<string, unknown>, ctx: ToolContext): string[] {
  const lines = [formatWhen(String(i.date), i.start as string | undefined, i.end as string | undefined)];
  if (i.location) lines.push(String(i.location));
  lines.push(`Adds to your ${TARGET_LABEL[(i.target as CalendarTarget) || "hernest"]}`);
  const clashes = Array.isArray(i.conflicts) ? (i.conflicts as string[]) : [];
  if (clashes.length) lines.push(`Overlaps: ${clashes.join(", ")}`);
  void ctx;
  return lines;
}

async function writeEvent(input: Record<string, unknown>, ctx: ToolContext & { idempotencyKey: string }): Promise<ToolOutcome> {
  const target = (input.target as CalendarTarget) || "hernest";
  const title = String(input.title);
  const date = String(input.date);
  const start = input.start ? String(input.start) : undefined;
  const end = input.end ? String(input.end) : undefined;
  const when = formatWhen(date, start, end);
  const notes = input.notes ? String(input.notes) : undefined;

  // Never write twice for one approval (a retry after a timeout, a double tap).
  const prior = ctx.run.done.find(d => d.id === ctx.idempotencyKey && !d.undone);
  if (prior) return { status: "duplicate_detected", message: `Already added: ${prior.summary}.`, undo: prior.undo };

  if (target === "google") {
    const r = await connectorAction("calendar_write", {
      provider: "google", op: "create", idempotencyKey: ctx.idempotencyKey, tz: ctx.tz,
      event: { title, date, start, end, allDay: !start, location: input.location, description: notes, url: input.url },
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
    createdBy: "cleo",
    createdAt: Date.now(),
  };
  await saveData(ctx.uid, "calendar", { events: [...existing, event] });
  await bus.publish("plan.calendar.event.added", event, { userId: ctx.uid, source: "cleo" }).catch(() => {});
  return { status: "ok", message: `Added to the HerNest calendar: ${title}, ${when}.`, undo: { tool: "delete_calendar_event", input: { target: "hernest", id: event.id } } };
}

function syncSoon(uid: string) {
  import("../../connectorSync").then(m => m.syncAllConnectors(uid, true)).catch(() => {});
}

export const createCalendarEvent: ToolDef = {
  name: "create_calendar_event",
  description:
    "Put an event on her calendar (the one she uses: Google, iPhone or HerNest). Use when she asks to schedule, add, book or put something on the calendar. For a place you found with search_places, pass its placeId so the real name and address are used. Writing to Google or the iPhone shows her a card to approve first: until she approves, it is NOT on the calendar.",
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
    },
    required: ["title", "date"],
  },
  async prepare(input, ctx) {
    const out = await prepareEvent(input, ctx);
    if ("status" in out && typeof out.status === "string" && "message" in out) return out as ToolOutcome;
    const ready = out as Record<string, unknown>;
    // Conflicts are shown, not blocking: she may want it anyway.
    const events = await loadAllEvents(ctx.uid);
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
type Where = { kind: "hernest" | "google" | "apple"; providerId: string; calendarId?: string; label: string } | { kind: "readonly"; label: string };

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

async function findEvent(uid: string, eventId: string): Promise<{ event: CalEvent; where: Where } | null> {
  const own = ((await loadData(uid, "calendar").catch(() => null))?.events as CalEvent[]) || [];
  const all = await loadAllEvents(uid);
  const event = all.find(e => e.id === eventId);
  if (!event) return null;
  return { event, where: whereIs(event, new Set(own.map(e => e.id || ""))) };
}

const snapshot = (e: CalEvent) => ({ title: e.title || "Event", date: e.date!, start: e.allDay ? undefined : e.time, end: e.allDay ? undefined : e.endTime, location: e.location });

export const changeCalendarEvent: ToolDef = {
  name: "change_calendar_event",
  description:
    "Move or cancel an event that's already on her calendar. Get its eventId from get_events first. She always confirms on a card before anything changes. For a move, give the new date and/or start; the length stays the same unless you give an end.",
  rung: "confirm",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      eventId: { type: "string", maxLength: 400, description: "eventId from get_events" },
      action: { type: "string", enum: ["move", "cancel"] },
      date: { type: "string", pattern: DATE_PATTERN, description: "New date YYYY-MM-DD (move only; default: same day)" },
      start: { type: "string", pattern: TIME_PATTERN, description: "New start HH:MM 24-hour (move only; default: same time)" },
      end: { type: "string", pattern: TIME_PATTERN, description: "New end HH:MM (move only; default: keeps the length)" },
    },
    required: ["eventId", "action"],
  },
  async prepare(input, ctx) {
    const found = await findEvent(ctx.uid, String(input.eventId));
    if (!found) return { status: "validation_failed", message: "No event with that eventId. Call get_events and use an eventId from it." };
    const { event, where } = found;
    if (where.kind === "readonly") {
      return { status: "permission_required", message: `"${event.title}" comes from ${where.label}, which HerNest can't change. Tell her to change it there.` };
    }
    if (where.kind === "google" && !(await googleWriteState(ctx.uid)).canWrite) {
      return { status: "permission_required", message: "Google Calendar is connected without permission for Cleo to change events. Tell her to reconnect Google in Connections." };
    }
    const before = snapshot(event);
    const out: Record<string, unknown> = { ...input, title: before.title, before, where };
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
      out.after = { ...before, date, start, end };
      const others = (await loadAllEvents(ctx.uid)).filter(e => e.id !== event.id);
      out.conflicts = findConflicts(others, date, start, end).map(c => `${c.title || "Event"}${c.time ? ` at ${c.time}` : ""}`);
    }
    return out;
  },
  preview: (i) => `${i.action === "cancel" ? "Cancel" : "Move"} ${String(i.title)}`,
  details: (i) => {
    const b = i.before as ReturnType<typeof snapshot>, a = i.after as ReturnType<typeof snapshot> | undefined;
    const w = (i.where as { label: string }).label;
    const lines = i.action === "cancel"
      ? [`Was: ${formatWhen(b.date, b.start, b.end)}`, `Removes it from your ${w}`]
      : [`From: ${formatWhen(b.date, b.start, b.end)}`, `To: ${formatWhen(a!.date, a!.start, a!.end)}`, `On your ${w}`];
    const clashes = Array.isArray(i.conflicts) ? (i.conflicts as string[]) : [];
    if (clashes.length) lines.push(`Overlaps: ${clashes.join(", ")}`);
    return lines;
  },
  async execute(input, ctx) {
    const where = input.where as Exclude<Where, { kind: "readonly" }>;
    const before = input.before as ReturnType<typeof snapshot>;
    const after = input.after as ReturnType<typeof snapshot> | undefined;
    const r = await applyChange(ctx, where, before, after, input.action === "cancel" ? "cancel" : "move");
    if (r.status !== "ok") return r;
    return {
      ...r,
      undo: { tool: "restore_calendar_event", input: {
        where, before, action: input.action,
        ...(after ? { after: r.data?.afterId ? { ...after, id: r.data.afterId } : after } : {}),
        ...(r.data?.removed ? { removed: r.data.removed } : {}),
      } },
    };
  },
};

async function applyChange(
  ctx: ToolContext, where: Exclude<Where, { kind: "readonly" }>, before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot> | undefined, action: "move" | "cancel",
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
  const next = action === "cancel"
    ? existing.filter((_, i) => i !== idx)
    : existing.map((e, i) => (i === idx ? { ...e, date: after!.date, allDay: !after!.start, time: after!.start, endTime: after!.end } : e));
  await saveData(ctx.uid, "calendar", { events: next });
  return {
    status: "ok",
    message: action === "cancel" ? `Cancelled on the HerNest calendar: ${title}.` : `Moved on the HerNest calendar: ${title} to ${formatWhen(after!.date, after!.start, after!.end)}.`,
    data: action === "cancel" ? { removed: existing[idx] } : undefined,
  };
}

// Undo for change_calendar_event: put it back the way it was.
export const restoreCalendarEvent: ToolDef = {
  name: "restore_calendar_event", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { where: { type: "object" }, before: { type: "object" }, after: { type: "object" }, removed: { type: "object" }, action: { type: "string" } }, required: ["where", "before", "action"] },
  async execute(input, ctx) {
    const where = input.where as Exclude<Where, { kind: "readonly" }>;
    const before = input.before as ReturnType<typeof snapshot>;
    const after = input.after as (ReturnType<typeof snapshot> & { id?: string }) | undefined;
    const title = before.title;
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
