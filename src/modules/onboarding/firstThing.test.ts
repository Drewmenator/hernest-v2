// The first thing Cleo does at the end of setup: which offers she makes,
// what gets written, and that she only promises what is true.
import { describe, it, expect, vi } from "vitest";

vi.mock("../../shared/utils/money", () => ({ formatMoney: (n: number) => `$${Math.round(n).toLocaleString("en-US")}` }));

import {
  pickFirstThings, parseTime, sayTime, nextWeekday, buildSchoolRun, buildBill, buildTomorrowTask,
  schoolRunReceipt, billReceipt, taskReceipt, tomorrowLines, tomorrowOf, findSameBill, billAlreadyThere,
} from "./firstThing";
import { expandEvents, weekdayOf } from "../../core/repeat";

const kinds = (f: Parameters<typeof pickFirstThings>[0]) => pickFirstThings(f).map(o => o.kind);
const FRI = new Date(2026, 11, 4, 10, 0); // Friday 4 Dec 2026
const EM_DASH = /—/;

describe("pickFirstThings", () => {
  it("offers the school run first to a parent, then tomorrow, then a bill", () => {
    expect(kinds({ kids: [{ name: "Emma", age: 8 }] })).toEqual(["school_run", "tomorrow", "bill"]);
  });

  it("never offers the school run without kids", () => {
    expect(kinds({ kids: [] })).toEqual(["tomorrow", "bill"]);
    expect(kinds({})).toEqual(["tomorrow", "bill"]);
  });

  it("offers the school run when a kid's age is unknown (no guessing)", () => {
    expect(kinds({ kids: [{ name: "Maya" }] })[0]).toBe("school_run");
  });

  it("skips the school run when every kid is known to be too young or grown", () => {
    expect(kinds({ kids: [{ name: "Leo", age: 1 }] })).toEqual(["tomorrow", "bill"]);
    expect(kinds({ kids: [{ name: "Sam", age: 22 }] })).toEqual(["tomorrow", "bill"]);
    expect(kinds({ kids: [{ name: "Leo", age: 1 }, { name: "Emma", age: 6 }] })).toContain("school_run");
  });

  it("reads a birthday before a typed age", () => {
    const baby = `${new Date().getFullYear() - 1}-01-01`;
    expect(kinds({ kids: [{ name: "Leo", age: 9, birthDate: baby }] })).not.toContain("school_run");
  });

  it("puts what is weighing on her first", () => {
    expect(kinds({ kids: [{ name: "Emma", age: 8 }], challenge: "Money. The bills never stop" })[0]).toBe("bill");
    expect(kinds({ kids: [{ name: "Emma", age: 8 }], challenge: "I forget everything" })[0]).toBe("tomorrow");
    expect(kinds({ kids: [], challenge: "paying rent" })).toEqual(["bill", "tomorrow"]);
    expect(kinds({ kids: [{ name: "Emma", age: 8 }], challenge: "school mornings are chaos" })[0]).toBe("school_run");
  });

  it("a worry about school doesn't bring back an offer that doesn't fit", () => {
    expect(kinds({ kids: [], challenge: "going back to school myself" })).toEqual(["tomorrow", "bill"]);
  });

  it("offline, only offers what is safe to save without a fresh read", () => {
    expect(kinds({ kids: [{ name: "Emma", age: 8 }], online: false })).toEqual(["tomorrow", "bill"]);
  });

  it("always offers two or three, each with plain wording and no em dash", () => {
    for (const f of [{}, { kids: [{ name: "A" }] }, { kids: [{ name: "A" }], challenge: "money" }]) {
      const o = pickFirstThings(f);
      expect(o.length).toBeGreaterThanOrEqual(2);
      expect(o.length).toBeLessThanOrEqual(3);
      expect(new Set(o.map(x => x.kind)).size).toBe(o.length);
      for (const x of o) expect(x.label + x.sub).not.toMatch(EM_DASH);
    }
  });
});

