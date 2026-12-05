// ─── "Handled": what got taken care of (pure, testable) ────────────
// The quiet proof on Today ("3 things handled today") and the weekly recap
// screen. Everything here is counted from what is already saved: a bill's
// payments (paidOn), a task's completedAt, an event's createdAt, and the
// captureId on things filed from a Fridge Door photo. Nothing is estimated;
// when there is nothing, the lists are empty and the screen says so.
//
// The week uses the same windows as the Sunday "Handled" push
// (buildWeeklyLine in api/_lib/push.js), so the screen and the push agree.
import type { Bill } from "../../core/bills";
import { isTaskDone, type OwnedTask } from "../../core/taskOwnership";
import { todayLocal } from "../../core/dateAwareness";
import { formatMoney } from "../../shared/utils/money";

export type HandledKind = "ask" | "bill" | "task" | "event" | "filed";
export interface HandledRow { id: string; kind: HandledKind; label: string; detail: string }

export interface HandledTask extends OwnedTask { createdAt?: number; captureId?: string }
export interface HandledEvent { id?: string; title?: unknown; date?: unknown; createdAt?: unknown; createdBy?: unknown; captureId?: unknown }
export interface HandledDocs { tasks?: HandledTask[]; bills?: Bill[]; events?: HandledEvent[] }
export interface HandledOpts {
  viewerUid?: string;
  names?: Record<string, string>;   // uid → first name, for the other adults
  currency?: string;
  now?: Date;
}

export const HANDLED_TODAY_MAX = 6;
const WEEK_MS = 7 * 86400000;

const first = (s?: string | null) => (s || "").trim().split(/\s+/)[0] || "";

// "you", "Cleo", a first name, or "" when we don't know who it was.
function who(uid: unknown, o: HandledOpts, fallback?: string): string {
  if (typeof uid !== "string" || !uid) return first(fallback);
  if (uid === "cleo") return "Cleo";
  if (o.viewerUid && uid === o.viewerUid) return "you";
  return first(o.names?.[uid]) || first(fallback);
}

const stamp = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const onDay = (ms: number | null, day: string) => ms != null && todayLocal(new Date(ms)) === day;

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return todayLocal(d);
}

function taskRow(t: HandledTask, o: HandledOpts): HandledRow {
  const title = t.title || "A task";
  const by = who(t.completedBy, o, t.completedByName);
  // Something she asked another adult to do, and they did it: that is the news.
  if (t.assigneeUid && o.viewerUid && t.createdBy === o.viewerUid && t.completedBy && t.completedBy !== o.viewerUid) {
    return { id: `task_${t.id}`, kind: "ask", label: title, detail: `${by || "Your partner"} finished what you asked` };
  }
  return { id: `task_${t.id}`, kind: "task", label: title, detail: by && by !== "you" ? `Done by ${by}` : "Done" };
}

function eventRow(e: HandledEvent, o: HandledOpts): HandledRow {
  const by = who(e.createdBy, o);
  const fromPhoto = !!e.captureId;
  const detail = by === "Cleo" ? `Cleo added it to the calendar${fromPhoto ? " from a photo" : ""}`
    : by && by !== "you" ? `${by} added it to the calendar`
    : fromPhoto ? "Added to the calendar from a photo" : "Added to the calendar";
  return { id: `event_${e.id || String(e.title)}`, kind: "event", label: String(e.title), detail };
}

// What was taken care of today, across the household. The news first (an
// ask that was finished), then bills, tasks, the calendar, and paper filed.
export function handledToday(docs: HandledDocs, opts: HandledOpts = {}): HandledRow[] {
  const now = opts.now ?? new Date();
  const today = todayLocal(now);
  const asks: HandledRow[] = [], bills: HandledRow[] = [], tasks: HandledRow[] = [], events: HandledRow[] = [], filed: HandledRow[] = [];

  for (const b of docs.bills || []) {
    if (!b?.name) continue;
    for (const p of b.payments || []) {
      if (p?.paidOn !== today) continue;
      const amt = Number(p.amount ?? b.amount);
      const by = p.auto ? "" : who(p.by, opts);
      bills.push({
        id: `bill_${b.id}_${p.due}`, kind: "bill", label: `${b.name} paid`,
        detail: [amt > 0 ? formatMoney(amt, opts.currency) : "", p.auto ? "Autopay went through" : by && by !== "you" ? `Paid by ${by}` : ""].filter(Boolean).join(" · "),
      });
    }
    if (b.captureId && b.addedOn === today) {
      filed.push({ id: `filed_bill_${b.id}`, kind: "filed", label: b.name, detail: "Filed in Bills from a photo" });
    }
  }

  for (const t of docs.tasks || []) {
    if (!t?.id) continue;
    if (isTaskDone(t) && onDay(stamp(t.completedAt), today)) {
      const row = taskRow(t, opts);
      (row.kind === "ask" ? asks : tasks).push(row);
    } else if (t.captureId && onDay(stamp(t.createdAt), today)) {
      filed.push({ id: `filed_task_${t.id}`, kind: "filed", label: t.title || "A task", detail: "Filed in Plan from a photo" });
    }
  }

  for (const e of docs.events || []) {
    if (!e?.title || !onDay(stamp(e.createdAt), today)) continue;
    events.push(eventRow(e, opts));
  }

  return [...asks, ...bills, ...tasks, ...events, ...filed];
}

