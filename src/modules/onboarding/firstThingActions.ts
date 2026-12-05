// ─── Doing the first thing ─────────────────────────────────────────
// Writes go through the same doors the app uses when she adds an event,
// a bill or a task by hand: the calendar list (Plan → Week) and the
// per-item records (Bills, Plan). Nothing here waits forever: a write
// that hasn't been confirmed after a few seconds is already saved on the
// phone and syncs later, so setup can always finish.
import { loadData, saveData } from "../../core/firebase";
import { createItem, listItems, removeItem } from "../../core/householdItems";
import { bus } from "../../core/events";
import { withTimeout, TIMED_OUT } from "../../core/timeout";
import { eventsInWindow, loadUpcomingEvents, type SimpleEvent } from "../../core/upcomingEvents";
import type { Bill } from "../../core/bills";
import {
  buildSchoolRun, buildBill, buildTomorrowTask, schoolRunReceipt, billReceipt, taskReceipt, tomorrowOf,
  findSameBill, billAlreadyThere,
  type FirstThingKind, type BillDraft, type Receipt,
} from "./firstThing";

const WRITE_WAIT_MS = 4000;
const READ_WAIT_MS = 4000;

export interface FirstThingResult { kind: FirstThingKind; receipt: Receipt; undo: () => Promise<void> }

// true once the server has it; false when it is still waiting to sync.
async function settled(p: Promise<unknown>): Promise<boolean> {
  return (await withTimeout(p.then(() => true), WRITE_WAIT_MS)) === true;
}

// Whether this phone can alert her. Asks for permission the first time,
// the same way setting a reminder in Plan does. Off the phone: false.
async function canAlert(uid: string): Promise<boolean> {
  try {
    const { ensureReminderPermission } = await import("../../core/localNotifications");
    return (await withTimeout(ensureReminderPermission(uid), 20_000, false)) === true;
  } catch { return false; }
}

type SavedEvent = { id?: string };

export async function addSchoolRun(uid: string, time: string, kids: Array<{ name: string }>): Promise<FirstThingResult> {
  // One event that repeats every weekday (see core/repeat.ts).
  const event = buildSchoolRun(time, kids);
  // Append to what's saved (never rewrite the list from memory).
  const saved = ((await loadData(uid, "calendar"))?.events as SavedEvent[]) || [];
  const synced = await settled(saveData(uid, "calendar", { events: JSON.parse(JSON.stringify([...saved, event])) }));
  bus.publish("plan.calendar.event.added", event, { userId: uid, source: "onboarding" }).catch(() => {});
  return {
    kind: "school_run",
    receipt: schoolRunReceipt(event, synced),
    undo: async () => {
      const now = ((await loadData(uid, "calendar"))?.events as SavedEvent[]) || [];
      await settled(saveData(uid, "calendar", { events: now.filter(e => e.id !== event.id) }));
    },
  };
}

// The household already has a bill with this name: nothing was added.
export interface BillExists { exists: true; bill: Bill; say: string }

const BILL_CHECK_WAIT_MS = 2500;

export async function addFirstBill(uid: string, draft: BillDraft): Promise<FirstThingResult | BillExists> {
  // Her partner (or she, on another phone) may have added it already. A slow
  // or failed read never blocks adding: it counts as "nothing there".
  const have = await withTimeout(listItems<Bill>(uid, "bills"), BILL_CHECK_WAIT_MS, [] as Bill[]);
  const same = findSameBill(draft.name, have);
  if (same) return { exists: true, bill: same, say: billAlreadyThere(same) };

  const bill: Bill = buildBill(draft);
  const synced = await settled(createItem(uid, "bills", bill));
  const alerts = await canAlert(uid);
  return {
    kind: "bill",
    receipt: billReceipt(bill, alerts, synced),
    undo: async () => { await settled(removeItem(uid, "bills", bill.id)); },
  };
}

export async function addTomorrowTask(uid: string, title: string): Promise<FirstThingResult> {
  // Ask about alerts first: the reminder time is only saved if they're on.
  const alerts = await canAlert(uid);
  const task = buildTomorrowTask(title, uid, alerts);
  const synced = await settled(createItem(uid, "tasks", task));
  bus.publish("plan.task.created", task, { userId: uid, source: "onboarding" }).catch(() => {});
  return {
    kind: "tomorrow",
    receipt: taskReceipt(task, alerts, synced),
    undo: async () => { await settled(removeItem(uid, "tasks", task.id)); },
  };
}

// What is already on tomorrow (her calendars, school dates). Empty when
// nothing is connected yet, or when the read is slow.
export async function loadTomorrow(uid: string): Promise<SimpleEvent[]> {
  const r = await withTimeout(loadUpcomingEvents(uid, 2).catch(() => [] as SimpleEvent[]), READ_WAIT_MS);
  return r === TIMED_OUT ? [] : eventsInWindow(r, tomorrowOf(), 1);
}

// Where onboarding state lives (the profile doc), so she is never asked twice.
export async function recordFirstThing(uid: string, kind: FirstThingKind | "skipped"): Promise<void> {
  await settled(saveData(uid, "profile", { firstThing: { kind, at: Date.now() } }));
}
