// ─── The Fridge Door: what goes where ────────────────────────────────
// Pure rules that turn what Cleo read into destinations. Each destination
// becomes a card she approves; nothing here writes anything.
//
//   events      → calendar cards (the same create_calendar_event path as chat)
//   tasks       → Plan task cards ("Return the permission slip by Friday")
//   a bill      → the Bills form, filled in for her to check
//   an invite   → the party on the calendar, plus an optional gift task
import type { Reading, Destination, ReadEvent, CaptureResult, FiledKind, Capture, CaptureKind } from "./captureTypes";
import { KIND_LABEL } from "./captureTypes";

export const MAX_EVENTS = 6;
export const MAX_TASKS = 4;

const dayBefore = (date: string): string => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function eventInput(e: ReadEvent): Record<string, unknown> {
  return {
    title: e.title,
    date: e.date,
    ...(e.start ? { start: e.start } : {}),
    ...(e.start && e.end && e.end > e.start ? { end: e.end } : {}),
    ...(e.location ? { location: e.location } : {}),
    ...(e.notes ? { notes: e.notes } : {}),
  };
}

export function planDestinations(reading: Reading, today: string): Destination[] {
  const out: Destination[] = [];

  // A bill goes to Bills and nowhere else: HerNest already reminds whoever
  // pays before it's due, so a "pay it" task or a due-date event would only
  // be a second copy of the same thing.
  if (reading.bill && (reading.kind === "bill" || (!reading.events.length && !reading.tasks.length))) {
    const b = reading.bill;
    return [{ key: "bill:0", kind: "bill", draft: { ...b }, label: `Bill: ${b.name}` }];
  }

  // Dates already gone are left out (an old flyer, last week's game).
  const seenEvents = new Set<string>();
  const events = reading.events.filter(e => {
    if (e.date < today) return false;
    const k = `${norm(e.title)}|${e.date}|${e.start || ""}`;
    if (seenEvents.has(k)) return false;
    seenEvents.add(k);
    return true;
  }).slice(0, MAX_EVENTS);
  events.forEach((e, i) => out.push({ key: `event:${i}`, kind: "event", tool: "create_calendar_event", input: eventInput(e), label: e.title }));

  const school = reading.kind === "flyer" || reading.kind === "permission_slip";
  const tasks = reading.tasks.slice(0, MAX_TASKS).map(t => ({ ...t }));
  // A permission slip always has one job: get it back to school.
  if (reading.kind === "permission_slip" && !tasks.length) {
    tasks.push({ title: "Sign and return the permission slip" });
  }
  const seenTasks = new Set<string>();
  tasks.forEach((t, i) => {
    const k = norm(t.title);
    if (!k || seenTasks.has(k)) return;
    seenTasks.add(k);
    out.push({
      key: `task:${i}`, kind: "task", tool: "add_task", label: t.title,
      input: {
        title: t.title,
        // A deadline that has passed is dropped; the task itself still matters.
        ...(t.dueDate && t.dueDate >= today ? { dueDate: t.dueDate } : {}),
        category: school ? "School" : "family",
      },
    });
  });

  // A party: offer a gift task too. Optional, and never a second one.
  if (reading.kind === "invite" && events.length) {
    const who = reading.giftFor?.trim();
    const title = who ? `Get a gift for ${who}` : "Get a gift for the party";
    const already = [...seenTasks].some(k => k.includes("gift") || k.includes("present"));
    if (!already) {
      const due = dayBefore(events[0].date);
      out.push({
        key: "task:gift", kind: "task", tool: "add_task", label: title, optional: true,
        input: { title, ...(due >= today ? { dueDate: due } : {}), category: "family" },
      });
    }
  }

  return out;
}

// ── Provenance: what a capture became ────────────────────────────────

