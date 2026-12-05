import { describe, it, expect } from "vitest";
import { fmtTime, tidy, billSentence, morningLine, eveningLine, weeklyLine } from "./pushMessages.js";

const LONG_DASH = /[–—]/;

describe("fmtTime / tidy", () => {
  it("reads like a person says it", () => {
    expect(fmtTime("15:00")).toBe("3pm");
    expect(fmtTime("09:30")).toBe("9:30am");
    expect(fmtTime("00:15")).toBe("12:15am");
    expect(fmtTime("12:00")).toBe("12pm");
    expect(fmtTime(undefined)).toBe("");
    expect(fmtTime("soon")).toBe("");
  });
  it("makes a title fit inside a sentence", () => {
    expect(tidy("  Call the plumber.  ")).toBe("Call the plumber");
    expect(tidy("", "a task")).toBe("a task");
    expect(tidy("x".repeat(200)).length).toBeLessThanOrEqual(60);
  });
});

describe("billSentence", () => {
  it("uses the household's currency, not a fixed dollar sign", () => {
    expect(billSentence({ name: "Rent", amount: 120000, days: 0 }, "NGN")).toBe("Rent (₦120,000) is due today.");
    expect(billSentence({ name: "Rent", amount: 950, days: 1 }, "GBP")).toBe("Rent (£950) is due tomorrow.");
    expect(billSentence({ name: "Rent", amount: 950, days: 0 }, "NGN")).not.toContain("$");
  });
  it("covers overdue, later, no amount and autopay", () => {
    expect(billSentence({ name: "Water", amount: 40, days: -2 }, "USD")).toBe("Water ($40) is overdue.");
    expect(billSentence({ name: "Water", days: 3 }, "USD")).toBe("Water is due in 3 days.");
    expect(billSentence({ name: "Netflix", amount: 15, days: 0, autopay: true }, "USD")).toBe("Netflix ($15) goes out today on autopay.");
    expect(billSentence({ name: "Netflix", amount: 15, days: -1, autopay: true, check: true }, "USD")).toBe("Netflix ($15): check the autopay went through.");
  });
});

describe("morningLine", () => {
  it("leads with the first timed event, then counts the rest", () => {
    const line = morningLine({
      events: [{ title: "School photo day" }, { title: "Sam's dentist", time: "15:00" }, { title: "Swim class", time: "17:30" }],
      tasksDue: [{ title: "Sign the form" }],
    });
    expect(line).toBe("Sam's dentist at 3pm. Plus 3 more things today.");
  });
  it("says 'thing' for one more", () => {
    expect(morningLine({ events: [{ title: "Sam's dentist", time: "15:00" }], tasksDue: [{ title: "Sign the form" }] }))
      .toBe("Sam's dentist at 3pm. Plus 1 more thing today.");
  });
  it("leads with a bill due today when nothing is timed", () => {
    const line = morningLine({ bills: [{ name: "Rent", amount: 120000, days: 0 }], tasksDue: [{ title: "Sign the form" }], currency: "NGN" });
    expect(line).toBe("Rent (₦120,000) is due today. Plus 1 more thing today.");
  });
  it("leads with a birthday when that's the day's news", () => {
    expect(morningLine({ birthdaysToday: [{ name: "June", age: 7 }] })).toBe("June turns 7 today.");
    expect(morningLine({ birthdaysToday: [{ name: "Ada", age: null }] })).toBe("It's Ada's birthday today.");
  });
  it("names a single task or all-day event instead of counting it", () => {
    expect(morningLine({ tasksDue: [{ title: "Call the plumber" }] })).toBe("Due today: Call the plumber.");
    expect(morningLine({ events: [{ title: "School photo day" }] })).toBe("Today: School photo day.");
    expect(morningLine({ asks: [{ title: "Book the car in", from: "Tunde" }] })).toBe("Tunde asked you to: Book the car in.");
  });
  it("adds one look-ahead when there's room", () => {
    const line = morningLine({ events: [{ title: "Sam's dentist", time: "15:00" }], bills: [{ name: "Water", amount: 40, days: 2 }] });
    expect(line).toBe("Sam's dentist at 3pm. Water ($40) is due in 2 days.");
  });
  it("on a clear day says so, with what's coming if anything", () => {
    expect(morningLine({})).toBe("A clear day ahead. Enjoy it.");
    expect(morningLine({ birthdaysSoon: [{ name: "Ada", days: 1 }] })).toBe("A clear day ahead. Ada's birthday is tomorrow.");
    expect(morningLine({ mailWaiting: 2 })).toBe("A clear day ahead. 2 new things from your email to look at.");
  });
  it("is never a bare count and never uses a long dash", () => {
    const busy = {
      events: [{ title: "A", time: "08:00" }, { title: "B", time: "09:00" }, { title: "C" }],
      tasksDue: [{ title: "D" }, { title: "E" }], asks: [{ title: "F", from: "G" }],
      bills: [{ name: "H", amount: 5, days: -1 }, { name: "I", amount: 5, days: 4 }],
      birthdaysToday: [{ name: "J", age: 3 }], birthdaysSoon: [{ name: "K", days: 5 }],
      school: [{ title: "L" }, { title: "M" }], mailWaiting: 3,
    };
    for (const day of [busy, {}, { tasksDue: [{ title: "D" }, { title: "E" }] }, { school: [{}, {}] }, { mailWaiting: 1 }]) {
      const line = morningLine(day);
      expect(line).not.toMatch(/^\d/);
      expect(line).not.toMatch(LONG_DASH);
      expect(line.length).toBeLessThanOrEqual(240);
    }
    expect(morningLine(busy).startsWith("A at 8am.")).toBe(true);
  });
});