describe("times and days", () => {
  it("reads the ways people type a time", () => {
    expect(parseTime("8:15")).toBe("08:15");
    expect(parseTime("08:15")).toBe("08:15");
    expect(parseTime("8.15am")).toBe("08:15");
    expect(parseTime("815")).toBe("08:15");
    expect(parseTime("3 pm")).toBe("15:00");
    expect(parseTime("12am")).toBe("00:00");
    expect(parseTime("25:00")).toBeNull();
    expect(parseTime("soon")).toBeNull();
    expect(parseTime("")).toBeNull();
  });

  it("says a time the way the app does", () => {
    expect(sayTime("08:15")).toBe("8:15am");
    expect(sayTime("15:00")).toBe("3:00pm");
    expect(sayTime("00:05")).toBe("12:05am");
  });

  it("the school run starts on the next weekday after today", () => {
    expect(nextWeekday(FRI)).toBe("2026-12-07");                          // Monday, not Saturday
    expect(nextWeekday(new Date(2026, 11, 7, 7, 0))).toBe("2026-12-08");  // Monday morning: tomorrow
    expect(nextWeekday(new Date(2026, 11, 31, 23, 0))).toBe("2027-01-01");
  });

  it("tomorrow crosses a month end", () => {
    expect(tomorrowOf(new Date(2026, 11, 31, 23, 0))).toBe("2027-01-01");
  });
});

describe("what gets written", () => {
  it("school run: ONE event that repeats every weekday with no end, stamped with when it was made", () => {
    const ev = buildSchoolRun("08:15", [{ name: "Emma" }], FRI);
    expect(Array.isArray(ev)).toBe(false);
    expect(ev).toMatchObject({ title: "School run", date: "2026-12-07", time: "08:15", source: "manual", allDay: false, child: "Emma", createdBy: "cleo", createdAt: FRI.getTime() });
    expect(ev.repeat).toEqual({ days: [1, 2, 3, 4, 5], skipSchoolHolidays: true });
    expect(ev.repeat).not.toHaveProperty("until");
    expect(ev).not.toHaveProperty("seriesId");
    // On the calendar it lands on weekdays only, well past the old four weeks.
    const days = expandEvents([ev], "2026-12-05", "2027-03-31").map(e => e.date);
    expect(days[0]).toBe("2026-12-07");
    expect(days).toContain("2027-03-31");
    for (const d of days) expect([0, 6]).not.toContain(weekdayOf(d));
  });

  it("school run: no child named when there is more than one", () => {
    expect(buildSchoolRun("08:15", [{ name: "Emma" }, { name: "Jake" }], FRI)).not.toHaveProperty("child");
  });

  it("bill: monthly, with the amount only when she gave one", () => {
    expect(buildBill({ name: " Rent ", amount: 1200, dueDay: 1 }, FRI)).toMatchObject({ name: "Rent", amount: 1200, cadence: "monthly", dueDay: 1, addedOn: "2026-12-04", source: "manual" });
    expect(buildBill({ name: "Electric", dueDay: 15 }, FRI)).not.toHaveProperty("amount");
    expect(buildBill({ name: "Electric", amount: 0, dueDay: 40 }, FRI)).toMatchObject({ dueDay: 31 });
    expect(buildBill({ name: "Electric", amount: 0, dueDay: 40 }, FRI)).not.toHaveProperty("amount");
  });

  it("task: due tomorrow, with a reminder time only when the phone can alert", () => {
    const on = buildTomorrowTask(" Sign the slip ", "u1", true, FRI);
    expect(on).toMatchObject({ title: "Sign the slip", dueDate: "2026-12-05", remindAt: "2026-12-05T08:00", status: "pending", userConfirmed: true, createdBy: "u1" });
    expect(buildTomorrowTask("Sign the slip", "u1", false, FRI)).not.toHaveProperty("remindAt");
  });
});

