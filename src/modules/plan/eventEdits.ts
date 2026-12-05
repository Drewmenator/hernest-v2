// ─── Adding, changing and removing HerNest calendar events (pure) ───
// What the event form in Plan > Calendar saves. Everything here takes the
// saved list and returns the new one; WeekView does the reading and writing.
//
// A repeating event is one saved record (see core/repeat.ts). Changing or
// removing one of its days is either "this" (only that day: a skipped date
// or a one-off change on the record) or "all" (the record itself).
import {
  makeRule, choiceOf, nextOccurrenceDate, weekdayOf, isRepeating, occurrenceOn,
  skipOccurrence, overrideOccurrence, restoreOccurrence,
  WEEKDAYS, EVERY_DAY, type RepeatChoice, type RepeatRule, type RepeatOverride,
} from "../../core/repeat";
import type { CalEvent } from "./useCalendarEvents";

export interface EventDraft {
  title: string;
  date: string;          // the day, or the first day of a repeating event
  time: string;          // "" = all day
  who: string;
  repeat: RepeatChoice;
  days: number[];        // for "Every week on …"
  until: string;         // "" = no end
  skipHolidays?: boolean; // only set for events that carry the choice (the school run)
}

// "single": a plain event. "this" / "all": one day, or every day, of a repeating one.
export type EditScope = "single" | "this" | "all";
export interface EditTarget { id: string; scope: EditScope; date?: string }

export const emptyDraft = (date: string): EventDraft => ({ title: "", date, time: "", who: "", repeat: "never", days: [], until: "" });

// The weekdays the draft repeats on (an empty weekly pick falls back to the
// weekday of its date, so "Every week" alone means that day each week).
export function draftDays(d: EventDraft): number[] {
  if (d.repeat === "weekdays") return WEEKDAYS;
  if (d.repeat === "daily") return EVERY_DAY;
  if (d.repeat === "weekly") return d.days.length ? d.days : d.date ? [weekdayOf(d.date)] : [];
  return [];
}

export function draftRule(d: EventDraft, keep: Partial<RepeatRule> = {}): RepeatRule | null {
  if (d.repeat === "never") return null;
  const extra: Partial<RepeatRule> = { ...keep };
  if (d.skipHolidays !== undefined) extra.skipSchoolHolidays = d.skipHolidays;
  return makeRule(draftDays(d), d.until || null, extra);
}

// An end date before the first day would make an event that never happens.
export function draftProblem(d: EventDraft): string | null {
  if (!d.title.trim()) return "Give it a name.";
  if (!d.date) return "Pick a day.";
  if (d.repeat !== "never" && d.until && d.until < d.date) return "The end date is before it starts.";
  const rule = draftRule(d);
  if (rule && !nextOccurrenceDate({ date: d.date, repeat: rule }, d.date)) return "It ends before its first day. Pick a later end date.";
  return null;
}

const timing = (time: string) => (time ? { allDay: false, time } : { allDay: true });

// Same shape Plan has always saved for an event added by hand, plus `repeat`
// when it repeats. A repeating event starts on the first day it falls on.
export function newEvent(d: EventDraft, uid: string, now: number = Date.now(), id: string = crypto.randomUUID()): CalEvent {
  const rule = draftRule(d);
  const date = rule ? nextOccurrenceDate({ date: d.date, repeat: rule }, d.date) || d.date : d.date;
  return {
    id, title: d.title.trim(), date, source: "manual", ...timing(d.time),
    ...(d.who ? { child: d.who } : {}),
    ...(rule ? { repeat: rule } : {}),
    createdAt: now, createdBy: uid,
  };
}

// The form filled in from what's saved. For "this", it shows that one day.
export function draftFor(event: CalEvent, scope: EditScope, date?: string): EventDraft {
  const shown = scope === "this" && date ? occurrenceOn(event, date) || event : event;
  const rule = event.repeat;
  const choice = scope === "this" ? "never" : choiceOf(rule);
  return {
    title: shown.title || "", date: (shown.date || "").slice(0, 10), time: shown.allDay ? "" : shown.time || "", who: event.child || "",
    repeat: choice, days: choice === "weekly" ? [...(rule?.days || [])] : [], until: scope === "this" ? "" : rule?.until || "",
    ...(scope !== "this" && rule && rule.skipSchoolHolidays !== undefined ? { skipHolidays: !!rule.skipSchoolHolidays } : {}),
  };
}

