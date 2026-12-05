// ─── Repeating events on the HerNest calendar ──────────────────────
// A HerNest calendar event can carry an optional `repeat`: weekly on chosen
// weekdays (every day = all seven, weekdays = Mon to Fri), with an optional
// last date, skipped dates and one-off changes. An event without `repeat`
// is a plain single event, exactly as before.
//
// The saved event is the whole series (one record). `expandEvents` turns it
// into one occurrence per day for a date range; EVERY reader of the calendar
// goes through it (Plan, Today, the briefing, Cleo, pushes). The server has
// the same code in api/_lib/repeat.js; repeat.test.ts runs both against the
// same cases so they can't drift.
//
// Time-zone and DST safe by construction: everything here is calendar-date
// arithmetic on "YYYY-MM-DD" strings done in UTC. A date never becomes a
// local instant, and times ("08:15") are wall-clock text that is never
// shifted, so a clock change or a phone in another zone can't move a day.

export interface RepeatOverride {
  date?: string;      // moved to another day
  time?: string;      // "HH:MM"
  endTime?: string;
  allDay?: boolean;   // true: no time on that day
  title?: string;
  location?: string;
  notes?: string;
}

export interface RepeatRule {
  days: number[];                               // weekdays, 0 = Sunday … 6 = Saturday
  until?: string;                               // last day it can fall on (inclusive), YYYY-MM-DD
  exceptions?: string[];                        // days skipped ("just this one" deleted)
  overrides?: Record<string, RepeatOverride>;   // keyed by the day it would normally fall on
  skipSchoolHolidays?: boolean;                 // skip days the uploaded school calendar says have no school
}