describe("what Cleo says afterwards", () => {
  it("school run: says every weekday (no four-week limit), points at the school calendar, never promises a reminder", () => {
    const r = schoolRunReceipt(buildSchoolRun("08:15", [], FRI));
    expect(r.say).toBe("Done. School run at 8:15am, every weekday, starting Mon, Dec 7. You'll find it in Plan, on your calendar. Add the school calendar in Plan, under School, and I'll skip the days there's no school.");
    expect(r.detail).toBe("Every weekday at 8:15am · from Mon, Dec 7");
    expect(r.say).not.toMatch(/four weeks|remind/i);
  });

  it("bill: promises a reminder only when alerts are on", () => {
    const bill = buildBill({ name: "Rent", amount: 1200, dueDay: 1 }, FRI);
    const on = billReceipt(bill, true, true, FRI);
    expect(on.say).toBe("Done. Rent, $1,200, due on the 1st of each month. The next one is Fri, Jan 1. I'll remind you when it's coming up.");
    expect(on.title).toBe("Rent · $1,200");
    const off = billReceipt(bill, false, true, FRI);
    expect(off.say).not.toMatch(/remind/i);
    expect(off.say).toMatch(/It's in Bills now/);
  });

  it("bill: the same name in any capitals or spacing counts as already there", () => {
    const bills = [buildBill({ name: "Con Ed", dueDay: 10 }, FRI), { ...buildBill({ name: "Car insurance", dueDay: 1 }, FRI), cadence: "yearly" as const, dueDay: undefined, dueDate: "2027-03-01" }];
    expect(findSameBill("  CONED ", bills)?.name).toBe("Con Ed");
    expect(findSameBill("con  ed", bills)?.name).toBe("Con Ed");
    expect(findSameBill("Con Edison", bills)).toBeNull();
    expect(findSameBill("   ", bills)).toBeNull();
    expect(findSameBill("Rent", undefined)).toBeNull();
    expect(billAlreadyThere(bills[0], FRI)).toBe("Con Ed is already in Bills, due on the 10th of each month, so I haven't added it a second time. Want to open Bills and take a look?");
    expect(billAlreadyThere(bills[1], FRI)).toBe("Car insurance is already in Bills, next due Mon, Mar 1, so I haven't added it a second time. Want to open Bills and take a look?");
    expect(billAlreadyThere({ id: "x", name: "Gym", cadence: "monthly", dueUnknown: true }, FRI)).toBe("Gym is already in Bills, so I haven't added it a second time. Want to open Bills and take a look?");
  });

  it("bill: no amount, no invented amount", () => {
    const r = billReceipt(buildBill({ name: "Electric", dueDay: 22 }, FRI), false, true, FRI);
    expect(r.title).toBe("Electric");
    expect(r.say).toMatch(/^Done\. Electric, due on the 22nd of each month\./);
    expect(r.say).not.toMatch(/\$/);
  });

  it("task: promises a reminder only when one was set", () => {
    expect(taskReceipt(buildTomorrowTask("Sign the slip", "u1", true, FRI), true).say).toMatch(/I'll remind you at 8:00am\./);
    const off = taskReceipt(buildTomorrowTask("Sign the slip", "u1", false, FRI), false);
    expect(off.say).not.toMatch(/remind/i);
    expect(off.detail).toBe("Tomorrow, Sat, Dec 5");
  });

  it("says so when the save is still waiting for a connection", () => {
    const r = taskReceipt(buildTomorrowTask("Sign the slip", "u1", false, FRI), false, false);
    expect(r.say).toMatch(/You're offline right now/);
  });

  it("never uses an em dash", () => {
    const bill = buildBill({ name: "Rent", amount: 1200, dueDay: 1 }, FRI);
    const all = [schoolRunReceipt(buildSchoolRun("08:15", [], FRI), false), billReceipt(bill, true, false, FRI), taskReceipt(buildTomorrowTask("x", "u", true, FRI), true, false)];
    for (const r of all) expect(r.title + r.detail + r.say).not.toMatch(EM_DASH);
  });

  it("lists tomorrow's events for the chat", () => {
    expect(tomorrowLines([{ title: "Dentist", time: "09:00" }, { title: "Sports day" }])).toBe("9:00am  Dentist\nAll day  Sports day");
  });
});
