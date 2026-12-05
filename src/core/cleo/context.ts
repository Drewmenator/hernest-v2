// ─── Cleo's one context gateway ───────────────────────────────────
// Everything Cleo knows about the household reaches her through
// getCleoContext(). It replaces the overlapping builders she used to be fed
// by (intent-gated retrieve() plus buildAppContext twice per message), and
// the privacy rules live in one place: privacyFilter() below.
//
// renderCleoContext() is pure (no Firebase), so the eval harness renders the
// exact text the app sends from fixture data.
import { summariseBills, type Bill } from "../bills";
import { displayAge } from "../dateAwareness";
import { isUsableInContext } from "../memoryRules";
import { taskIsFor, type OwnedTask } from "../taskOwnership";
import { expandEvents } from "../repeat";
import { loopItems, type LoopItem } from "../partnerLoop";

export type Doc = Record<string, unknown> | null | undefined;
type AnyRec = Record<string, unknown>;

export interface CleoContextData {
  profile: AnyRec;
  family?: Doc;        // { members: FamilyMember[] }
  calendar?: Doc;      // { events } HerNest calendar
  synced?: Doc;        // { events } Google / Outlook / iPhone / email dates
  school?: Doc;        // { events }
  tasks?: Doc;         // { tasks }
  bills?: Doc;         // { bills }
  memory?: Doc;        // cleo_memory_v2 { memories }
  trips?: Doc;         // { trips }
  wellness?: string[]; // plain-words body facts (only shown for wellbeing questions)
  connections?: { googleCanWrite?: boolean; googleConnected?: boolean; iphone?: boolean };
  adults?: string[];   // other adults in her HerNest household (can be sent a request)
}

// What kind of turn this is decides a few optional sections, never the core.
export type ContextFocus = "general" | "money" | "wellbeing" | "planning";

export interface RenderOptions {
  today: string;            // YYYY-MM-DD, local
  userId: string;
  message: string;
  focus: ContextFocus;
  currency?: string;
  maxMemories?: number;
}

export interface RenderedContext { text: string; sections: string[]; memoriesUsed: number }

// ── Memory: active, unexpired, not highly sensitive; ranked to the message ──
export interface MemoryFact { statement: string; type: string; confidence: number; createdAt: number; sensitivity?: string }

const V2_TO_LEGACY_TYPE: Record<string, string> = {
  preference: "preference", decision: "preference", pattern: "preference",
  goal_context: "goal", financial_context: "goal",
  routine: "schedule", obligation: "schedule",
  fact: "family", stress_pattern: "health", warning: "family",
};

export function usableMemoryFacts(doc: Doc, now: number = Date.now()): MemoryFact[] {
  const memories = ((doc?.memories as AnyRec[]) || []);
  const confidence: Record<string, number> = { low: 0.4, medium: 0.7, high: 0.9 };
  return memories
    .filter(m => m && typeof m === "object" && typeof m.content === "string")
    .filter(m => isUsableInContext(m as unknown as Parameters<typeof isUsableInContext>[0], now))
    .filter(m => m.sensitivity !== "high")
    .map(m => ({
      statement: m.content as string,
      type: V2_TO_LEGACY_TYPE[m.type as string] ?? "other",
      confidence: confidence[m.confidence as string] ?? 0.5,
      createdAt: new Date(m.createdAt as string).getTime() || now,
      sensitivity: m.sensitivity as string | undefined,
    }));
}