describe("eveningLine", () => {
  it("opens with tomorrow's first timed event and what's still open today", () => {
    const line = eveningLine({
      events: [{ title: "Sam's dentist", time: "15:00" }, { title: "School run", time: "08:15" }],
      tasks: [{ title: "Pack swim bag" }],
      openTasks: [{ title: "Call the plumber" }],
    });
    expect(line).toBe("Tomorrow starts with School run at 8:15am. Plus 2 more things. Still open today: Call the plumber.");
  });
  it("shows an unpaid bill in the user's currency", () => {
    expect(eveningLine({ bills: [{ name: "Rent", amount: 120000 }], currency: "NGN" })).toBe("Tomorrow: Rent (₦120,000) is due.");
    expect(eveningLine({ openBills: [{ name: "Water", amount: 40 }], openTasks: [{ title: "A" }, { title: "B" }], currency: "GBP" }))
      .toBe("Still open today: Water (£40) and 2 more. Tomorrow looks clear.");
  });
  it("handles a tomorrow with only a task", () => {
    expect(eveningLine({ tasks: [{ title: "Pack swim bag." }] })).toBe("Tomorrow: Pack swim bag.");
  });
  it("says nothing when there's nothing to say", () => {
    expect(eveningLine({})).toBeNull();
    expect(eveningLine({ events: [], tasks: [], bills: [], openTasks: [], openBills: [] })).toBeNull();
  });
  it("never uses a long dash", () => {
    expect(eveningLine({ events: [{ title: "A", time: "10:00" }], openTasks: [{ title: "B" }] })).not.toMatch(LONG_DASH);
  });
});

describe("weeklyLine", () => {
  it("sums up what got done", () => {
    expect(weeklyLine({ billsPaid: 3, paidTotal: 45000, tasksDone: 5, eventsAdded: 6, currency: "NGN" }))
      .toBe("This week: 3 bills paid (₦45,000), 5 tasks done and 6 events added. Nicely handled.");
    expect(weeklyLine({ tasksDone: 1 })).toBe("This week: 1 task done. Nicely handled.");
    expect(weeklyLine({ billsPaid: 1, eventsAdded: 1 })).toBe("This week: 1 bill paid and 1 event added. Nicely handled.");
    expect(weeklyLine({ billsPaid: 2, tasksDone: 3 })).toBe("This week: 2 bills paid and 3 tasks done. Nicely handled.");
  });
  it("leaves events out when none were added (or none carry a date they were added)", () => {
    expect(weeklyLine({ billsPaid: 1, tasksDone: 2, eventsAdded: 0 })).toBe("This week: 1 bill paid and 2 tasks done. Nicely handled.");
    expect(weeklyLine({ tasksDone: 2 })).not.toMatch(/event/);
  });
  it("skips a week with nothing done, even if events were added", () => {
    expect(weeklyLine({})).toBeNull();
    expect(weeklyLine({ billsPaid: 0, tasksDone: 0, eventsAdded: 9 })).toBeNull();
  });
  it("uses no long dashes", () => {
    expect(weeklyLine({ billsPaid: 3, paidTotal: 45000, tasksDone: 5, eventsAdded: 6 })).not.toMatch(LONG_DASH);
  });
});
