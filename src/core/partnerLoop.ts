// ─── The partner loop and The Handoff (pure) ──────────────────────
// Two adults, one list. This file turns the household's tasks into what each
// of them sees about the other:
//
//   the asker    "Asked Sam: pick up the kids"   Waiting / Sam's on it / Done today at 3:10 PM
//   the partner  "Alex asked you: pick up the kids"   Done / I'm on it / Can't do it
//
// A hand-off is the same loop for a whole situation ("Sam's dentist on
// Thursday": the appointment, the forms, the pickup). Every task in it
// carries the same handoffId, so the partner takes all of it with one tap
// and both people see one line with "2 of 3 done" until it is finished.
//
// Built on taskOwnership.ts (ask, accept or decline, done): nothing here
// can accept for someone else. Pure functions only; the writes are in
// taskActions.ts.
import {
  proposeTask, acceptTask, declineTask, takeBackTask, askAgain, isHandoff as isAsk, isTaskDone,
  NO_ANSWER_MS, type OwnedTask, type Who,
} from "./taskOwnership";

export type LoopStatus = "waiting" | "onIt" | "declined" | "done";

// One line in the loop: a single ask, or a whole hand-off.
export interface LoopItem {
  key: string;              // unique per line (the task id for a single ask)
  handoffId?: string;       // set when this is a hand-off (even with one task)
  title: string;
  tasks: OwnedTask[];       // lead first
  fromUid: string; fromName: string;
  toUid: string; toName: string;
  status: LoopStatus;
  at?: number;              // when it reached this status
  doneCount: number;
  total: number;
  stale: boolean;           // waiting with no answer for 2 days
  note?: string;            // what the asker wanted them to know
  declineNote?: string;     // why the partner can't
  dueDate?: string;         // the day it is about (event day, or earliest open due date)
  time?: string;            // the event's time, when there is one
}

// How long a finished ask stays on the asker's screen as a quiet "done".
export const DONE_VISIBLE_MS = 2 * 86400000;
export const BUNDLE_MAX = 8;

const first = (s?: string) => (s || "").trim().split(/\s+/)[0] || "";
const max = (ns: (number | undefined)[]) => ns.reduce<number | undefined>((m, n) => (n != null && (m == null || n > m) ? n : m), undefined);

function toItem(key: string, group: OwnedTask[], now: number): LoopItem {
  const tasks = [...group].sort((a, b) => Number(!!b.handoffLead) - Number(!!a.handoffLead));
  const lead = tasks[0];
  const open = tasks.filter(t => !isTaskDone(t));
  const status: LoopStatus = !open.length ? "done"
    : open.some(t => t.state === "proposed") ? "waiting"
    : open.some(t => t.state === "declined") ? "declined"
    : "onIt";
  const at = status === "done" ? max(tasks.map(t => t.completedAt))
    : status === "waiting" ? max(open.map(t => t.proposedAt))
    : status === "declined" ? max(open.map(t => t.declinedAt))
    : max(open.map(t => t.acceptedAt));
  const event = tasks.find(t => t.handoffEvent)?.handoffEvent;
  const dues = open.map(t => t.dueDate).filter((d): d is string => !!d).sort();
  return {
    key,
    ...(lead.handoffId ? { handoffId: lead.handoffId } : {}),
    title: lead.handoffTitle || lead.title || "a task",
    tasks,
    fromUid: lead.createdBy || "", fromName: first(lead.createdByName) || "Someone",
    toUid: lead.assigneeUid || "", toName: first(lead.assigneeName) || "your partner",
    status, at,
    doneCount: tasks.length - open.length,
    total: tasks.length,
    stale: status === "waiting" && at != null && now - at > NO_ANSWER_MS,
    note: tasks.find(t => t.handoffNote)?.handoffNote,
    declineNote: open.find(t => t.declineNote)?.declineNote,
    dueDate: event?.date || dues[0] || lead.dueDate,
    time: event?.time,
  };
}

