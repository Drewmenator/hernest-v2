// "Handled": counted only from what is saved. Nothing saved, nothing shown.
import { describe, it, expect } from "vitest";
import { handledToday, handledThisWeek, handledLine, recapSentence, type HandledDocs } from "./handled";
import type { Bill } from "../../core/bills";

// Wednesday 21 Oct 2026, 6pm local.
const NOW = new Date(2026, 9, 21, 18, 0, 0);
const at = (daysAgo: number, hour = 10) => new Date(2026, 9, 21 - daysAgo, hour, 0, 0).getTime();
const day = (offset: number) => {
  const d = new Date(2026, 9, 21 + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const OPTS = { viewerUid: "jess", names: { jess: "Jess Rivera", sam: "Sam Rivera" }, currency: "USD", now: NOW };
const bill = (b: Partial<Bill>) => ({ cadence: "monthly", ...b }) as Bill;

describe("handledToday", () => {
  it("is empty when nothing was handled (no made-up numbers)", () => {
    expect(handledToday({}, OPTS)).toEqual([]);
    expect(handledToday({
      tasks: [{ id: "a", title: "Open", status: "pending" }, { id: "b", title: "Done, no time saved", status: "completed" }],
      bills: [bill({ id: "b1", name: "Rent", amount: 900 })],
      events: [{ id: "e1", title: "Old event, no stamp", date: day(0) }],
    }, OPTS)).toEqual([]);
  });

  it("lists bills paid today with the amount and who paid", () => {
    const rows = handledToday({ bills: [
      bill({ id: "b1", name: "Rent", amount: 900, payments: [{ due: day(0), paidOn: day(0), amount: 900, by: "jess" }, { due: day(-30), paidOn: day(-30), amount: 900 }] }),
      bill({ id: "b2", name: "Water", amount: 48, payments: [{ due: day(0), paidOn: day(0), by: "sam" }] }),
      bill({ id: "b3", name: "Streaming", amount: 16, payments: [{ due: day(0), paidOn: day(0), amount: 16, auto: true, confirmedBy: "jess" }] }),
      bill({ id: "b4", name: "Yesterday's", amount: 5, payments: [{ due: day(-1), paidOn: day(-1) }] }),
    ] }, OPTS);
    expect(rows.map(r => [r.kind, r.label, r.detail])).toEqual([
      ["bill", "Rent paid", "$900"],
      ["bill", "Water paid", "$48 · Paid by Sam"],
      ["bill", "Streaming paid", "$16 · Autopay went through"],
    ]);
  });

  it("lists tasks finished today, and puts a finished ask first", () => {
    const rows = handledToday({ tasks: [
      { id: "t1", title: "Sign the form", status: "completed", completedAt: at(0, 9), completedBy: "jess" },
      { id: "t2", title: "Take out the bins", status: "completed", completedAt: at(0, 12), completedBy: "sam", completedByName: "Sam" },
      { id: "t3", title: "Call the plumber", status: "completed", state: "done", createdBy: "jess", assigneeUid: "sam", assigneeName: "Sam", completedAt: at(0, 15), completedBy: "sam", completedByName: "Sam" },
      { id: "t4", title: "Yesterday", status: "completed", completedAt: at(1) },
      { id: "t5", title: "Still open", status: "pending" },
    ] }, OPTS);
    expect(rows.map(r => [r.kind, r.label, r.detail])).toEqual([
      ["ask", "Call the plumber", "Sam finished what you asked"],
      ["task", "Sign the form", "Done"],
      ["task", "Take out the bins", "Done by Sam"],
    ]);
  });

  it("an ask you finished for someone else is a plain done task for you", () => {
    const rows = handledToday({ tasks: [
      { id: "t1", title: "Return the books", status: "completed", state: "done", createdBy: "sam", assigneeUid: "jess", completedAt: at(0), completedBy: "jess" },
    ] }, OPTS);
    expect(rows).toEqual([{ id: "task_t1", kind: "task", label: "Return the books", detail: "Done" }]);
  });

  it("lists events added today (by Cleo, by hand, by the other adult), not ones that merely happen today", () => {
    const rows = handledToday({ events: [
      { id: "e1", title: "Class trip to the zoo", date: day(3), createdAt: at(0, 8), createdBy: "cleo", captureId: "cap1" },
      { id: "e2", title: "Dentist", date: day(9), createdAt: at(0, 9), createdBy: "cleo" },
      { id: "e3", title: "Haircut", date: day(2), createdAt: at(0, 11), createdBy: "jess" },
      { id: "e4", title: "Swim gala", date: day(5), createdAt: at(0, 13), createdBy: "sam" },
      { id: "e5", title: "On today, added last week", date: day(0), createdAt: at(6) },
      { id: "e6", title: "No stamp", date: day(0) },
    ] }, OPTS);
    expect(rows.map(r => [r.label, r.detail])).toEqual([
      ["Class trip to the zoo", "Cleo added it to the calendar from a photo"],
      ["Dentist", "Cleo added it to the calendar"],
      ["Haircut", "Added to the calendar"],
      ["Swim gala", "Sam added it to the calendar"],
    ]);
  });

  it("lists tasks and bills filed today from a Fridge Door photo", () => {
    const docs: HandledDocs = {
      tasks: [
        { id: "t1", title: "Return the permission slip", status: "pending", captureId: "cap1", createdAt: at(0) },
        { id: "t2", title: "Filed last week", status: "pending", captureId: "cap0", createdAt: at(5) },
        { id: "t3", title: "Typed by hand today", status: "pending", createdAt: at(0) },
      ],
      bills: [
        bill({ id: "b1", name: "Piano lessons", captureId: "cap2", addedOn: day(0) }),
        bill({ id: "b2", name: "Added by hand", addedOn: day(0) }),
      ],
    };
    expect(handledToday(docs, OPTS).map(r => [r.kind, r.label, r.detail])).toEqual([
      ["filed", "Piano lessons", "Filed in Bills from a photo"],
      ["filed", "Return the permission slip", "Filed in Plan from a photo"],
    ]);
  });

  it("a filed task that is also finished today counts once", () => {
    const rows = handledToday({ tasks: [{ id: "t1", title: "Slip", status: "completed", captureId: "c", createdAt: at(0, 8), completedAt: at(0, 9) }] }, OPTS);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("task");
  });

  it("uses no long dashes", () => {
    const rows = handledToday({
      tasks: [{ id: "t3", title: "x", status: "completed", state: "done", createdBy: "jess", assigneeUid: "sam", completedAt: at(0), completedBy: "sam" }],
      bills: [bill({ id: "b", name: "y", amount: 1, captureId: "c", addedOn: day(0), payments: [{ due: day(0), paidOn: day(0), auto: true }] })],
      events: [{ id: "e", title: "z", createdAt: at(0), createdBy: "cleo", captureId: "c" }],
    }, OPTS);
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect(`${r.label} ${r.detail}`).not.toMatch(/[—–]/);
  });
});

describe("handledLine", () => {
  it("counts in plain words", () => {
    expect(handledLine(1)).toBe("1 thing handled");
    expect(handledLine(3)).toBe("3 things handled");
  });
});

describe("handledThisWeek", () => {
  const docs: HandledDocs = {
    tasks: [
      { id: "a", title: "A", status: "completed", completedAt: at(2), completedBy: "sam" },
      { id: "b", title: "B", status: "completed", completedAt: at(6), completedBy: "jess" },
      { id: "old", title: "Old", status: "completed", completedAt: at(9) },
      { id: "nostamp", title: "No stamp", status: "completed" },
      { id: "open", title: "Open", status: "pending" },
    ],
    bills: [
      bill({ id: "rent", name: "Rent", amount: 1200, payments: [{ due: day(-1), paidOn: day(-1), amount: 1200 }, { due: day(-31), paidOn: day(-31), amount: 1200 }] }),
      bill({ id: "water", name: "Water", amount: 50, payments: [{ due: day(-6), paidOn: day(-6) }] }),
      bill({ id: "gym", name: "Gym", payments: [{ due: day(-7), paidOn: day(-7), amount: 30 }] }),
    ],
    events: [
      { id: "e1", title: "Added by hand, next month", date: day(30), createdAt: at(1), createdBy: "jess" },
      { id: "e2", title: "Added by Cleo", date: day(2), createdAt: at(5), createdBy: "cleo" },
      { id: "e3", title: "Added long ago, happened this week", date: day(-3), createdAt: at(20) },
      { id: "e4", title: "No stamp", date: day(0) },
    ],
  };

  it("counts the last seven days only, like the Sunday push", () => {
    const w = handledThisWeek(docs, OPTS);
    expect({ billsPaid: w.billsPaid, paidTotal: w.paidTotal, tasksDone: w.tasksDone, eventsAdded: w.eventsAdded, total: w.total })
      .toEqual({ billsPaid: 2, paidTotal: 1250, tasksDone: 2, eventsAdded: 2, total: 6 });
  });

  it("lists each one, newest first, with who did it", () => {
    const w = handledThisWeek(docs, OPTS);
    expect(w.bills.map(b => [b.name, b.amount, b.paidOn])).toEqual([["Rent", 1200, day(-1)], ["Water", 50, day(-6)]]);
    expect(w.tasks.map(t => [t.title, t.by])).toEqual([["A", "Sam"], ["B", "you"]]);
    expect(w.events.map(e => [e.title, e.by])).toEqual([["Added by hand, next month", "you"], ["Added by Cleo", "Cleo"]]);
  });

  it("is all zeros when nothing was handled, and events without a stamp are never counted", () => {
    const w = handledThisWeek({ events: [{ id: "e", title: "E", date: day(-1) }], tasks: [{ id: "t", title: "T", status: "pending" }] }, OPTS);
    expect(w).toMatchObject({ billsPaid: 0, paidTotal: 0, tasksDone: 0, eventsAdded: 0, total: 0, bills: [], tasks: [], events: [] });
  });
});

describe("recapSentence", () => {
  it("says what the counts say, and nothing when there is nothing", () => {
    expect(recapSentence({ billsPaid: 2, tasksDone: 5, eventsAdded: 1 })).toBe("2 bills paid, 5 tasks done and 1 event added. Nicely handled.");
    expect(recapSentence({ billsPaid: 0, tasksDone: 1, eventsAdded: 0 })).toBe("1 task done. Nicely handled.");
    expect(recapSentence({ billsPaid: 0, tasksDone: 0, eventsAdded: 3 })).toBe("3 events added. Nicely handled.");
    expect(recapSentence({ billsPaid: 0, tasksDone: 0, eventsAdded: 0 })).toBe("");
  });
});
