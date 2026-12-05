import { describe, it, expect } from "vitest";
import { pickStarters, billsToMention, birthdaysToMention } from "./starters";
import type { Bill } from "../../core/bills";

const texts = (ctx: Parameters<typeof pickStarters>[0], max?: number) => pickStarters(ctx, max).map(s => s.text);

describe("Cleo's opening chips", () => {
  it("leads with the time of day", () => {
    expect(texts({ hour: 8 })[0]).toBe("What's on today?");
    expect(texts({ hour: 14 })[0]).toBe("What's left for today?");
    expect(texts({ hour: 19 })[0]).toBe("Get tomorrow sorted");
    expect(texts({ hour: 23 })[0]).toBe("Get tomorrow sorted");
  });

  it("falls back to steady defaults when nothing is known", () => {
    expect(texts({ hour: 9 })).toEqual([
      "What's on today?", "Help me plan my week", "I'm feeling overwhelmed", "Are our bills on track?", "I need to vent",
    ]);
  });

  it("mentions a bill due soon, worded by how soon", () => {
    expect(texts({ hour: 9, bills: [{ name: "Electric", days: 0 }] })).toContain("Remind me to pay Electric today");
    expect(texts({ hour: 9, bills: [{ name: "Electric", days: 1 }] })).toContain("Remind me to pay Electric tomorrow");
    expect(texts({ hour: 9, bills: [{ name: "Electric", days: 3 }] })).toContain("Remind me to pay Electric before it's due");
    expect(texts({ hour: 9, bills: [{ name: "Electric", days: -2 }] })).toContain("Help me sort out the Electric bill");
  });

  it("mentions an upcoming birthday", () => {
    expect(texts({ hour: 9, birthdays: [{ name: "June", days: 6 }] })).toContain("Help me plan June's birthday");
    expect(texts({ hour: 9, birthdays: [{ name: "June", days: 0 }] })).toContain("Ideas for June's birthday today");
  });

  it("mentions a trip only when it's close", () => {
    expect(texts({ hour: 9, trip: { name: "Lisbon", daysUntil: 5 } })).toContain("What's left to sort before Lisbon?");
    expect(texts({ hour: 9, trip: { name: "Lisbon", daysUntil: 40 } })).not.toContain("What's left to sort before Lisbon?");
  });

  it("offers ideas for a free evening only when today's events are known", () => {
    const free = "My evening is free. Any ideas?";
    expect(texts({ hour: 15, eventsToday: [] })).toContain(free);
    expect(texts({ hour: 15, eventsToday: [{ time: "09:00" }, {}] })).toContain(free);
    expect(texts({ hour: 15, eventsToday: [{ time: "18:30" }] })).not.toContain(free);
    expect(texts({ hour: 15 })).not.toContain(free);          // still loading: never a guess
    expect(texts({ hour: 9, eventsToday: [] })).not.toContain(free);   // morning: too early to say
    expect(texts({ hour: 21, eventsToday: [] })).not.toContain(free);  // the evening is nearly over
  });

  it("offers help on a packed day", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ time: `${9 + i}:00`.padStart(5, "0") }));
    expect(texts({ hour: 8, eventsToday: five })).toContain("Help me get through today");
  });

  it("puts support near the top when the household is stretched", () => {
    expect(texts({ hour: 9, stress: "high", bills: [{ name: "Rent", days: 1 }] }).slice(0, 2)).toEqual(["What's on today?", "I'm feeling overwhelmed"]);
  });

  it("never repeats a chip and never shows more than asked", () => {
    const all = pickStarters({ hour: 15, stress: "high", bills: [{ name: "Rent", days: 1 }], birthdays: [{ name: "June", days: 2 }], trip: { name: "Lisbon", daysUntil: 3 }, eventsToday: [] });
    expect(all).toHaveLength(5);
    expect(new Set(all.map(s => s.text)).size).toBe(5);
    expect(pickStarters({ hour: 9 }, 3)).toHaveLength(3);
  });

  it("uses no em dashes", () => {
    for (const t of texts({ hour: 15, stress: "high", bills: [{ name: "Rent", days: -1 }], birthdays: [{ name: "June", days: 0 }], trip: { name: "Lisbon", daysUntil: 3 }, eventsToday: [] }, 20)) {
      expect(t).not.toContain("—");
    }
  });
});

describe("reading the household for the chips", () => {
  const now = new Date(2026, 11, 5, 10, 0);   // Sat 5 Dec 2026
  const bill = (over: Partial<Bill>): Bill => ({ id: over.name || "b", name: "Bill", cadence: "once", ...over } as Bill);

  it("picks bills due within a few days, soonest first", () => {
    const bills = [
      bill({ name: "Water", dueDate: "2026-12-08" }),
      bill({ name: "Electric", dueDate: "2026-12-06" }),
      bill({ name: "Insurance", dueDate: "2026-12-20" }),
    ];
    expect(billsToMention(bills, "u1", now)).toEqual([{ name: "Electric", days: 1 }, { name: "Water", days: 3 }]);
  });

  it("leaves out someone else's bill", () => {
    const bills = [bill({ name: "Phone", dueDate: "2026-12-06", payer: "u2" })];
    expect(billsToMention(bills, "u1", now)).toEqual([]);
    expect(billsToMention(bills, "u2", now)).toEqual([{ name: "Phone", days: 1 }]);
  });

  it("picks birthdays in the next two weeks by first name", () => {
    const people = [
      { name: "June Rivers", birthDate: "2019-12-11" },
      { name: "Max", birthDate: "2015-03-02" },
      { name: "Ada", birthDate: "2012-12-05" },
      { name: "", birthDate: "2012-12-06" },
      { name: "Noor" },
    ];
    expect(birthdaysToMention(people, now)).toEqual([{ name: "Ada", days: 0 }, { name: "June", days: 6 }]);
  });
});