const minutes = (t?: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
// A new start keeps the old length when the event had an end time.
function shiftedEnd(oldStart?: string, oldEnd?: string, newStart?: string): string | undefined {
  const a = minutes(oldStart), b = minutes(oldEnd), c = minutes(newStart);
  if (a == null || b == null || c == null || b <= a) return undefined;
  return hhmm(Math.min(c + (b - a), 23 * 60 + 59));
}

function withTiming(event: CalEvent, time: string): CalEvent {
  const next = { ...event };
  const old = event;
  if (!time) { next.allDay = true; delete next.time; delete next.endTime; return next; }
  const end = time === old.time ? old.endTime : shiftedEnd(old.time, old.endTime, time);
  next.allDay = false; next.time = time;
  if (end) next.endTime = end; else delete next.endTime;
  return next;
}

// The whole record from the form (a plain event, or "all of them").
function rewrite(event: CalEvent, d: EventDraft): CalEvent {
  const next = withTiming({ ...event, title: d.title.trim() }, d.time);
  if (d.who) next.child = d.who; else delete next.child;
  const rule = draftRule(d, event.repeat ? { exceptions: event.repeat.exceptions, overrides: event.repeat.overrides, skipSchoolHolidays: event.repeat.skipSchoolHolidays } : {});
  if (rule) {
    for (const k of ["exceptions", "overrides", "skipSchoolHolidays"] as const) if (rule[k] === undefined) delete rule[k];
    next.repeat = rule;
    next.date = nextOccurrenceDate({ date: d.date, repeat: { days: rule.days, ...(rule.until ? { until: rule.until } : {}) } }, d.date) || d.date;
  } else {
    delete next.repeat;
    next.date = d.date;
  }
  return next;
}

// Only what differs from the series goes on that one day.
function changeFor(event: CalEvent, day: string, d: EventDraft): RepeatOverride {
  const e = event;
  const change: RepeatOverride = {};
  if (d.title.trim() && d.title.trim() !== event.title) change.title = d.title.trim();
  if (d.date && d.date !== day) change.date = d.date;
  if (!d.time && !event.allDay && event.time) change.allDay = true;
  else if (d.time && d.time !== event.time) {
    change.time = d.time;
    const end = shiftedEnd(e.time, e.endTime, d.time);
    if (end) change.endTime = end;
  }
  return change;
}

// Returns the new saved list, or null when the event is no longer there.
export function applyEdit(saved: CalEvent[], target: EditTarget, d: EventDraft): CalEvent[] | null {
  const idx = saved.findIndex(e => e?.id === target.id);
  if (idx < 0) return null;
  const event = saved[idx];
  let next: CalEvent;
  if (target.scope === "this" && target.date && isRepeating(event)) {
    // Start from the plain day, so a change she takes back really goes away.
    next = overrideOccurrence(restoreOccurrence(event, target.date, {}), target.date, changeFor(event, target.date, d));
  } else {
    next = rewrite(event, d);
  }
  return saved.map((e, i) => (i === idx ? next : e));
}

export function applyDelete(saved: CalEvent[], target: EditTarget): CalEvent[] | null {
  const idx = saved.findIndex(e => e?.id === target.id);
  if (idx < 0) return null;
  const event = saved[idx];
  if (target.scope === "this" && target.date && isRepeating(event)) {
    return saved.map((e, i) => (i === idx ? skipOccurrence(event, target.date!) : e));
  }
  return saved.filter((_, i) => i !== idx);
}

// Undo for a change or a removal: the record goes back exactly as it was.
export function putBack(saved: CalEvent[], was: CalEvent): CalEvent[] {
  return saved.some(e => e?.id === was.id) ? saved.map(e => (e?.id === was.id ? was : e)) : [...saved, was];
}
