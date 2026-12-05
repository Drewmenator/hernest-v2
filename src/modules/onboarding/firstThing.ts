// ─── The first thing Cleo does for her ─────────────────────────────
// Setup used to end with facts collected and nothing done. Now it ends
// with Cleo doing one real thing, picked by her from two or three offers.
// This file is the thinking only (which offers, what gets written, what
// Cleo says); firstThingActions.ts does the writing.
//
// Honest by design:
//   - The school run is ONE calendar event that repeats every weekday
//     with no end date, and Cleo says exactly that. It skips days the
//     uploaded school calendar (Plan > School) says there is no school.
//   - Cleo only says "I'll remind you" when this phone can really alert.
import { displayAge, todayLocal } from "../../core/dateAwareness";
import { iso, nextDueDate, type Bill } from "../../core/bills";
import { toRemindAt } from "../../core/taskReminders";
import { formatMoney } from "../../shared/utils/money";
import { WEEKDAYS, type RepeatRule } from "../../core/repeat";

export type FirstThingKind = "school_run" | "bill" | "tomorrow";

export interface FirstThingOption { kind: FirstThingKind; label: string; sub: string }

export interface FirstThingFacts {
  kids?: Array<{ name: string; age?: number; birthDate?: string }>;
  challenge?: string;
  // The school run writes to the shared calendar list, which needs a
  // fresh read first. Offline we only offer what is safe to write blind.
  online?: boolean;
}

const OPTIONS: Record<FirstThingKind, FirstThingOption> = {
  school_run: { kind: "school_run", label: "Add the school run to your calendar", sub: "Every weekday, at the time you leave" },
  bill:       { kind: "bill",       label: "Keep track of your next bill",        sub: "Name, amount and the day it's due" },
  tomorrow:   { kind: "tomorrow",   label: "Plan tomorrow",                       sub: "The one thing you can't forget" },
};

// A child old enough for school (3 to 18). An unknown age counts: we don't
// guess she's too young, we just offer.
function schoolAge(kid: { age?: number; birthDate?: string }): boolean {
  const age = displayAge(kid);
  return age == null || (age >= 3 && age <= 18);
}

const LEANS: Array<{ kind: FirstThingKind; words: RegExp }> = [
  { kind: "bill",       words: /\b(bills?|money|rent|debts?|pay(ing|ments?)?|afford|budget|mortgage|financ\w*|loans?|broke|savings?)\b/i },
  { kind: "school_run", words: /\b(school|mornings?|drop[- ]?offs?|pick[- ]?ups?|school run|lunch(es)?|homework)\b/i },
  { kind: "tomorrow",   words: /\b(time|forget\w*|remember\w*|overwhelm\w*|busy|everything|tired|juggl\w*|schedul\w*|organi[sz]\w*|work|stress\w*|too much)\b/i },
];

// Which offers she sees, most useful first. Always two or three.
export function pickFirstThings(facts: FirstThingFacts): FirstThingOption[] {
  const kids = facts.kids || [];
  const order: FirstThingKind[] = [];
  if (facts.online !== false && kids.some(schoolAge)) order.push("school_run");
  order.push("tomorrow", "bill");
  // What's weighing on her goes first, when it points at one of the offers.
  const lean = LEANS.find(l => l.words.test(facts.challenge || "") && order.includes(l.kind));
  const ranked = lean ? [lean.kind, ...order.filter(k => k !== lean.kind)] : order;
  return ranked.slice(0, 3).map(k => OPTIONS[k]);
}

