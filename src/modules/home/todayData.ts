// ─── Today screen data (pure, testable) ────────────────────────────
// Turns the raw saved docs into the two short lists on Today:
// "Needs you" (most urgent first, max 5) and "This week".
import { daysUntilDue, displayAmount, billIsFor, autopayStatus, type Bill } from "../../core/bills";
import { taskIsFor, type OwnedTask } from "../../core/taskOwnership";
import { askedOfMe, askedByMe, partnerLine, askerLine, askerStatus, loopDetail, type LoopItem, type LoopStatusView } from "../../core/partnerLoop";
import { daysUntilBirthday, todayLocal } from "../../core/dateAwareness";
import { formatMoney } from "../../shared/utils/money";
import { expandEvents } from "../../core/repeat";

export type NeedsKind = "bill" | "task" | "school" | "birthday" | "trip";

export interface NeedsItem {
  id: string;
  kind: NeedsKind;
  label: string;
  detail: string;
  tab: string;          // where tapping it goes
  urgent: boolean;      // overdue / today
  billId?: string;      // bill items get a Paid button
  taskId?: string;      // a task someone asked you to do: Done / I'm on it / Can't do it
  handoffKey?: string;  // a whole hand-off someone passed you (see TodayData.forMe)
  askState?: "waiting" | "onIt";   // waiting for your answer, or yours since you said yes
}

export interface Person { name?: string; birthday?: string; birthDate?: string }

export interface TaskLike extends Partial<Omit<OwnedTask, "id">> { id?: string; title?: string; text?: string; status?: string; done?: boolean; dueDate?: string }
export interface SchoolLike { id?: string; title?: string; child?: string; date?: string; requiresAction?: boolean; actionDeadline?: string }
export interface TripLike { destination?: string; departureDate?: string; date?: string; packingList?: { done?: boolean }[] }
export interface EventLike { title?: unknown; time?: unknown; date?: unknown; repeats?: boolean }

export interface TodayDocs {
  bills?: Bill[];
  tasks?: TaskLike[];
  school?: SchoolLike[];
  trips?: TripLike[];
  people?: Person[];
}

export const NEEDS_MAX = 5;

const dayDiff = (iso: string | undefined, today: string): number | null => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const a = new Date(iso.slice(0, 10) + "T00:00:00").getTime();
  const b = new Date(today + "T00:00:00").getTime();
  return Math.round((a - b) / 86400000);
};

const isDone = (t: TaskLike) => t?.status === "completed" || t?.status === "done" || t?.done === true;

