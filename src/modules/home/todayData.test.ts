import { describe, it, expect } from "vitest";
import { buildNeedsYou, billsThisWeek, eventsTodayTomorrow, nextTrip, alreadyHandled, youAsked, dayHeadline, NEEDS_MAX } from "./todayData";
import type { Bill } from "../../core/bills";

const NOW = new Date(2026, 9, 21, 8); // Wed 2026-10-21, 8am local

const bill = (id: string, dueDate: string, extra: Partial<Bill> = {}): Bill =>
  ({ id, name: id, cadence: "once", dueDate, amount: 100, ...extra });

describe("buildNeedsYou", () => {
  it("is empty when nothing is due", () => {
    expect(buildNeedsYou({}, { tripsOn: true, now: NOW })).toEqual([]);
  });

  it("lists overdue and due-today bills with a Paid target, skips autopay and later bills", () => {
    const items = buildNeedsYou({ bills: [
      bill("Rent", "2026-10-21"),
      bill("Water", "2026-10-18"),
      bill("Netflix", "2026-10-21", { autopay: true }),
      bill("Phone", "2026-10-25"),
    ] }, { tripsOn: false, now: NOW });
    expect(items.map(i => i.label)).toEqual(["Rent is due today", "Water is overdue"]);
    expect(items[0].billId).toBe("Rent");
    expect(items[1].detail).toBe("$100 · 3 days late");
  });

  it("collapses overdue tasks into one line and ignores done ones", () => {
    const items = buildNeedsYou({ tasks: [
      { title: "Call dentist", dueDate: "2026-10-19" },
      { title: "Sign form", dueDate: "2026-10-20" },
      { title: "Old", dueDate: "2026-10-01", status: "completed" },
      { title: "Later", dueDate: "2026-10-30" },
    ] }, { tripsOn: false, now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe("2 tasks are overdue");
  });

  it("includes school actions due within 3 days and birthdays within 7", () => {
    const items = buildNeedsYou({
      school: [
        { title: "Field trip form", requiresAction: true, actionDeadline: "2026-10-23", child: "Ava" },
        { title: "Book fair", requiresAction: true, date: "2026-10-30" },
        { title: "Picture day", requiresAction: false, date: "2026-10-22" },
      ],
      people: [{ name: "Grandma", birthday: "1950-10-26" }, { name: "grandma", birthday: "10-26" }, { name: "Sam", birthDate: "2018-12-01" }],
    }, { tripsOn: false, now: NOW });
    expect(items.map(i => i.label)).toEqual(["Field trip form", "Grandma's birthday is in 5 days"]);
    expect(items[0].detail).toBe("Ava · needed in 2 days");
  });

  it("shows trip prep only when Trips is switched on", () => {
    const trips = [{ destination: "Orlando", departureDate: "2026-10-30", packingList: [{ done: true }, { done: false }, { done: false }] }];
    expect(buildNeedsYou({ trips }, { tripsOn: false, now: NOW })).toEqual([]);
    const items = buildNeedsYou({ trips }, { tripsOn: true, now: NOW });
    expect(items[0].label).toBe("Pack for Orlando");
    expect(items[0].detail).toBe("Leaves in 9 days · packing 33% done");
  });

  it("never shows more than 5, urgent first", () => {
    const bills = ["A", "B", "C", "D", "E", "F"].map(n => bill(n, "2026-10-21"));
    const items = buildNeedsYou({ bills, people: [{ name: "Kim", birthday: "10-24" }] }, { tripsOn: false, now: NOW });
    expect(items).toHaveLength(NEEDS_MAX);
    expect(items.every(i => i.kind === "bill")).toBe(true);
  });
});

describe("billsThisWeek", () => {
  it("counts unpaid bills due today through 6 days out, with their total", () => {
    const r = billsThisWeek([
      bill("Rent", "2026-10-21", { amount: 1200 }),
      bill("Phone", "2026-10-27", { amount: 80 }),
      bill("Gym", "2026-10-28", { amount: 30 }),
      bill("Water", "2026-10-18"),
      bill("Gift", "2026-10-22", { amount: undefined }),
    ], NOW);
    expect(r).toEqual({ count: 3, total: 1280 });
  });
});

describe("eventsTodayTomorrow", () => {
  it("splits and sorts by time, untimed last", () => {
    const r = eventsTodayTomorrow([
      { title: "Soccer", date: "2026-10-21", time: "16:00" },
      { title: "School run", date: "2026-10-21", time: "07:50" },
      { title: "Bake sale", date: "2026-10-21" },
      { title: "Dentist", date: "2026-10-22", time: "10:00" },
      { title: "Next week", date: "2026-10-28" },
    ], NOW);
    expect(r.today.map(e => e.title)).toEqual(["School run", "Soccer", "Bake sale"]);
    expect(r.tomorrow.map(e => e.title)).toEqual(["Dentist"]);
  });

  it("a repeating HerNest event shows on each day it falls on, and not on days it doesn't", () => {
    const run = { id: "run", title: "School run", date: "2026-10-01", time: "07:50", repeat: { days: [1, 2, 3, 4, 5] } };
    const swim = { id: "swim", title: "Swimming", date: "2026-10-01", time: "16:00", repeat: { days: [4] } };       // Thursdays
    const r = eventsTodayTomorrow([run, swim, { title: "Soccer", date: "2026-10-21", time: "16:00" }], NOW);         // Wed
    expect(r.today).toEqual([{ title: "School run", time: "07:50", date: "2026-10-21", repeats: true }, { title: "Soccer", time: "16:00", date: "2026-10-21" }]);
    expect(r.tomorrow.map(e => e.title)).toEqual(["School run", "Swimming"]);
    // Friday: tomorrow is Saturday, so no school run.
    expect(eventsTodayTomorrow([run], new Date(2026, 9, 23, 8)).tomorrow).toEqual([]);
    // A day she skipped, and a day she moved to tomorrow.
    const changed = { ...run, repeat: { days: [1, 2, 3, 4, 5], exceptions: ["2026-10-21"], overrides: { "2026-10-23": { date: "2026-10-22", time: "09:00" } } } };
    const c = eventsTodayTomorrow([changed], NOW);
    expect(c.today).toEqual([]);
    expect(c.tomorrow.map(e => e.time)).toEqual(["07:50", "09:00"]);
  });
});

describe("nextTrip", () => {
  it("picks the soonest trip that hasn't started", () => {
    const r = nextTrip([
      { destination: "Past", departureDate: "2026-10-01" },
      { destination: "Later", departureDate: "2026-12-20" },
      { destination: "Soon", departureDate: "2026-11-02" },
    ], NOW);
    expect(r?.trip.destination).toBe("Soon");
    expect(r?.days).toBe(12);
  });
});

describe("buildNeedsYou with task ownership", () => {
  const ago = (days: number) => NOW.getTime() - days * 86400000;
  const ask = { id: "t1", title: "Pick up dry cleaning", status: "pending", createdBy: "alex", createdByName: "Alex", assigneeUid: "sam", assigneeName: "Sam", state: "proposed" as const, proposedAt: ago(0.1) };

  it("asks the assignee to accept or decline", () => {
    const items = buildNeedsYou({ tasks: [ask] }, { tripsOn: false, now: NOW, viewerUid: "sam" });
    expect(items).toEqual([expect.objectContaining({ taskId: "t1", label: "Alex asked you: Pick up dry cleaning" })]);
  });

  it("shows the asker nothing while it's fresh, then No answer yet after 2 days", () => {
    expect(buildNeedsYou({ tasks: [ask] }, { tripsOn: false, now: NOW, viewerUid: "alex" })).toEqual([]);
    const late = buildNeedsYou({ tasks: [{ ...ask, proposedAt: ago(3) }] }, { tripsOn: false, now: NOW, viewerUid: "alex" });
    expect(late[0]).toMatchObject({ label: "No answer yet: Pick up dry cleaning" });
    expect(late[0].taskId).toBeUndefined();
  });

  it("tells the asker when it was declined", () => {
    const items = buildNeedsYou({ tasks: [{ ...ask, state: "declined" as const }] }, { tripsOn: false, now: NOW, viewerUid: "alex" });
    expect(items[0].label).toBe("Sam can't do it: Pick up dry cleaning");
  });

  it("an overdue task Sam accepted is Sam's, not Alex's", () => {
    const t = { ...ask, state: "accepted" as const, dueDate: "2026-10-19" };
    expect(buildNeedsYou({ tasks: [t] }, { tripsOn: false, now: NOW, viewerUid: "alex" })).toEqual([]);
    // Sam sees it as Alex's ask (with Done right there), marked overdue, once.
    const sams = buildNeedsYou({ tasks: [t] }, { tripsOn: false, now: NOW, viewerUid: "sam" });
    expect(sams).toHaveLength(1);
    expect(sams[0]).toMatchObject({ label: "Alex asked you: Pick up dry cleaning", askState: "onIt", taskId: "t1", urgent: true });
    expect(sams[0].detail).toMatch(/^Overdue/);
  });

  it("an ask Sam said yes to stays on Sam's Today until it's done", () => {
    const t = { ...ask, state: "accepted" as const, acceptedAt: ago(0.05) };
    expect(buildNeedsYou({ tasks: [t] }, { tripsOn: false, now: NOW, viewerUid: "sam" })[0]).toMatchObject({ askState: "onIt", urgent: false });
    expect(buildNeedsYou({ tasks: [{ ...t, state: "done" as const, status: "completed" }] }, { tripsOn: false, now: NOW, viewerUid: "sam" })).toEqual([]);
  });

  it("a hand-off is one line for the partner, however many tasks are in it", () => {
    const h = { ...ask, handoffId: "h1", handoffTitle: "Leo's dentist" };
    const tasks = [
      { ...h, id: "a", title: "Leo's dentist", handoffLead: true, handoffEvent: { title: "Leo's dentist", date: "2026-10-22", time: "15:00" } },
      { ...h, id: "b", title: "Bring the forms" },
      { ...h, id: "c", title: "Pick Leo up at 2" },
    ];
    const sams = buildNeedsYou({ tasks }, { tripsOn: false, now: NOW, viewerUid: "sam" });
    expect(sams).toHaveLength(1);
    expect(sams[0]).toMatchObject({ label: "Alex handed you: Leo's dentist", askState: "waiting", urgent: true });
    expect(sams[0].handoffKey).toBeTruthy();
    expect(sams[0].taskId).toBeUndefined();
    expect(sams[0].detail).toContain("3 things");
    expect(buildNeedsYou({ tasks }, { tripsOn: false, now: NOW, viewerUid: "alex" })).toEqual([]);
    // Sam passed: Alex gets one follow-up line with Sam's note.
    const back = tasks.map((t, i) => ({ ...t, state: "declined" as const, declinedAt: ago(0.01), ...(i === 0 ? { declineNote: "Away Thursday" } : {}) }));
    expect(buildNeedsYou({ tasks: back }, { tripsOn: false, now: NOW, viewerUid: "alex" })).toEqual([
      expect.objectContaining({ label: "Sam can't take: Leo's dentist", detail: '"Away Thursday"' }),
    ]);
  });

  it("a bill set to the other person stays off your Today", () => {
    const bills = [bill("Rent", "2026-10-21", { payer: "sam" })];
    expect(buildNeedsYou({ bills }, { tripsOn: false, now: NOW, viewerUid: "alex" })).toEqual([]);
    expect(buildNeedsYou({ bills }, { tripsOn: false, now: NOW, viewerUid: "sam" })).toHaveLength(1);
  });
});

describe("youAsked", () => {
  const ago = (h: number) => NOW.getTime() - h * 3600000;
  const base = { status: "pending", createdBy: "alex", createdByName: "Alex", assigneeUid: "sam", assigneeName: "Sam Lee" };
  it("shows what the viewer asked with its status: done first, then on it, then waiting", () => {
    const out = youAsked([
      { id: "w", title: "Book the plumber", state: "proposed", proposedAt: ago(1), ...base },
      { id: "o", title: "School pickup", state: "accepted", acceptedAt: ago(2), ...base },
      { id: "d", title: "Pick up the kids", state: "done", ...base, status: "completed", completedAt: ago(3), completedBy: "sam", completedByName: "Sam" },
    ], "alex", NOW);
    expect(out.map(x => x.id)).toEqual(["d", "o", "w"]);
    expect(out[0]).toMatchObject({ label: "Asked Sam: Pick up the kids", done: true });
    expect(out[0].status.label).toMatch(/^Done today at /);
    expect(out[1].status.label).toBe("Sam is on it");
    expect(out[2].status.label).toBe("Waiting for Sam");
  });
  it("drops a finished ask after two days, and leaves declined or stale ones to Needs you", () => {
    expect(youAsked([
      { id: "old", title: "x", state: "done", ...base, status: "completed", completedAt: ago(49) },
      { id: "no", title: "x", state: "declined", declinedAt: ago(1), ...base },
      { id: "stale", title: "x", state: "proposed", proposedAt: ago(72), ...base },
    ], "alex", NOW)).toEqual([]);
  });
  it("shows nothing to the person who was asked, or without a viewer", () => {
    const t = [{ id: "o", title: "x", state: "accepted" as const, ...base }];
    expect(youAsked(t, "sam", NOW)).toEqual([]);
    expect(youAsked(t)).toEqual([]);
  });
});

describe("alreadyHandled", () => {
  const me = "u-me";
  const base = { createdBy: me, assigneeUid: "u-dan", assigneeName: "Daniel Lee", status: "pending" };
  it("shows tasks the viewer handed off that were accepted, first name only, max two", () => {
    const out = alreadyHandled([
      { id: "a", title: "School pickup", state: "accepted", dueDate: "2026-10-21", ...base },
      { id: "b", title: "Call plumber", state: "accepted", dueDate: "2026-10-23", ...base },
      { id: "c", title: "Book dentist", state: "accepted", dueDate: "2026-10-22", ...base },
    ], me);
    expect(out.map(x => x.id)).toEqual(["a", "c"]);
    expect(out[0].who).toBe("Daniel");
  });
  it("leaves out proposed, declined, done, and tasks someone else asked for", () => {
    expect(alreadyHandled([
      { id: "p", title: "x", state: "proposed", ...base },
      { id: "d", title: "x", state: "declined", ...base },
      { id: "f", title: "x", state: "done", ...base, status: "completed" },
      { id: "o", title: "x", state: "accepted", ...base, createdBy: "u-dan", assigneeUid: me },
    ], me)).toEqual([]);
  });
  it("is empty without a viewer", () => {
    expect(alreadyHandled([{ id: "a", title: "x", state: "accepted", ...base }])).toEqual([]);
  });
});

describe("buildNeedsYou and autopay", () => {
  const car = (extra: Partial<Bill> = {}): Bill => ({ id: "car", name: "Car", cadence: "monthly", dueDay: 15, autopay: true, amount: 300, addedOn: "2026-10-01", ...extra });
  it("asks to check an autopay whose date passed, instead of calling it paid or overdue", () => {
    const items = buildNeedsYou({ bills: [car()] }, { tripsOn: false, now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ label: "Check Car autopay", tab: "budget", urgent: false });
    expect(items[0].billId).toBeUndefined();
  });
  it("lists a failed autopay as an overdue bill with Mark paid", () => {
    const items = buildNeedsYou({ bills: [car({ autopayFailed: "2026-10-15" })] }, { tripsOn: false, now: NOW });
    expect(items[0]).toMatchObject({ label: "Car is overdue", billId: "car", urgent: true });
  });
  it("leaves out an autopay that hasn't come due yet", () => {
    expect(buildNeedsYou({ bills: [car({ dueDay: 25 })] }, { tripsOn: false, now: NOW })).toEqual([]);
  });
});

describe("dayHeadline", () => {
  const at = (h: number, m = 0) => { const d = new Date(2026, 9, 21, h, m); return d; };
  const ev = (title: string, time?: string) => ({ title, time, date: "2026-10-21" });
  it("names the next event with a 12-hour time", () => {
    expect(dayHeadline([ev("Drop-off", "08:00"), ev("Soccer", "16:30")], 0, at(9))).toBe("Next up: Soccer at 4:30 PM.");
    expect(dayHeadline([ev("Drop-off", "08:00")], 0, at(7))).toBe("Next up: Drop-off at 8 AM.");
  });
  it("says when the calendar is done, and what still needs you", () => {
    expect(dayHeadline([ev("Drop-off", "08:00")], 2, at(20))).toBe("The calendar is done for today. 2 things need you.");
    expect(dayHeadline([ev("Drop-off", "08:00")], 0, at(20))).toBe("The calendar is done for today.");
  });
  it("handles all-day events and empty days without inventing anything", () => {
    expect(dayHeadline([ev("Picture day")], 0, at(9))).toBe("One thing on the calendar today.");
    expect(dayHeadline([], 1, at(9))).toBe("Nothing on the calendar. 1 thing needs you.");
    expect(dayHeadline([], 0, at(9))).toBe("A clear day. Nothing on the calendar.");
  });
});
