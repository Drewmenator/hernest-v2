import { loadData, clearDataCaches } from "../../core/firebase";
import { bus } from "../../core/events";

// ── Shared home-data fetch ─────────────────────────────────────────
// Three cards used to fire their own loadData bursts for the same docs.
// One promise per uid per mount-window; each card derives its own state.
// Stored documents of many older shapes; each card checks the fields it reads.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type HomeDocs = Record<string, any>;
let _homeDocs: { uid: string; at: number; p: Promise<HomeDocs> } | null = null;
export function loadHomeDocs(uid: string): Promise<HomeDocs> {
  if (_homeDocs && _homeDocs.uid === uid && Date.now() - _homeDocs.at < 30_000) return _homeDocs.p;
  const p = (async () => {
    const [tasks, budgetV2, budgetV1, calendar, school, trips, circle, thrive, bills, calendarSynced] = await Promise.all([
      loadData(uid, "tasks"),
      loadData(uid, "budget_v2"),
      loadData(uid, "budget"),
      loadData(uid, "calendar"),
      loadData(uid, "school"),
      loadData(uid, "trips"),
      loadData(uid, "circle"),
      loadData(uid, "thrive"),
      loadData(uid, "bills"),
      // Google / Outlook / iPhone calendars and dates found in email.
      loadData(uid, "calendar_synced"),
    ]);
    return { tasks, budget: budgetV2 || budgetV1, calendar, school, trips, circle, thrive, bills, calendarSynced };
  })();
  _homeDocs = { uid, at: Date.now(), p };
  return p;
}


// After a change made from Today (e.g. a bill marked paid), read fresh.
export function invalidateHomeDocs(): void { _homeDocs = null; }

// An event added on this phone (by hand in Plan, or by Cleo) should be on
// Today the moment she comes back to it, not up to 30 seconds later.
bus.subscribe("plan.calendar.event.added", invalidateHomeDocs);

// Pull to refresh / resume: also forget the short read caches underneath,
// so changes made on another phone in the last minute show up.
export function refreshHomeDocs(): void {
  _homeDocs = null;
  clearDataCaches();
}