// Every ask between adults, with hand-off tasks folded into one item each.
export function loopItems(tasks: OwnedTask[] = [], now: number = Date.now()): LoopItem[] {
  const groups = new Map<string, OwnedTask[]>();
  for (const t of tasks) {
    if (!t?.id || !isAsk(t)) continue;
    // Same hand-off = same id, same two people (a task re-asked to someone
    // else on its own no longer belongs with the rest).
    const key = t.handoffId ? `${t.handoffId}|${t.createdBy || ""}|${t.assigneeUid}` : t.id;
    groups.set(key, [...(groups.get(key) || []), t]);
  }
  return [...groups.entries()].map(([key, g]) => toItem(key, g, now));
}

const ASKER_ORDER: Record<LoopStatus, number> = { declined: 0, waiting: 1, onIt: 2, done: 3 };

// What I asked of someone else: answered or not, and done (kept for two days
// as a quiet confirmation, newest first).
export function askedByMe(tasks: OwnedTask[] = [], uid?: string, now: number = Date.now()): LoopItem[] {
  if (!uid) return [];
  return loopItems(tasks, now)
    .filter(i => i.fromUid === uid && i.toUid !== uid)
    .filter(i => i.status !== "done" || (i.at != null && now - i.at <= DONE_VISIBLE_MS))
    .sort((a, b) => ASKER_ORDER[a.status] - ASKER_ORDER[b.status]
      || (a.status === "done" ? (b.at || 0) - (a.at || 0) : (a.dueDate || "9999").localeCompare(b.dueDate || "9999")));
}

// What someone asked of me that is still open: waiting for my answer first,
// then what I said yes to.
export function askedOfMe(tasks: OwnedTask[] = [], uid?: string, now: number = Date.now()): LoopItem[] {
  if (!uid) return [];
  return loopItems(tasks, now)
    .filter(i => i.toUid === uid && i.fromUid !== uid && (i.status === "waiting" || i.status === "onIt"))
    .sort((a, b) => Number(a.status === "onIt") - Number(b.status === "onIt")
      || (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
}

// ── Words ─────────────────────────────────────────────────────────
// "today at 3:10 PM", "yesterday at 9 AM", "on Mon, Dec 1".
export function whenLabel(ts: number | undefined, now: number = Date.now()): string {
  if (!ts) return "";
  const d = new Date(ts), n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(n) - day(d)) / 86400000);
  const h = d.getHours(), m = d.getMinutes();
  const time = `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return `on ${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`;
}

// The asker's line: "Asked Sam: pick up the kids" / "Handed to Sam: Sam's dentist".
export const askerLine = (i: LoopItem) => `${i.handoffId ? "Handed to" : "Asked"} ${i.toName}: ${i.title}`;
// The partner's line: "Alex asked you: ..." / "Alex handed you: ...".
export const partnerLine = (i: LoopItem) => `${i.fromName} ${i.handoffId ? "handed you" : "asked you"}: ${i.title}`;

export interface LoopStatusView { label: string; tone: "waiting" | "warn" | "ok" | "done" }

// The asker's status chip. Never says it is handled before they said yes.
export function askerStatus(i: LoopItem, now: number = Date.now()): LoopStatusView {
  const progress = i.total > 1 ? ` · ${i.doneCount} of ${i.total} done` : "";
  switch (i.status) {
    case "done": return { label: `Done ${whenLabel(i.at, now)}`.trim(), tone: "done" };
    case "onIt": return { label: `${i.toName} is on it${progress}`, tone: "ok" };
    case "declined": return { label: `${i.toName} can't do it`, tone: "warn" };
    default: return i.stale ? { label: "No answer yet", tone: "warn" } : { label: `Waiting for ${i.toName}`, tone: "waiting" };
  }
}

