// ─── Task ownership actions (app) ─────────────────────────────────
// Each answer runs as a transaction on the task's own record, so the asker
// and the assignee acting at the same moment can't undo each other.
// Rules live in taskOwnership.ts.
import { useStore } from "./store";
import { bus } from "./events";
import { createItem, mutateItem, mutateItems, listItems } from "./householdItems";
import {
  buildHandoff, acceptAll, declineAll, takeBackAll, askAgainAll, finishesHandoff,
  type HandoffLead, type HandoffPlan,
} from "./partnerLoop";
import {
  proposeTask, acceptTask, declineTask, completeTask, reopenTask, takeBackTask, askAgain,
  type OwnedTask, type Who,
} from "./taskOwnership";

const firstName = (s?: string | null) => (s || "").trim().split(/\s+/)[0] || "";

// The signed-in person, named the way the other adults will see them.
export function currentWho(): Who | null {
  const s = useStore.getState();
  const uid = s.user?.uid;
  if (!uid) return null;
  const member = s.householdMembers.find(m => m.uid === uid);
  const name = firstName((s.profile as { name?: string } | null)?.name) || firstName(member?.displayName) || firstName(s.user?.displayName) || "Someone";
  return { uid, name };
}

// The other adults in this household who have HerNest (they can say yes or no).
export function otherAdults(): Who[] {
  const s = useStore.getState();
  const me = s.user?.uid;
  return s.householdMembers
    .filter(m => m.uid && m.uid !== me)
    .map(m => ({ uid: m.uid, name: firstName(m.displayName) || "Partner" }));
}

// Find another adult by name (first name or full name, any case).
export function findAdult(name: string): Who | null {
  const want = name.trim().toLowerCase();
  if (!want) return null;
  const s = useStore.getState();
  const me = s.user?.uid;
  const m = s.householdMembers.find(x => x.uid !== me && x.displayName &&
    (x.displayName.trim().toLowerCase() === want || firstName(x.displayName).toLowerCase() === firstName(want).toLowerCase()));
  return m ? { uid: m.uid, name: firstName(m.displayName) } : null;
}

// Give a new task to another adult. It starts as "asked", never accepted.
export async function proposeNewTask<T extends { id: string; title?: string }>(task: T, to: Who): Promise<(T & OwnedTask) | null> {
  const me = currentWho();
  if (!me) return null;
  const t = proposeTask(task, me, to, Date.now());
  await createItem(me.uid, "tasks", t);
  // Only the person asked is told (toUid), not every adult in the household.
  await bus.publish("plan.task.proposed", { id: t.id, title: t.title, assigneeName: to.name, toUid: to.uid }, { userId: me.uid, source: "plan" }).catch(() => {});
  return t;
}

async function change(task: OwnedTask, fn: (cur: OwnedTask, me: Who, now: number) => OwnedTask | null): Promise<OwnedTask | null> {
  const me = currentWho();
  if (!me) return null;
  const now = Date.now();
  return mutateItem<OwnedTask>(me.uid, "tasks", task.id, cur => fn(cur, me, now), task);
}

// Yes, or "can't do it" with an optional short note for the asker.
export async function answerTask(task: OwnedTask, yes: boolean, note?: string): Promise<OwnedTask | null> {
  const r = await change(task, (cur, me, now) => (yes ? acceptTask(cur, me.uid, now) : declineTask(cur, me.uid, now, note)));
  const me = currentWho();
  // The answer goes back to whoever asked, and only to them.
  if (r && me) await bus.publish(yes ? "plan.task.accepted" : "plan.task.declined", { id: r.id, title: r.title, toUid: r.createdBy, ...(r.declineNote ? { note: r.declineNote } : {}) }, { userId: me.uid, source: "plan" }).catch(() => {});
  return r;
}

export async function setTaskDone(task: OwnedTask, done: boolean): Promise<OwnedTask | null> {
  const r = await change(task, (cur, me, now) => (done ? completeTask(cur, me, now) : reopenTask(cur, me.uid, now)));
  const me = currentWho();
  if (r && done && me) {
    await bus.publish("plan.task.completed", r, { userId: me.uid, source: "plan" }).catch(() => {});
    // The last part of a hand-off: tell the asker once that all of it is done.
    if (r.handoffId && r.createdBy && r.createdBy !== me.uid) {
      const all = await listItems<OwnedTask>(me.uid, "tasks").catch(() => [] as OwnedTask[]);
      const others = all.filter(t => t.id !== r.id);
      if (finishesHandoff(r, [...others, r])) {
        await bus.publish("plan.handoff.completed", { handoffId: r.handoffId, title: r.handoffTitle || r.title, toUid: r.createdBy }, { userId: me.uid, source: "plan" }).catch(() => {});
      }
    }
  }
  return r;
}