// The minimum of a Cleo proposal and done action this file needs (see
// core/cleo/types). Kept structural so the rules stay testable on their own.
export interface FiledProposal {
  id: string; tool: string; state: string; title: string; idempotencyKey: string;
  input: Record<string, unknown>;
  outcome?: { status?: string; data?: Record<string, unknown>; undo?: { input?: Record<string, unknown> } };
}
export interface FiledDone { id: string; undone?: boolean; undo?: { input?: Record<string, unknown> } }

const WHERE: Record<string, string> = { google: "Google Calendar", apple: "iPhone calendar", hernest: "HerNest calendar" };

// The things from one run that are really there now: approved, done, and
// not undone since. Each carries the id of the task or event it created.
export function resultsFromRun(proposals: FiledProposal[], done: FiledDone[], now = Date.now()): CaptureResult[] {
  const out: CaptureResult[] = [];
  for (const p of proposals) {
    if (p.state !== "done") continue;
    const d = done.find(x => x.id === p.idempotencyKey);
    if (d?.undone) continue;
    const undoInput = p.outcome?.undo?.input || d?.undo?.input || {};
    if (p.tool === "add_task") {
      const id = String(p.outcome?.data?.taskId || undoInput.id || "");
      if (id) out.push({ kind: "task", id, title: String(p.input.title || p.title), where: "Plan", at: now });
    } else if (p.tool === "create_calendar_event") {
      const id = String(p.outcome?.data?.eventId || undoInput.id || "");
      const target = String(undoInput.target || p.input.target || "hernest");
      if (id) out.push({ kind: "event", id, title: String(p.input.title || p.title), where: WHERE[target] || "Calendar", at: now });
    }
  }
  return out;
}

const sameResult = (a: CaptureResult, b: CaptureResult) => a.kind === b.kind && a.id === b.id;

// Replace the results of the given kinds with a fresh list (an Undo takes
// one away), keeping when each was first filed. Other kinds are untouched.
export function mergeResults(existing: CaptureResult[], fresh: CaptureResult[], kinds: FiledKind[]): CaptureResult[] {
  const kept = existing.filter(r => !kinds.includes(r.kind));
  const next = fresh.map(r => existing.find(e => sameResult(e, r)) || r);
  return [...kept, ...next];
}

export function addResult(existing: CaptureResult[], r: CaptureResult): CaptureResult[] {
  return existing.some(e => sameResult(e, r)) ? existing : [...existing, r];
}

export const sameResults = (a: CaptureResult[], b: CaptureResult[]) =>
  a.length === b.length && a.every(r => b.some(x => sameResult(x, r)));

// The photo a task, bill or event came from, if any.
export function captureForItem<C extends Pick<Capture, "id" | "results">>(captures: C[], kind: FiledKind, id: string): C | undefined {
  return captures.find(c => c.results.some(r => r.kind === kind && r.id === id));
}

const NOUN: Record<FiledKind, [string, string]> = { event: ["event", "events"], task: ["task", "tasks"], bill: ["bill", "bills"] };

// "Became 2 events and a task", for the Fridge Door list.
export function becameLine(c: Pick<Capture, "status" | "results" | "offered" | "bill">): string {
  if (c.status === "reading") return "Cleo is reading it";
  if (c.status === "unread") return "Saved. Cleo couldn't read this one.";
  if (!c.results.length) {
    if (c.bill) return "A bill, waiting for you to check";
    return c.offered > 0 ? "Nothing added yet" : "Saved. Nothing to file.";
  }
  const parts = (["event", "task", "bill"] as FiledKind[]).map(k => {
    const n = c.results.filter(r => r.kind === k).length;
    if (!n) return "";
    return n === 1 ? `${k === "event" ? "an" : "a"} ${NOUN[k][0]}` : `${n} ${NOUN[k][1]}`;
  }).filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `Became ${list}`;
}

export function kindLine(kind: CaptureKind): string {
  const l = KIND_LABEL[kind];
  if (kind === "other") return "Here's what I found";
  return `Looks like ${/^[aeiou]/i.test(l) ? "an" : "a"} ${l.toLowerCase()}`;
}