// One line under the title: the day it is about and how much is in it.
export function loopDetail(i: LoopItem, today: string): string {
  const day = (() => {
    if (!i.dueDate) return "";
    const d = i.dueDate.slice(0, 10);
    if (d === today) return "Today";
    const date = new Date(`${d}T00:00:00`);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  })();
  const time = (() => {
    const m = /^(\d{1,2}):(\d{2})/.exec(i.time || "");
    if (!m) return "";
    const h = Number(m[1]);
    return `${h % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`} ${h < 12 ? "AM" : "PM"}`;
  })();
  const when = [day, time].filter(Boolean).join(" at ");
  const size = i.total > 1 ? `${i.total} things` : "";
  return [when, size].filter(Boolean).join(" · ");
}

// ── Building a hand-off ───────────────────────────────────────────
// What is being handed over: an event from the calendar, a task already on
// the list, or something new (Cleo's "ask Sam to handle the dentist").
export type HandoffLead =
  | { kind: "event"; title: string; date: string; time?: string; eventId?: string }
  | { kind: "task"; task: OwnedTask }
  | { kind: "new"; title: string; date?: string; fields?: Record<string, unknown> };

export const leadTitle = (l: HandoffLead) => (l.kind === "task" ? l.task.title || "a task" : l.title);
export const leadDate = (l: HandoffLead) => (l.kind === "task" ? l.task.dueDate : l.date);

const STOP = new Set(["the", "and", "for", "with", "from", "that", "this", "our", "your", "her", "his", "their", "get", "take", "pick", "drop", "off", "out", "into", "appointment", "day", "today", "tomorrow", "about", "before", "after", "need", "needs"]);
export function keywords(title: string): string[] {
  return [...new Set((title || "").toLowerCase().replace(/['’]s\b/g, "").split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !STOP.has(w)))];
}

export interface BundleSuggestion { task: OwnedTask; picked: boolean }

// Open tasks that look like they belong with this situation: they share a
// word with it ("dentist", "Leo") or are due in the three days up to it.
// Only a shared word that says what it is about ("dentist") ticks a task to
// start with. A shared name alone ("Leo") or a nearby date is offered but
// left unticked, so nothing unrelated is handed over by accident.
export function suggestBundle(lead: HandoffLead, tasks: OwnedTask[] = [], opts: { names?: string[]; limit?: number } = {}): BundleSuggestion[] {
  const words = new Set(keywords(leadTitle(lead)));
  const names = new Set((opts.names || []).flatMap(n => keywords(n)));
  const date = leadDate(lead)?.slice(0, 10);
  const leadId = lead.kind === "task" ? lead.task.id : "";
  const near = (due?: string) => {
    if (!date || !due) return false;
    const diff = (new Date(`${date}T00:00:00`).getTime() - new Date(`${due.slice(0, 10)}T00:00:00`).getTime()) / 86400000;
    return diff >= 0 && diff <= 3;
  };
  return tasks
    .filter(t => t?.id && t.id !== leadId && t.title && !isTaskDone(t) && !t.assigneeUid
      && (t as { userConfirmed?: boolean }).userConfirmed !== false)   // not Cleo suggestions she hasn't added
    .map(t => {
      const shared = keywords(t.title!).filter(w => words.has(w));
      return { task: t, shared: shared.length, about: shared.filter(w => !names.has(w)).length, close: near(t.dueDate) };
    })
    .filter(x => x.shared > 0 || x.close)
    .sort((a, b) => b.about - a.about || b.shared - a.shared || Number(b.close) - Number(a.close) || (a.task.dueDate || "9999").localeCompare(b.task.dueDate || "9999"))
    .slice(0, opts.limit ?? 6)
    .map(x => ({ task: x.task, picked: x.about > 0 }));
}

export interface HandoffPlan {
  handoffId: string;
  title: string;
  create: OwnedTask[];     // new task records (the event's own task, extra to-dos)
  transfer: OwnedTask[];   // tasks already on the list, as they should be saved
}

const tidy = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);

// Bundle a situation for another adult. Everything is asked, never assigned:
// each task starts as "proposed" and becomes theirs only when they say yes.
// Returns null when there is nobody to hand to, or nothing to hand over.
export function buildHandoff(input: {
  lead: HandoffLead;
  related?: OwnedTask[];   // existing open tasks that go with it
  extras?: string[];       // new to-dos typed in ("Bring the forms")
  note?: string;
  from: Who; to: Who; now: number;
  newId: () => string;
}): HandoffPlan | null {
  const { lead, from, to, now, newId } = input;
  const title = tidy(leadTitle(lead), 200);
  if (!title || !to?.uid || !from?.uid || to.uid === from.uid) return null;
  if (lead.kind === "task" && (isTaskDone(lead.task) || lead.task.assigneeUid)) return null;

  const handoffId = newId();
  const date = leadDate(lead)?.slice(0, 10);
  const note = tidy(input.note || "", 280);
  const event = lead.kind === "event"
    ? { ...(lead.eventId ? { id: lead.eventId } : {}), title, date: lead.date.slice(0, 10), ...(lead.time ? { time: lead.time } : {}) }
    : undefined;
  const stamp = <T extends { id: string }>(t: T, isLead: boolean) => ({
    ...proposeTask(t, from, to, now),
    handoffId, handoffTitle: title,
    ...(isLead ? { handoffLead: true, ...(note ? { handoffNote: note } : {}), ...(event ? { handoffEvent: event } : {}) } : {}),
  });
  const fresh = (text: string) => ({
    id: newId(), title: text, category: "family", priority: "must", status: "pending", source: "manual",
    energyRequired: "medium", userConfirmed: true, createdAt: now, ...(date ? { dueDate: date } : {}),
  });

  const create: OwnedTask[] = [];
  const transfer: OwnedTask[] = [];
  if (lead.kind === "task") transfer.push(stamp(lead.task, true));
  else create.push(stamp({ ...fresh(title), ...(lead.kind === "new" ? lead.fields : {}) }, true));

  const seen = new Set([title.toLowerCase()]);
  const room = () => create.length + transfer.length < BUNDLE_MAX;
  for (const t of input.related || []) {
    if (!room()) break;
    if (!t?.id || isTaskDone(t) || t.assigneeUid || transfer.some(x => x.id === t.id)) continue;
    seen.add((t.title || "").trim().toLowerCase());
    transfer.push(stamp(t, false));
  }
  for (const raw of input.extras || []) {
    if (!room()) break;
    const text = tidy(raw || "", 200);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    create.push(stamp(fresh(text), false));
  }
  return { handoffId, title, create, transfer };
}

// ── Answering a whole hand-off (also fine for a single ask) ────────
// Each returns the tasks that changed; anything the person may not change,
// or that is already answered or done, is left alone.
const changed = <T>(xs: (T | null)[]) => xs.filter((x): x is T => !!x);

// One tap: every part still waiting becomes theirs.
export function acceptAll<T extends OwnedTask>(tasks: T[], uid: string, now: number): T[] {
  return changed(tasks.map(t => acceptTask(t, uid, now)));
}
// "Can't do it": everything not finished goes back to the asker. The note
// is kept once, on the lead (or the first task).
export function declineAll<T extends OwnedTask>(tasks: T[], uid: string, now: number, note?: string): T[] {
  let noted = false;
  const ordered = [...tasks].sort((a, b) => Number(!!b.handoffLead) - Number(!!a.handoffLead));
  return changed(ordered.map(t => {
    const r = declineTask(t, uid, now, noted ? undefined : note);
    if (r) noted = true;
    return r;
  }));
}
// The asker takes the open parts back as their own plain tasks.
export function takeBackAll<T extends OwnedTask>(tasks: T[], uid: string): T[] {
  return changed(tasks.map(t => takeBackTask(t, uid)));
}
export function askAgainAll<T extends OwnedTask>(tasks: T[], uid: string, now: number): T[] {
  return changed(tasks.map(t => askAgain(t, uid, now)));
}

// True when finishing `task` just now finished the whole hand-off it is in.
export function finishesHandoff(task: OwnedTask, all: OwnedTask[]): boolean {
  if (!task.handoffId || !isTaskDone(task)) return false;
  const rest = all.filter(t => t.handoffId === task.handoffId && t.id !== task.id && isAsk(t)
    && t.assigneeUid === task.assigneeUid);
  return rest.every(isTaskDone);
}