// ── Times and dates ────────────────────────────────────────────────
// "8:15", "08:15", "8.15am", "815", "8" (taken as the hour) → "08:15".
export function parseTime(input: string): string | null {
  const m = input.trim().toLowerCase().replace(/\s+/g, "").match(/^(\d{1,2})(?:[:.]?(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

// "08:15" → "8:15am"
export function sayTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
}

const dayOf = (date: string) => new Date(`${date}T12:00:00`);
export const sayDay = (date: string) => dayOf(date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

export function tomorrowOf(now: Date = new Date()): string {
  return todayLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

// The next weekday after today (today's run has likely gone).
export function nextWeekday(now: Date = new Date()): string {
  for (let i = 1; ; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    if (d.getDay() !== 0 && d.getDay() !== 6) return todayLocal(d);
  }
}

// ── What gets written ──────────────────────────────────────────────
export interface SchoolRunEvent {
  id: string; title: string; date: string; time: string; source: "manual"; allDay: false;
  createdBy: "cleo"; createdAt: number; child?: string;
  repeat: RepeatRule;
}

// Same shape Plan saves for a repeating event added by hand: one event,
// every weekday, no end date. (Before Dec 2026 this wrote 20 separate
// events sharing a seriesId; those older ones are left as they are.)
export function buildSchoolRun(time: string, kids: Array<{ name: string }> = [], now: Date = new Date()): SchoolRunEvent {
  const child = kids.length === 1 ? kids[0].name : undefined;
  return {
    id: crypto.randomUUID(), title: "School run", date: nextWeekday(now), time, source: "manual", allDay: false,
    createdBy: "cleo", createdAt: now.getTime(), ...(child ? { child } : {}),
    repeat: { days: [...WEEKDAYS], skipSchoolHolidays: true },
  };
}

export interface BillDraft { name: string; amount?: number; dueDay: number }

// Same shape Bills saves for a monthly bill added by hand.
export function buildBill(draft: BillDraft, now: Date = new Date()): Bill {
  const amount = Number(draft.amount);
  return {
    id: crypto.randomUUID(), name: draft.name.trim(), cadence: "monthly",
    dueDay: Math.min(31, Math.max(1, Math.round(draft.dueDay))),
    ...(amount > 0 ? { amount } : {}),
    addedOn: iso(now), source: "manual",
  };
}

export const REMIND_HOUR = 8;

export interface FirstTask {
  id: string; title: string; category: "personal"; priority: "must"; status: "pending";
  source: "cleo"; energyRequired: "medium"; userConfirmed: true;
  dueDate: string; remindAt?: string; createdAt: number; createdBy: string;
}

// Same shape Plan saves for a task added by hand. The reminder time is
// only set when this phone can alert (see firstThingActions).
export function buildTomorrowTask(title: string, uid: string, remind: boolean, now: Date = new Date()): FirstTask {
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, REMIND_HOUR, 0);
  return {
    id: crypto.randomUUID(), title: title.trim(), category: "personal", priority: "must", status: "pending",
    source: "cleo", energyRequired: "medium", userConfirmed: true,
    dueDate: tomorrowOf(now), ...(remind ? { remindAt: toRemindAt(at) } : {}),
    createdAt: now.getTime(), createdBy: uid,
  };
}

// ── What Cleo says and shows afterwards ────────────────────────────
// `alerts` is true only when this phone has notifications on.
// `synced` is false when the write is still waiting for a connection.
export interface Receipt { title: string; detail: string; say: string }

const waiting = (synced: boolean) => (synced ? "" : " You're offline right now, so it will save properly once you're back online.");

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;

export function schoolRunReceipt(event: SchoolRunEvent, synced = true): Receipt {
  const time = sayTime(event.time);
  const first = sayDay(event.date);
  return {
    title: "School run",
    detail: `Every weekday at ${time} · from ${first}`,
    say: `Done. School run at ${time}, every weekday, starting ${first}. You'll find it in Plan, on your calendar. Add the school calendar in Plan, under School, and I'll skip the days there's no school.${waiting(synced)}`,
  };
}

export function billReceipt(bill: Bill, alerts: boolean, synced = true, now: Date = new Date()): Receipt {
  const money = bill.amount ? formatMoney(bill.amount) : "";
  const day = ordinal(bill.dueDay || 1);
  const next = nextDueDate(bill, now);
  return {
    title: money ? `${bill.name} · ${money}` : bill.name,
    detail: `Due on the ${day} of each month${next ? ` · next ${sayDay(next)}` : ""}`,
    say: `Done. ${bill.name}${money ? `, ${money}` : ""}, due on the ${day} of each month.${next ? ` The next one is ${sayDay(next)}.` : ""} ${alerts ? "I'll remind you when it's coming up." : "It's in Bills now, with its due date."}${waiting(synced)}`,
  };
}

// A bill she already has: same name, whatever the capitals or spaces
// ("con ed" = "ConEd"). Setup never adds a second one.
const billKey = (name: string) => (name || "").toLowerCase().replace(/\s+/g, "");
export function findSameBill(name: string, bills: Bill[] = []): Bill | null {
  const want = billKey(name);
  return (want && bills.find(b => b && billKey(b.name) === want)) || null;
}

// What Cleo says instead of adding it twice.
export function billAlreadyThere(bill: Bill, now: Date = new Date()): string {
  const next = nextDueDate(bill, now);
  const due = bill.cadence === "monthly" && bill.dueDay ? `, due on the ${ordinal(bill.dueDay)} of each month`
    : next ? `, next due ${sayDay(next)}` : "";
  return `${bill.name} is already in Bills${due}, so I haven't added it a second time. Want to open Bills and take a look?`;
}

export function taskReceipt(task: FirstTask, alerts: boolean, synced = true): Receipt {
  const reminded = alerts && !!task.remindAt;
  return {
    title: task.title,
    detail: reminded ? `Tomorrow · reminder at ${sayTime(`0${REMIND_HOUR}:00`)}` : `Tomorrow, ${sayDay(task.dueDate)}`,
    say: `Done. "${task.title}" is on your list for tomorrow. ${reminded ? `I'll remind you at ${sayTime(`0${REMIND_HOUR}:00`)}.` : "It will be waiting in Plan when you open HerNest."}${waiting(synced)}`,
  };
}

// Tomorrow's events as lines for the chat: "9:00am  Dentist".
export function tomorrowLines(events: Array<{ title: string; time?: string }>): string {
  return events.slice(0, 6).map(e => `${e.time ? sayTime(e.time) : "All day"}  ${e.title}`).join("\n");
}
