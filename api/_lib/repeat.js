// ─── Repeating HerNest events (server mirror of src/core/repeat.ts) ─
// Serverless functions are JS and can't import the app's TS, so the code
// that turns a repeating event into its occurrences lives here too. Keep the
// two in sync: src/core/repeat.test.ts runs both against the same cases and
// fails if they ever disagree.
//
// Calendar-date arithmetic only ("YYYY-MM-DD" in UTC), so the server's time
// zone and clock changes can't move a day. See the app file for the shape.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
export const MAX_EXPAND_DAYS = 1100;

const toDay = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
const fromDay = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export const addDaysIso = (iso, n) => fromDay(toDay(iso) + n);
export const weekdayOf = (iso) => new Date(toDay(iso) * DAY_MS).getUTCDay();

function cleanDays(days) {
  if (!Array.isArray(days)) return [];
  const set = new Set();
  for (const d of days) if (Number.isInteger(d) && d >= 0 && d <= 6) set.add(d);
  return [...set].sort((a, b) => a - b);
}

export function isRepeating(ev) {
  return !!ev && typeof ev === "object" && typeof ev.date === "string" && DATE_RE.test(ev.date.slice(0, 10))
    && !!ev.repeat && typeof ev.repeat === "object" && cleanDays(ev.repeat.days).length > 0;
}

export const occurrenceId = (id, date) => `${id}@${date}`;

const NO_SCHOOL = /\bno school\b|\bschools? (is |are )?closed\b|\bschool closure\b|\b(no|non)[- ]?(student|pupil|instructional)s?\b|\b(winter|spring|summer|fall|autumn|mid[- ]?winter|february|thanksgiving|christmas|easter|holiday|half[- ]?term) (break|recess|holidays?|vacation)\b|\bhalf[- ]?term\b|\b(teacher|staff)s?'? ?(work|in[- ]?service|planning|training|development|professional)\b.*\bday\b|\b(inset|in[- ]?service|professional development|pd) day\b|\b(bank|public|federal) holiday\b|\b(labor|labour|memorial|veterans'?|presidents'?|columbus|indigenous peoples'?|martin luther king( jr\.?)?|mlk|thanksgiving|christmas|new year'?s|independence|juneteenth) day\b|\bgood friday\b|\bjuneteenth\b|\bthanksgiving\b/i;
const NOT_A_DAY_OFF = /\b(concert|party|parties|show|performance|play|assembly|fair|sale|drive|deadline|due|forms?|sign[- ]?up|register|registration|camp|club|program|programme|lunch|feast|parade|celebration|rehearsal|photos?|pictures?|returns?|resumes?|back to school|starts?|begins?|early (dismissal|release|out)|half day|minimum day|last day before|first day)\b/i;

export function isNoSchoolTitle(title) {
  const t = String(title || "");
  return NO_SCHOOL.test(t) && !NOT_A_DAY_OFF.test(t);
}

function noSchoolDays(events) {
  const out = new Map();
  for (const e of events) {
    if (!e || e.source !== "school" || typeof e.date !== "string" || !isNoSchoolTitle(e.title)) continue;
    const date = e.date.slice(0, 10);
    if (!DATE_RE.test(date)) continue;
    if (!out.has(date)) out.set(date, new Set());
    out.get(date).add(String(e.child || "").trim().toLowerCase());
  }
  return out;
}

function offSchool(holidays, date, child) {
  const who = holidays.get(date);
  if (!who) return false;
  const name = String(child || "").trim().toLowerCase();
  return !name || who.has(name) || who.has("");
}

// Single events pass through untouched; each repeating event is replaced by
// its occurrences between `from` and `to` (both inclusive).
export function expandEvents(events, from, to) {
  const list = Array.isArray(events) ? events : [];
  if (!list.some(isRepeating)) return list.slice();
  const out = [];
  if (!DATE_RE.test(String(from)) || !DATE_RE.test(String(to))) return list.filter(e => !isRepeating(e));
  const first = toDay(from);
  const last = Math.min(toDay(to), first + MAX_EXPAND_DAYS);
  let holidays = null;

  for (const ev of list) {
    if (!isRepeating(ev)) { out.push(ev); continue; }
    const rule = ev.repeat;
    const days = new Set(cleanDays(rule.days));
    const start = toDay(ev.date.slice(0, 10));
    const until = typeof rule.until === "string" && DATE_RE.test(rule.until) ? toDay(rule.until) : Infinity;
    const skipped = new Set(Array.isArray(rule.exceptions) ? rule.exceptions : []);
    const overrides = rule.overrides && typeof rule.overrides === "object" ? rule.overrides : {};
    if (rule.skipSchoolHolidays && !holidays) holidays = noSchoolDays(list);
    const falls = (n) => n >= start && n <= until && days.has(new Date(n * DAY_MS).getUTCDay());

    const make = (orig, change) => {
      const occ = { ...ev };
      delete occ.repeat;
      const c = change || {};
      for (const k of ["title", "time", "endTime", "location", "notes"]) {
        if (typeof c[k] === "string" && c[k]) occ[k] = c[k];
      }
      if (c.allDay === true) { occ.allDay = true; delete occ.time; delete occ.endTime; }
      else if (typeof c.time === "string" && c.time) occ.allDay = false;
      occ.date = typeof c.date === "string" && DATE_RE.test(c.date) ? c.date : orig;
      occ.id = occurrenceId(String(ev.id || ""), orig);
      occ.repeatOf = ev.id;
      occ.repeatDate = orig;
      occ.repeats = true;
      return occ;
    };

    for (let n = Math.max(first, start); n <= last && n <= until; n++) {
      if (!days.has(new Date(n * DAY_MS).getUTCDay())) continue;
      const date = fromDay(n);
      if (skipped.has(date) || Object.prototype.hasOwnProperty.call(overrides, date)) continue;
      if (rule.skipSchoolHolidays && offSchool(holidays, date, ev.child)) continue;
      out.push(make(date));
    }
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