// "3 things handled today"
export const handledLine = (n: number) => `${n === 1 ? "1 thing" : `${n} things`} handled`;

// ── The week ────────────────────────────────────────────────────────
export interface WeekBill { id: string; name: string; amount: number; paidOn: string }
export interface WeekTask { id: string; title: string; by: string; at: number }
export interface WeekEvent { id: string; title: string; date: string; by: string; at: number }
export interface WeekRecap {
  billsPaid: number; paidTotal: number; tasksDone: number; eventsAdded: number;
  total: number;               // everything counted above
  bills: WeekBill[]; tasks: WeekTask[]; events: WeekEvent[];   // newest first
}

// The last seven days: bills marked paid (today and the six days before),
// tasks finished and events added in the last 7 × 24 hours. The same
// windows as the Sunday push.
export function handledThisWeek(docs: HandledDocs, opts: HandledOpts = {}): WeekRecap {
  const now = opts.now ?? new Date();
  const today = todayLocal(now);
  const from = addDays(today, -6);
  const until = now.getTime(), since = until - WEEK_MS;
  const inWeek = (ms: number | null): ms is number => ms != null && ms >= since && ms <= until;

  const bills: WeekBill[] = [];
  let paidTotal = 0;
  for (const b of docs.bills || []) for (const p of b?.payments || []) {
    if (typeof p?.paidOn !== "string" || p.paidOn < from || p.paidOn > today) continue;
    const amt = Number(p.amount ?? b.amount);
    const amount = amt > 0 ? amt : 0;
    paidTotal += amount;
    bills.push({ id: `${b.id}_${p.due}`, name: b.name || "A bill", amount, paidOn: p.paidOn });
  }

  const tasks: WeekTask[] = [];
  for (const t of docs.tasks || []) {
    const at = stamp(t?.completedAt);
    if (!t?.id || !isTaskDone(t) || !inWeek(at)) continue;
    tasks.push({ id: t.id, title: t.title || "A task", by: who(t.completedBy, opts, t.completedByName), at });
  }

  const events: WeekEvent[] = [];
  for (const e of docs.events || []) {
    const at = stamp(e?.createdAt);
    if (!e?.title || !inWeek(at)) continue;
    events.push({ id: String(e.id || e.title), title: String(e.title), date: typeof e.date === "string" ? e.date.slice(0, 10) : "", by: who(e.createdBy, opts), at });
  }

  bills.sort((a, b) => b.paidOn.localeCompare(a.paidOn));
  tasks.sort((a, b) => b.at - a.at);
  events.sort((a, b) => b.at - a.at);
  return {
    billsPaid: bills.length, paidTotal, tasksDone: tasks.length, eventsAdded: events.length,
    total: bills.length + tasks.length + events.length,
    bills, tasks, events,
  };
}

// One plain sentence for the top of the screen, built from the counts only.
export function recapSentence(w: Pick<WeekRecap, "billsPaid" | "tasksDone" | "eventsAdded">): string {
  const n = (c: number, word: string) => `${c} ${word}${c === 1 ? "" : "s"}`;
  const parts = [
    w.billsPaid ? `${n(w.billsPaid, "bill")} paid` : "",
    w.tasksDone ? `${n(w.tasksDone, "task")} done` : "",
    w.eventsAdded ? `${n(w.eventsAdded, "event")} added` : "",
  ].filter(Boolean);
  if (!parts.length) return "";
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${list}. Nicely handled.`;
}