const whenWord = (d: number) => (d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`);
const dueWord = (d: number | null) => (d == null ? "soon" : d < 0 ? `${-d} day${d < -1 ? "s" : ""} ago` : whenWord(d));

export function tripDays(trip: TripLike, today: string): number | null {
  return dayDiff(trip?.departureDate || trip?.date, today);
}

// The next trip that hasn't started yet (or starts today).
export function nextTrip(trips: TripLike[] = [], now: Date = new Date()): { trip: TripLike; days: number } | null {
  const today = todayLocal(now);
  const upcoming = trips
    .map(t => ({ trip: t, days: tripDays(t, today) }))
    .filter((x): x is { trip: TripLike; days: number } => x.days != null && x.days >= 0)
    .sort((a, b) => a.days - b.days);
  return upcoming[0] || null;
}

// viewerUid: whose Today this is. Bills set to the other person, and tasks
// given to someone else, stay off it; tasks waiting for your yes or no and
// tasks you asked for that were declined or left unanswered go on it.
export function buildNeedsYou(docs: TodayDocs, opts: { tripsOn: boolean; now?: Date; viewerUid?: string }): NeedsItem[] {
  const now = opts.now ?? new Date();
  const today = todayLocal(now);
  const out: NeedsItem[] = [];

  // 1. Bills overdue or due today that she pays herself.
  const viewer = opts.viewerUid;
  for (const b of docs.bills || []) {
    if (!b?.name) continue;
    if (viewer && !billIsFor(b, viewer)) continue;
    // Autopay isn't paid until someone confirms it went through. A failed
    // autopay falls through and is listed like any unpaid bill.
    const ap = autopayStatus(b, now);
    if (ap === "scheduled") continue;
    if (ap === "check") {
      out.push({ id: `autopay_${b.id}`, kind: "bill", tab: "budget", urgent: false,
        label: `Check ${b.name} autopay`, detail: "Did it go through? Confirm in Bills" });
      continue;
    }
    const d = daysUntilDue(b, now);
    if (d == null || d > 0) continue;
    const { amount } = displayAmount(b);
    out.push({
      id: `bill_${b.id}`, kind: "bill", billId: b.id, tab: "budget", urgent: true,
      label: d < 0 ? `${b.name} is overdue` : `${b.name} is due today`,
      detail: [amount ? formatMoney(amount) : "", d < 0 ? `${-d} day${d < -1 ? "s" : ""} late` : ""].filter(Boolean).join(" · "),
    });
  }

  // 2. What another adult asked of you: one line each, answered or finished
  //    right here. A hand-off (a whole situation) is one line, not one per
  //    task. Then what you asked for that came back with a no, or no answer
  //    after 2 days.
  const tasks = docs.tasks || [];
  const owned = (t: TaskLike) => ({ ...t, id: t.id || "" }) as OwnedTask;
  const all = tasks.filter(t => t?.id).map(owned);
  const inAsk = new Set<string>();   // tasks already shown as an ask (kept out of the overdue line)
  if (viewer) {
    for (const it of askedOfMe(all, viewer, now.getTime())) {
      for (const t of it.tasks) inAsk.add(t.id);
      const d = dayDiff(it.dueDate, today);
      const late = d != null && d < 0;
      const waiting = it.status === "waiting";
      const due = d == null ? "" : late ? `Overdue, was due ${dueWord(d)}` : `Due ${dueWord(d)}`;
      const progress = !waiting && it.total > 1 ? `${it.doneCount} of ${it.total} done` : "";
      out.push({
        id: `${it.handoffId ? "handoff" : "ask"}_${it.key}`, kind: "task", tab: "plan",
        urgent: waiting || (d != null && d <= 0),
        askState: waiting ? "waiting" : "onIt",
        ...(it.handoffId ? { handoffKey: it.key } : { taskId: it.tasks[0].id }),
        label: partnerLine(it),
        detail: it.handoffId ? [waiting ? loopDetail(it, today) : due, progress].filter(Boolean).join(" · ") : due,
      });
    }
    for (const it of askedByMe(all, viewer, now.getTime())) {
      if (it.status !== "declined" && !it.stale) continue;
      const one = !it.handoffId;
      out.push({ id: `followup_${it.key}`, kind: "task", tab: "plan", urgent: false,
        label: `${it.status === "declined" ? `${it.toName} can't ${one ? "do it" : "take"}` : "No answer yet"}: ${it.title}`,
        detail: it.declineNote ? `"${it.declineNote}"` : `${one ? "Do it yourself" : "Take it back"} or ask again in Plan` });
    }
  }

  // 3. Overdue tasks that are yours (one line, however many there are).
  const overdue = tasks.filter(t => !isDone(t) && t?.dueDate && t.dueDate.slice(0, 10) < today && !(t.id && inAsk.has(t.id)) && (!viewer || taskIsFor(owned(t), viewer)));
  if (overdue.length === 1) {
    out.push({ id: "tasks_overdue", kind: "task", tab: "plan", urgent: true, label: `${overdue[0].title || overdue[0].text || "A task"} is overdue`, detail: "" });
  } else if (overdue.length > 1) {
    out.push({ id: "tasks_overdue", kind: "task", tab: "plan", urgent: true, label: `${overdue.length} tasks are overdue`, detail: "Do one, move the rest" });
  }

  // 4. School deadlines in the next 3 days.
  for (const e of docs.school || []) {
    if (!e?.requiresAction) continue;
    const d = dayDiff(e.actionDeadline || e.date, today);
    if (d == null || d < 0 || d > 3) continue;
    out.push({ id: `school_${e.id || e.title}`, kind: "school", tab: "plan", urgent: d === 0, label: e.title || "School form", detail: `${e.child ? e.child + " · " : ""}needed ${whenWord(d)}` });
  }

  // 5. Birthdays in the next 7 days (deduped by name).
  const seen = new Set<string>();
  for (const p of docs.people || []) {
    const name = (p?.name || "").trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const d = daysUntilBirthday(p.birthday || p.birthDate, now);
    if (d == null || d > 7) continue;
    seen.add(name.toLowerCase());
    out.push({ id: `bday_${name}`, kind: "birthday", tab: "family", urgent: d === 0, label: d === 0 ? `${name}'s birthday is today` : `${name}'s birthday is ${whenWord(d)}`, detail: "" });
  }

  // 6. Trip prep, only if Trips is switched on.
  if (opts.tripsOn) {
    const nt = nextTrip(docs.trips, now);
    if (nt && nt.days <= 14) {
      const list = nt.trip.packingList || [];
      const pct = list.length ? Math.round((list.filter(i => i?.done).length / list.length) * 100) : 0;
      if (pct < 60) out.push({ id: "trip_prep", kind: "trip", tab: "trips", urgent: nt.days <= 3, label: `Pack for ${nt.trip.destination || "your trip"}`, detail: `Leaves ${whenWord(nt.days)} · ${list.length ? `packing ${pct}% done` : "no packing list yet"}` });
    }
  }

  // Urgent first; otherwise keep the order above (bills, tasks, school, ...).
  return out
    .map((it, i) => ({ it, i }))
    .sort((a, b) => Number(b.it.urgent) - Number(a.it.urgent) || a.i - b.i)
    .map(x => x.it)
    .slice(0, NEEDS_MAX);
}

// "3 bills this week · $380": unpaid bills due today through the next 6 days.
export function billsThisWeek(bills: Bill[] = [], now: Date = new Date()): { count: number; total: number } {
  let count = 0, total = 0;
  for (const b of bills) {
    if (!b?.name) continue;
    const d = daysUntilDue(b, now);
    if (d == null || d < 0 || d > 6) continue;
    count++;
    total += displayAmount(b).amount || 0;
  }
  return { count, total: Math.round(total) };
}

export interface DayEvent { title: string; time?: string; date: string; repeats?: boolean }

// Today's and tomorrow's events, earliest first.
export function eventsTodayTomorrow(events: EventLike[] = [], now: Date = new Date()): { today: DayEvent[]; tomorrow: DayEvent[] } {
  const today = todayLocal(now);
  const t = new Date(now); t.setDate(t.getDate() + 1);
  const tomorrow = todayLocal(t);
  // Repeating HerNest events show on each day they fall on.
  const all = expandEvents(events, today, tomorrow);
  const pick = (day: string) => all
    .filter(e => e?.title && typeof e.date === "string" && e.date.slice(0, 10) === day)
    .map(e => ({ title: String(e.title), time: e.time ? String(e.time) : undefined, date: day, ...(e.repeats ? { repeats: true } : {}) }))
    .sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
  return { today: pick(today), tomorrow: pick(tomorrow) };
}

// "Already handled": tasks you asked another adult to take that they have
// accepted and not finished yet. Kept short (at most two) so it never
// crowds out what still needs you.
export interface HandledItem { id: string; title: string; who: string }
export const HANDLED_MAX = 2;

export function alreadyHandled(tasks: OwnedTask[] = [], viewerUid?: string): HandledItem[] {
  if (!viewerUid) return [];
  return tasks
    .filter(t => t && t.state === "accepted" && t.status !== "completed")
    .filter(t => t.createdBy === viewerUid && !!t.assigneeUid && t.assigneeUid !== viewerUid)
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"))
    .slice(0, HANDLED_MAX)
    .map(t => ({ id: t.id, title: t.title || "A task", who: (t.assigneeName || "Your partner").split(" ")[0] }));
}

// "You asked": what the viewer asked another adult to do, with where it
// stands: waiting, they're on it, or done (and when). A finished ask stays
// for two days as a quiet confirmation, then leaves. Declined and long
// unanswered asks are not here: they need her, so they are in "Needs you".
export interface AskedItem { id: string; who: string; label: string; detail: string; status: LoopStatusView; done: boolean }
export const ASKED_MAX = 4;
const ASKED_ORDER = { done: 0, onIt: 1, waiting: 2, declined: 3 } as const;

export function youAsked(tasks: OwnedTask[] = [], viewerUid?: string, now: Date = new Date()): AskedItem[] {
  if (!viewerUid) return [];
  const today = todayLocal(now);
  const shown = (i: LoopItem) => i.status === "done" || i.status === "onIt" || (i.status === "waiting" && !i.stale);
  return askedByMe(tasks.filter(t => t?.id), viewerUid, now.getTime())
    .filter(shown)
    // Newly done first (that is the news), then on it, then waiting.
    .sort((a, b) => ASKED_ORDER[a.status] - ASKED_ORDER[b.status])
    .slice(0, ASKED_MAX)
    .map(i => ({
      id: i.key, who: i.toName, label: askerLine(i),
      detail: i.status === "done" ? "" : loopDetail(i, today),
      status: askerStatus(i, now.getTime()), done: i.status === "done",
    }));
}

// ── Today's hero ────────────────────────────────────────────────────
// One plain sentence about the shape of the day, from the calendar and
// the "needs you" list only. Never guesses.
function clock12(t: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return t;
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`} ${h < 12 ? "AM" : "PM"}`;
}
export function dayHeadline(events: DayEvent[], needs: number, now: Date = new Date()): string {
  const mins = now.getHours() * 60 + now.getMinutes();
  const timed = events.filter(e => e.time && /^\d{1,2}:\d{2}$/.test(e.time.trim()));
  const next = timed.find(e => {
    const [h, m] = e.time!.trim().split(":").map(Number);
    return h * 60 + m >= mins;
  });
  const needsWord = needs === 1 ? "1 thing needs you" : `${needs} things need you`;
  if (next) return `Next up: ${next.title} at ${clock12(next.time!)}.`;
  if (events.length && timed.length === events.length) return needs ? `The calendar is done for today. ${needsWord}.` : "The calendar is done for today.";
  if (events.length) return `${events.length === 1 ? "One thing" : `${events.length} things`} on the calendar today.`;
  if (needs) return `Nothing on the calendar. ${needsWord}.`;
  return "A clear day. Nothing on the calendar.";
}
