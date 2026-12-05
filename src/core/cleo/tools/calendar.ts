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

interface CalEvent { id?: string; title?: string; date?: string; time?: string; endTime?: string; source?: string; location?: string; allDay?: boolean }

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
      message: events.map(e => `${e.date} ${e.allDay || !e.time ? "all day" : e.time}${e.endTime ? `-${e.endTime}` : ""} · ${e.title || "Event"}${e.location ? ` @ ${e.location}` : ""}`).join("\n"),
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