// ── The Handoff: a whole situation, one ask ───────────────────────
// Bundles the event or task with what goes with it and asks another adult
// to take all of it. Nothing is theirs until they say yes.
export async function sendHandoff(input: {
  lead: HandoffLead; related?: OwnedTask[]; extras?: string[]; note?: string; to: Who;
}): Promise<HandoffPlan | null> {
  const me = currentWho();
  if (!me) return null;
  const plan = buildHandoff({ ...input, from: me, now: Date.now(), newId: () => crypto.randomUUID() });
  if (!plan) return null;
  // Tasks already on the list move in one transaction, and only if they are
  // still open and nobody else's (someone may have just ticked one off).
  const next = new Map(plan.transfer.map(t => [t.id, t]));
  const moved = plan.transfer.length
    ? await mutateItems<OwnedTask>(me.uid, "tasks", [...next.keys()],
        cur => (cur.status === "completed" || cur.assigneeUid ? null : { ...cur, ...handoffFields(next.get(cur.id)!) }),
        input.lead.kind === "task" ? [input.lead.task, ...(input.related || [])] : input.related || [])
    : [];
  // The task being handed off was finished or given away in the meantime.
  if (input.lead.kind === "task" && !moved.some(t => t.id === (input.lead as { task: OwnedTask }).task.id)) return null;
  await Promise.all(plan.create.map(t => createItem(me.uid, "tasks", t)));
  await bus.publish("plan.handoff.sent", {
    handoffId: plan.handoffId, title: plan.title, count: plan.create.length + moved.length,
    assigneeName: input.to.name, toUid: input.to.uid,
  }, { userId: me.uid, source: "plan" }).catch(() => {});
  return { ...plan, transfer: moved };
}

// Only what a hand-off sets, so an edit someone just made to the task
// (a new title, a due date) is kept when it moves.
const HANDOFF_KEYS = ["status", "createdBy", "createdByName", "assigneeUid", "assigneeName", "state", "proposedAt",
  "handoffId", "handoffTitle", "handoffLead", "handoffNote", "handoffEvent"] as const;
function handoffFields(t: OwnedTask): Partial<OwnedTask> {
  const out: Record<string, unknown> = {};
  for (const k of HANDOFF_KEYS) if (t[k] !== undefined) out[k] = t[k];
  return out as Partial<OwnedTask>;
}

async function changeAll(tasks: OwnedTask[], fn: (cur: OwnedTask, me: Who, now: number) => OwnedTask | null): Promise<OwnedTask[]> {
  const me = currentWho();
  if (!me || !tasks.length) return [];
  const now = Date.now();
  // Decided per task from its saved version, all in one transaction.
  return mutateItems<OwnedTask>(me.uid, "tasks", tasks.map(t => t.id), cur => fn(cur, me, now), tasks);
}

// The partner takes all of it with one tap, or passes with a short note
// (kept once, on the lead).
export async function answerHandoff(tasks: OwnedTask[], yes: boolean, note?: string): Promise<OwnedTask[]> {
  const lead = tasks.find(t => t.handoffLead) || tasks[0];
  const r = await changeAll(tasks, (cur, me, now) => (yes
    ? acceptAll([cur], me.uid, now)[0]
    : declineAll([cur], me.uid, now, cur.id === lead?.id ? note : undefined)[0]) ?? null);
  const me = currentWho();
  if (r.length && me && lead) {
    await bus.publish(yes ? "plan.handoff.accepted" : "plan.handoff.declined", {
      handoffId: lead.handoffId, title: lead.handoffTitle || lead.title, toUid: lead.createdBy,
      ...(!yes && note?.trim() ? { note: note.trim().slice(0, 140) } : {}),
    }, { userId: me.uid, source: "plan" }).catch(() => {});
  }
  return r;
}

// The asker takes the open parts back, or asks again.
export const takeBackHandoff = (tasks: OwnedTask[]) => changeAll(tasks, (cur, me) => takeBackAll([cur], me.uid)[0] ?? null);

export async function askAgainHandoff(tasks: OwnedTask[]): Promise<OwnedTask[]> {
  const r = await changeAll(tasks, (cur, me, now) => askAgainAll([cur], me.uid, now)[0] ?? null);
  const me = currentWho();
  const lead = tasks.find(t => t.handoffLead) || tasks[0];
  if (r.length && me && lead) {
    await bus.publish("plan.handoff.sent", { handoffId: lead.handoffId, title: lead.handoffTitle || lead.title, count: r.length, assigneeName: lead.assigneeName, toUid: lead.assigneeUid }, { userId: me.uid, source: "plan" }).catch(() => {});
  }
  return r;
}

export const takeBack = (task: OwnedTask) => change(task, (cur, me) => takeBackTask(cur, me.uid));

export async function askAgainTask(task: OwnedTask): Promise<OwnedTask | null> {
  const r = await change(task, (cur, me, now) => askAgain(cur, me.uid, now));
  const me = currentWho();
  if (r && me) await bus.publish("plan.task.proposed", { id: r.id, title: r.title, assigneeName: r.assigneeName, toUid: r.assigneeUid }, { userId: me.uid, source: "plan" }).catch(() => {});
  return r;
}