export function rankMemories(facts: MemoryFact[], query: string, maxCount: number, now = Date.now()): MemoryFact[] {
  if (!facts.length || maxCount <= 0) return [];
  const words = query.toLowerCase().split(/\s+/).filter(w => w.length > 3);
  const typePriority: Record<string, number> = { preference: 15, goal: 12, family: 10, schedule: 8, health: 8 };
  return facts
    .map(f => {
      const fw = f.statement.toLowerCase().split(/\s+/);
      const overlap = words.filter(w => fw.some(x => x.includes(w))).length;
      const days = (now - f.createdAt) / 86_400_000;
      const score = overlap * 20 + f.confidence * 30 + (days < 7 ? 20 : days < 30 ? 10 : 0) + (typePriority[f.type] ?? 0);
      return { f, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCount)
    .map(x => x.f);
}

// ── Privacy: the one place that decides what Cleo may see ─────────────
// - Health and body details only when she's asking about her wellbeing.
// - Highly sensitive memories never (already dropped in usableMemoryFacts).
// - Tasks someone else owns (handed off and not hers) never. The one
//   exception is an ask or hand-off she is part of (she asked, or she was
//   asked): then only its title, the other person's first name, where it
//   stands, the day and a short note (askLines below).
// - No precise location: home area is the city/neighbourhood she typed.
// - Email addresses only for people she'd write to (teachers, family).
export function privacyFilter<T extends { kind: string }>(items: T[], focus: ContextFocus): T[] {
  return items.filter(i => {
    if (i.kind === "health") return focus === "wellbeing";
    return true;
  });
}

// ── Helpers ─────────────────────────────────────────────────────────
const addDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (doc: Doc, key: string) => ((doc?.[key] as AnyRec[]) || []).filter(x => x && typeof x === "object");

function peopleLines(profile: AnyRec, family: Doc, adults?: string[]): string[] {
  const out: string[] = [];
  const name = str(profile.name) || "HerNest user";
  const role = str(profile.role);
  const members = list(family, "members");
  const partnerFromFamily = members.find(m => m.role === "partner");
  const partner = str(partnerFromFamily?.name) || (typeof profile.partner === "string" ? str(profile.partner) : str((profile.partner as AnyRec)?.name));
  out.push(`User: ${name}${role ? ` (${role})` : ""}.${partner ? ` Partner: ${partner}.` : profile.soloParent ? " Solo parent." : ""}`);

  // Kids: the family list is the people list of record; profile.kids fills in
  // for households that never opened Your family.
  const kidRecs = members.filter(m => m.role === "child");
  const kids = (kidRecs.length ? kidRecs : ((profile.kids as AnyRec[]) || [])).map(k => {
    const age = displayAge({ birthDate: str(k.birthDate) || null, age: typeof k.age === "number" ? k.age : null });
    const school = (k.schoolInfo as AnyRec) || {};
    const bits = [
      age != null ? String(age) : "",
      str(school.grade),
      str(school.schoolName) || str(k.school),
      str(k.notes),
    ].filter(Boolean);
    return `${str(k.name)}${bits.length ? ` (${bits.join(", ")})` : ""}`;
  }).filter(k => k && !k.startsWith(" "));
  if (kids.length) out.push(`Kids: ${kids.join("; ")}.`);

  const others = members.filter(m => m.role !== "child" && m.role !== "partner" && str(m.name))
    .slice(0, 8).map(m => `${str(m.name)} (${str(m.relation) || str(m.role)})`);
  if (others.length) out.push(`Other family: ${others.join(", ")}.`);
  if (adults) out.push(adults.length
    ? `In her HerNest household (Cleo can send them a request): ${adults.join(", ")}.`
    : "No other adult has joined her HerNest household, so Cleo can't send anyone a request.");
  if (str(profile.city)) out.push(`Home area: ${str(profile.city)}.`);
  if (str(profile.diet)) out.push(`Diet: ${str(profile.diet)}.`);
  return out;
}

function calendarLines(d: CleoContextData, today: string): string[] {
  const end = addDays(today, 9);
  const seen = new Set<string>();
  // Repeating HerNest events appear once for each day they fall on.
  const events = [...expandEvents(list(d.calendar, "events"), today, end), ...list(d.synced, "events"), ...list(d.school, "events").map((e): AnyRec => ({ ...e, source: "school" }))]
    .filter(e => typeof e.date === "string" && (e.date as string).slice(0, 10) >= today && (e.date as string).slice(0, 10) <= end)
    .filter(e => {
      const k = `${str(e.title).toLowerCase()}|${(e.date as string).slice(0, 10)}|${str(e.time)}`;
      if (seen.has(k)) return false; seen.add(k); return true;
    })
    .sort((a, b) => `${a.date}${a.time || ""}`.localeCompare(`${b.date}${b.time || ""}`))
    .slice(0, 20);
  if (!events.length) return ["CALENDAR (next 10 days): nothing on it."];
  return ["CALENDAR (next 10 days):", ...events.map(e => {
    const t = e.allDay || !e.time ? "all day" : `${e.time}${e.endTime ? `-${e.endTime}` : ""}`;
    return `- ${(e.date as string).slice(0, 10)} ${t} ${str(e.title)}${str(e.location) ? ` @ ${str(e.location)}` : ""}${e.repeats ? " (repeats)" : ""}`;
  })];
}

function taskLines(d: CleoContextData, today: string, userId: string): string[] {
  const open = list(d.tasks, "tasks")
    .filter(t => t.status !== "completed" && !t.done && (!userId || taskIsFor(t as unknown as Parameters<typeof taskIsFor>[0], userId)));
  if (!open.length) return [];
  const overdue = open.filter(t => t.dueDate && (t.dueDate as string) < today);
  const dated = open.filter(t => t.dueDate && (t.dueDate as string) >= today).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const undated = open.filter(t => !t.dueDate);
  const fmt = (t: AnyRec) => `${str(t.title)}${t.dueDate ? ` (due ${t.dueDate})` : ""}`;
  const shown = [...overdue, ...dated, ...undated].slice(0, 12);
  return [`TASKS (her open, ${open.length}${overdue.length ? `, ${overdue.length} overdue` : ""}): ${shown.map(fmt).join("; ")}`];
}

// ── Asks and hand-offs she is part of ───────────────────────────────
// What she asked another adult and where it stands, and what another adult
// asked of her that is still open. Nothing between two other people, and
// only the few fields named in the privacy rules above.
const ASK_DONE_DAYS = 7;   // a finished ask stays answerable for a week
const ASK_MAX = 8;
const localDay = (ts?: number) => {
  if (!ts) return "";
  const x = new Date(ts);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const short = (s: string | undefined, n = 140) => (s || "").replace(/\s+/g, " ").replace(/"/g, "'").trim().slice(0, n);

function askLine(i: LoopItem, mine: boolean): string {
  const other = mine ? (i.toName !== "your partner" ? i.toName : "her partner") : (i.fromName !== "Someone" ? i.fromName : "Another adult");
  const names = (ts: OwnedTask[]) => ts.slice(0, 4).map(t => short(t.title, 80)).join(", ");
  const open = i.tasks.filter(t => t.status !== "completed" && t.state !== "done");
  const finished = i.tasks.filter(t => !open.includes(t));
  // Say who did the finished parts, unless someone else ticked one off.
  const theirs = finished.every(t => !t.completedBy || t.completedBy === i.toUid);
  const doer = !theirs ? "already" : mine ? `${other} has` : "she has";
  const parts = i.total > 1
    ? ` (hand-off of ${i.total} things${finished.length && open.length ? `; ${doer} done: ${names(finished)}; still to do: ${names(open)}` : ""})`
    : "";
  const decline = short(i.declineNote);
  const status = i.status === "done" ? `done${i.at ? ` on ${localDay(i.at)}` : ""}`
    : i.status === "onIt" ? (mine ? `${other} said yes and is on it` : "she said yes, it's hers to do")
    : i.status === "declined" ? `${other} can't do it${decline ? ` ("${decline}")` : ""}, so it's back with her`
    : mine ? `waiting for ${other} to answer${i.stale ? " (no answer for over two days)" : ""}` : "waiting for her answer (she hasn't said yes or no)";
  const note = short(i.note);
  return `- ${mine ? `She asked ${other}` : `${other} asked her`}: ${short(i.title, 120)}${parts}${i.dueDate ? `, for ${i.dueDate.slice(0, 10)}` : ""}. Status: ${status}.${note ? ` ${mine ? "Her" : `${other}'s`} note: "${note}"` : ""}`;
}

function askLines(d: CleoContextData, userId: string, now: number): string[] {
  if (!userId) return [];
  const items = loopItems(list(d.tasks, "tasks") as unknown as OwnedTask[], now)
    .filter(i => i.fromUid !== i.toUid && (i.fromUid === userId || i.toUid === userId));
  const byDay = (a: LoopItem, b: LoopItem) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
  const recent = (i: LoopItem) => i.status !== "done" || (i.at != null && now - i.at <= ASK_DONE_DAYS * 86_400_000);
  const asked = items.filter(i => i.fromUid === userId && recent(i))
    .sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || byDay(a, b)).slice(0, ASK_MAX);
  const ofHer = items.filter(i => i.toUid === userId && (i.status === "waiting" || i.status === "onIt"))
    .sort(byDay).slice(0, ASK_MAX);
  if (!asked.length && !ofHer.length) return [];
  return ["ASKS BETWEEN THE ADULTS (only the ones she is part of):", ...asked.map(i => askLine(i, true)), ...ofHer.map(i => askLine(i, false))];
}

function billLines(d: CleoContextData, today: string, currency: string): string[] {
  const bills = list(d.bills, "bills") as unknown as Bill[];
  if (!bills.length) return [];
  const s = summariseBills(bills, new Date(`${today}T12:00:00`));
  const amt = (n: number | null) => (n ? ` ${currency}${Math.round(n).toLocaleString()}` : "");
  const due = (days: number) => addDays(today, days);
  const parts = [
    ...s.overdue.map(b => `${b.name}${amt(b.amount)} OVERDUE (${-b.days}d late)`),
    ...s.dueSoon.map(b => `${b.name}${amt(b.amount)} due ${due(b.days)}${b.autopay ? " (autopay)" : ", not marked paid"}`),
  ];
  return [`BILLS (${s.total} tracked): ${parts.length ? parts.join("; ") : "nothing due in the next 7 days"}.`];
}

function tripLines(d: CleoContextData, today: string): string[] {
  const next = list(d.trips, "trips").filter(t => typeof t.date === "string" && (t.date as string).slice(0, 10) > today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
  return next ? [`NEXT TRIP: ${str(next.dest) || str(next.name)} on ${(next.date as string).slice(0, 10)}.`] : [];
}

function connectionLines(d: CleoContextData): string[] {
  const c = d.connections || {};
  const bits = [
    c.googleConnected ? `Google Calendar connected${c.googleCanWrite ? ", Cleo can add events" : " (read only: reconnect to let Cleo add events)"}` : "",
    c.iphone ? "iPhone calendar connected" : "",
  ].filter(Boolean);
  return bits.length ? [`CONNECTED: ${bits.join("; ")}.`] : [];
}

// ── The renderer ────────────────────────────────────────────────────
export function renderCleoContext(d: CleoContextData, o: RenderOptions): RenderedContext {
  const now = new Date(`${o.today}T12:00:00`).getTime();
  const mems = rankMemories(usableMemoryFacts(d.memory, now), o.message, o.maxMemories ?? 6, now);
  const blocks = privacyFilter([
    { kind: "people", lines: peopleLines(d.profile || {}, d.family, d.adults) },
    { kind: "calendar", lines: calendarLines(d, o.today) },
    { kind: "tasks", lines: taskLines(d, o.today, o.userId) },
    { kind: "asks", lines: askLines(d, o.userId, now) },
    { kind: "bills", lines: billLines(d, o.today, o.currency || "$") },
    { kind: "trips", lines: o.focus === "planning" || o.focus === "money" ? tripLines(d, o.today) : [] },
    { kind: "connections", lines: connectionLines(d) },
    { kind: "memory", lines: mems.filter(m => m.type !== "health").length ? ["CLEO REMEMBERS:", ...mems.filter(m => m.type !== "health").map(m => `- ${m.statement}`)] : [] },
    { kind: "health", lines: [
      ...(d.wellness?.length ? [`BODY (measured): ${d.wellness.join(", ")}.`] : []),
      ...mems.filter(m => m.type === "health").map(m => `- ${m.statement}`),
    ] },
  ], o.focus).filter(b => b.lines.length);
  return {
    text: blocks.map(b => b.lines.join("\n")).join("\n"),
    sections: blocks.map(b => b.kind),
    memoriesUsed: mems.length,
  };
}

export function focusFor(intent: string, feature: string): ContextFocus {
  if (intent === "emotional_support" || intent === "wellness_check" || feature === "wellness_coach") return "wellbeing";
  if (feature === "household_cfo" || ["financial_analysis", "spending_review", "debt_strategy", "goal_planning"].includes(intent)) return "money";
  if (intent === "planning" || intent === "decision_support" || intent === "household_summary") return "planning";
  return "general";
}