export interface RepeatingEvent {
  id?: string; title?: string; date?: string; time?: string; endTime?: string; allDay?: boolean;
  source?: string; child?: string; location?: string; notes?: string;
  repeat?: RepeatRule;
  // Set on occurrences made by expandEvents (never saved):
  repeatOf?: string;     // id of the saved series
  repeatDate?: string;   // the day this occurrence normally falls on
  repeats?: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
// A single call never walks more than this many days (about three years).
export const MAX_EXPAND_DAYS = 1100;

const toDay = (iso: string): number => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
const fromDay = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

export const addDaysIso = (iso: string, n: number): string => fromDay(toDay(iso) + n);
// 0 = Sunday … 6 = Saturday, for a calendar date (no time zone involved).
export const weekdayOf = (iso: string): number => new Date(toDay(iso) * DAY_MS).getUTCDay();

function cleanDays(days: unknown): number[] {
  if (!Array.isArray(days)) return [];
  const set = new Set<number>();
  for (const d of days) if (Number.isInteger(d) && d >= 0 && d <= 6) set.add(d);
  return [...set].sort((a, b) => a - b);
}

// A saved event that repeats (has a usable rule and a start date).
export function isRepeating(e: unknown): boolean {
  const ev = e as RepeatingEvent | null;
  return !!ev && typeof ev === "object" && typeof ev.date === "string" && DATE_RE.test(ev.date.slice(0, 10))
    && !!ev.repeat && typeof ev.repeat === "object" && cleanDays(ev.repeat.days).length > 0;
}

// Occurrence ids are "<series id>@<the day it normally falls on>".
export const occurrenceId = (id: string, date: string): string => `${id}@${date}`;
export function parseOccurrenceId(id: string): { id: string; date: string } | null {
  const at = String(id || "").lastIndexOf("@");
  if (at <= 0) return null;
  const date = id.slice(at + 1);
  return DATE_RE.test(date) ? { id: id.slice(0, at), date } : null;
}

// ── School holidays ────────────────────────────────────────────────
// The uploaded school calendar (Plan > School) saves each dated item as an
// event with source "school". It has no "no school" flag, so we go by the
// title, and only skip when it clearly says the school is closed.
const NO_SCHOOL = /\bno school\b|\bschools? (is |are )?closed\b|\bschool closure\b|\b(no|non)[- ]?(student|pupil|instructional)s?\b|\b(winter|spring|summer|fall|autumn|mid[- ]?winter|february|thanksgiving|christmas|easter|holiday|half[- ]?term) (break|recess|holidays?|vacation)\b|\bhalf[- ]?term\b|\b(teacher|staff)s?'? ?(work|in[- ]?service|planning|training|development|professional)\b.*\bday\b|\b(inset|in[- ]?service|professional development|pd) day\b|\b(bank|public|federal) holiday\b|\b(labor|labour|memorial|veterans'?|presidents'?|columbus|indigenous peoples'?|martin luther king( jr\.?)?|mlk|thanksgiving|christmas|new year'?s|independence|juneteenth) day\b|\bgood friday\b|\bjuneteenth\b|\bthanksgiving\b/i;
const NOT_A_DAY_OFF = /\b(concert|party|parties|show|performance|play|assembly|fair|sale|drive|deadline|due|forms?|sign[- ]?up|register|registration|camp|club|program|programme|lunch|feast|parade|celebration|rehearsal|photos?|pictures?|returns?|resumes?|back to school|starts?|begins?|early (dismissal|release|out)|half day|minimum day|last day before|first day)\b/i;

export function isNoSchoolTitle(title: unknown): boolean {
  const t = String(title || "");
  return NO_SCHOOL.test(t) && !NOT_A_DAY_OFF.test(t);
}

// date → who is off that day ("" = no child named, so everyone).
function noSchoolDays(events: unknown[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const item of events) {
    const e = item as RepeatingEvent | null;
    if (!e || e.source !== "school" || typeof e.date !== "string" || !isNoSchoolTitle(e.title)) continue;
    const date = e.date.slice(0, 10);
    if (!DATE_RE.test(date)) continue;
    if (!out.has(date)) out.set(date, new Set());
    out.get(date)!.add(String(e.child || "").trim().toLowerCase());
  }
  return out;
}

function offSchool(holidays: Map<string, Set<string>>, date: string, child: unknown): boolean {
  const who = holidays.get(date);
  if (!who) return false;
  const name = String(child || "").trim().toLowerCase();
  // A run for one named child only skips that child's days off.
  return !name || who.has(name) || who.has("");
}

// ── Expansion ──────────────────────────────────────────────────────
// Every event in, every event out: single events pass through untouched
// (whatever their date), and each repeating event is replaced by its
// occurrences that fall between `from` and `to` (both inclusive).
export function expandEvents<T>(events: T[] | null | undefined, from: string, to: string): T[] {
  const list = Array.isArray(events) ? events : [];
  if (!list.some(isRepeating)) return list.slice();
  const out: T[] = [];
  if (!DATE_RE.test(String(from)) || !DATE_RE.test(String(to))) return list.filter(e => !isRepeating(e));
  const first = toDay(from);
  const last = Math.min(toDay(to), first + MAX_EXPAND_DAYS);
  let holidays: Map<string, Set<string>> | null = null;

  for (const item of list) {
    if (!isRepeating(item)) { out.push(item); continue; }
    const ev = item as unknown as RepeatingEvent & { id: string; date: string; repeat: RepeatRule };
    const rule = ev.repeat;
    const days = new Set(cleanDays(rule.days));
    const start = toDay(ev.date.slice(0, 10));
    const until = typeof rule.until === "string" && DATE_RE.test(rule.until) ? toDay(rule.until) : Infinity;
    const skipped = new Set(Array.isArray(rule.exceptions) ? rule.exceptions : []);
    const overrides = rule.overrides && typeof rule.overrides === "object" ? rule.overrides : {};
    if (rule.skipSchoolHolidays && !holidays) holidays = noSchoolDays(list);
    const falls = (n: number) => n >= start && n <= until && days.has(new Date(n * DAY_MS).getUTCDay());

    const make = (orig: string, change?: RepeatOverride): T => {
      const occ: Record<string, unknown> = { ...(ev as unknown as Record<string, unknown>) };
      delete occ.repeat;
      const c = change || {};
      for (const k of ["title", "time", "endTime", "location", "notes"] as const) {
        if (typeof c[k] === "string" && c[k]) occ[k] = c[k];
      }
      if (c.allDay === true) { occ.allDay = true; delete occ.time; delete occ.endTime; }
      else if (typeof c.time === "string" && c.time) occ.allDay = false;
      occ.date = typeof c.date === "string" && DATE_RE.test(c.date) ? c.date : orig;
      occ.id = occurrenceId(String(ev.id || ""), orig);
      occ.repeatOf = ev.id;
      occ.repeatDate = orig;
      occ.repeats = true;
      return occ as T;
    };

    // The days it normally falls on.
    for (let n = Math.max(first, start); n <= last && n <= until; n++) {
      if (!days.has(new Date(n * DAY_MS).getUTCDay())) continue;
      const date = fromDay(n);
      if (skipped.has(date) || Object.prototype.hasOwnProperty.call(overrides, date)) continue;
      if (rule.skipSchoolHolidays && offSchool(holidays!, date, ev.child)) continue;
      out.push(make(date));
    }
    // One-off changes: they show on the day they were moved to. A change she
    // made by hand wins over a school holiday.
    for (const orig of Object.keys(overrides)) {
      if (!DATE_RE.test(orig) || skipped.has(orig) || !falls(toDay(orig))) continue;
      const change = overrides[orig] || {};
      const shown = typeof change.date === "string" && DATE_RE.test(change.date) ? change.date : orig;
      const n = toDay(shown);
      if (n >= first && n <= last) out.push(make(orig, change));
    }
  }
  return out;
}

// One day of a series, by the day it normally falls on (with any one-off
// change applied). Null when that day isn't part of it or was skipped.
export function occurrenceOn<T extends RepeatingEvent>(event: T, date: string): T | null {
  if (!isRepeating(event) || !DATE_RE.test(String(date))) return null;
  const moved = event.repeat!.overrides?.[date]?.date;
  const shown = typeof moved === "string" && DATE_RE.test(moved) ? moved : date;
  return expandEvents([event], shown, shown).find(o => o.repeatDate === date) ?? null;
}

// The first day the series falls on at or after `onOrAfter` (ignores
// one-off moves; skipped days are passed over). Null when it has ended.
export function nextOccurrenceDate(event: RepeatingEvent, onOrAfter: string): string | null {
  if (!isRepeating(event) || !DATE_RE.test(String(onOrAfter))) return null;
  const from = fromDay(Math.max(toDay(onOrAfter), toDay(event.date!.slice(0, 10))));
  const bare = { ...event, repeat: { ...event.repeat!, overrides: {} } };
  for (let i = 0; i < 6; i++) {
    const a = addDaysIso(from, i * 70);
    const hit = expandEvents([bare], a, addDaysIso(a, 69))[0] as RepeatingEvent | undefined;
    if (hit) return hit.date!;
  }
  return null;
}

// ── Changing a series (pure; the caller saves the result) ─────────
const withRule = <T extends RepeatingEvent>(event: T, rule: RepeatRule): T => ({ ...event, repeat: rule });

// "Just this one" removed: the day is skipped from now on.
export function skipOccurrence<T extends RepeatingEvent>(event: T, date: string): T {
  const rule = event.repeat!;
  const overrides = { ...(rule.overrides || {}) };
  delete overrides[date];
  const next: RepeatRule = { ...rule, exceptions: [...new Set([...(rule.exceptions || []), date])].sort() };
  if (Object.keys(overrides).length) next.overrides = overrides; else delete next.overrides;
  return withRule(event, next);
}

// "Just this one" changed: that day gets its own details (merged with any
// earlier change to the same day). `date` is the day it normally falls on.
export function overrideOccurrence<T extends RepeatingEvent>(event: T, date: string, change: RepeatOverride): T {
  const rule = event.repeat!;
  const merged: RepeatOverride = { ...(rule.overrides?.[date] || {}), ...change };
  if (merged.date === date) delete merged.date;
  if (merged.allDay === true) { delete merged.time; delete merged.endTime; }
  else if (merged.time) delete merged.allDay;
  for (const k of Object.keys(merged) as (keyof RepeatOverride)[]) if (merged[k] === undefined || merged[k] === "") delete merged[k];
  const overrides = { ...(rule.overrides || {}) };
  if (Object.keys(merged).length) overrides[date] = merged; else delete overrides[date];
  const next: RepeatRule = { ...rule, exceptions: (rule.exceptions || []).filter(d => d !== date) };
  if (!next.exceptions!.length) delete next.exceptions;
  if (Object.keys(overrides).length) next.overrides = overrides; else delete next.overrides;
  return withRule(event, next);
}

// Put one day back the way it was before a skip or a one-off change (Undo).
export function restoreOccurrence<T extends RepeatingEvent>(event: T, date: string, was: { skipped?: boolean; override?: RepeatOverride | null }): T {
  const rule = event.repeat!;
  const overrides = { ...(rule.overrides || {}) };
  if (was.override) overrides[date] = was.override; else delete overrides[date];
  const exceptions = (rule.exceptions || []).filter(d => d !== date);
  if (was.skipped) exceptions.push(date);
  const next: RepeatRule = { ...rule };
  if (exceptions.length) next.exceptions = exceptions.sort(); else delete next.exceptions;
  if (Object.keys(overrides).length) next.overrides = overrides; else delete next.overrides;
  return withRule(event, next);
}

// ── Building and describing a rule ─────────────────────────────────
export const WEEKDAYS = [1, 2, 3, 4, 5];
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export type RepeatChoice = "never" | "weekdays" | "weekly" | "daily";

// A rule ready to save (no empty or undefined fields: Firestore rejects those).
export function makeRule(days: number[], until?: string | null, extra: Partial<RepeatRule> = {}): RepeatRule | null {
  const d = cleanDays(days);
  if (!d.length) return null;
  const rule: RepeatRule = { ...extra, days: d };
  if (until && DATE_RE.test(until)) rule.until = until; else delete rule.until;
  return rule;
}

export function choiceOf(rule: RepeatRule | null | undefined): RepeatChoice {
  const d = cleanDays(rule?.days);
  if (!d.length) return "never";
  if (d.length === 7) return "daily";
  if (d.join() === WEEKDAYS.join()) return "weekdays";
  return "weekly";
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// "Every weekday", "Every day", "Every Tuesday", "Every Mon, Wed and Fri",
// with " until Jun 12" when it has a last day.
export function describeRepeat(rule: RepeatRule | null | undefined): string {
  const d = cleanDays(rule?.days);
  if (!d.length) return "";
  const choice = choiceOf(rule);
  // Monday first reads more naturally in a list ("Mon, Wed and Sun").
  const ordered = [...d].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = ordered.map(x => (d.length === 1 ? DAY_NAMES[x] : DAY_SHORT[x]));
  const which = choice === "daily" ? "Every day" : choice === "weekdays" ? "Every weekday"
    : `Every ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}`;
  const until = rule?.until && DATE_RE.test(rule.until)
    ? ` until ${new Date(toDay(rule.until) * DAY_MS).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`
    : "";
  return which + until;
}
