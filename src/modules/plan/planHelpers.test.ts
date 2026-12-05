import { describe, it, expect } from "vitest";
import { mondayOf, weekDates, sundayWeekDates, ymd, choresToTasks, choreIdOf, buildWeekItems, familyDinnersToPlan, birthdayEvents, doneTodayCount, planProgress } from "./planHelpers";

describe("mondayOf (meal plan week start)", () => {
  it("on a Sunday returns the Monday six days earlier, not tomorrow", () => {
    expect(ymd(mondayOf(new Date(2026, 9, 25, 10)))).toBe("2026-10-19");   // Sun 25 Oct
  });
  it("on a Monday returns the same day", () => {
    expect(ymd(mondayOf(new Date(2026, 9, 19, 8)))).toBe("2026-10-19");
  });
  it("midweek and late evening", () => {
    expect(ymd(mondayOf(new Date(2026, 9, 21, 23, 30)))).toBe("2026-10-19"); // Wed 11:30pm
  });
  it("across a month boundary", () => {
    expect(ymd(mondayOf(new Date(2026, 10, 1)))).toBe("2026-10-26");        // Sun 1 Nov
  });
  it("sundayWeekDates gives Sun..Sat, with Sunday starting its own week", () => {
    expect(sundayWeekDates(new Date(2026, 9, 21, 23, 30))).toEqual([  // Wed 11:30pm
      "2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24",
    ]);
    expect(sundayWeekDates(new Date(2026, 10, 1))[0]).toBe("2026-11-01"); // Sun 1 Nov
    expect(sundayWeekDates(new Date(2026, 9, 31))[6]).toBe("2026-10-31"); // Sat 31 Oct
  });
  it("weekDates gives Mon..Sun in local time", () => {
    expect(weekDates(new Date(2026, 9, 25, 21))).toEqual([
      "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25",
    ]);
  });
});

describe("choresToTasks", () => {
  it("turns family chores into Plan tasks with a who name", () => {
    const tasks = choresToTasks([
      { id: "c1", title: "Empty dishwasher", assignedTo: "Maya", done: false },
      { id: "c2", title: "Walk dog", done: true, dueDate: "2026-10-22" },
      { id: "", title: "broken" },
    ]);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ id: "chore:c1", title: "Empty dishwasher", who: "Maya", status: "pending", isChore: true, source: "chore" });
    expect(tasks[1]).toMatchObject({ who: "Everyone", status: "completed", dueDate: "2026-10-22" });
    expect(choreIdOf(tasks[0].id)).toBe("c1");
    expect(choreIdOf("abc")).toBeNull();
  });
  it("copes with missing data", () => {
    expect(choresToTasks(undefined)).toEqual([]);
  });
});

describe("buildWeekItems", () => {
  const week = weekDates(new Date(2026, 9, 21));
  it("puts calendar, school, tasks and chores in one list by day", () => {
    const { byDay, undated } = buildWeekItems({
      week,
      events: [
        { id: "e1", title: "Dentist", date: "2026-10-20", time: "15:00", source: "manual" },
        { id: "e2", title: "Book fair", date: "2026-10-20", source: "school", child: "Maya" },
        { id: "e3", title: "Out of week", date: "2026-11-20" },
      ],
      schoolEvents: [{ id: "s1", title: "book fair", date: "2026-10-20" }, { id: "s2", title: "Picture day", date: "2026-10-23T00:00:00" }],
      tasks: [{ id: "t1", title: "Pay field trip", dueDate: "2026-10-22" }, { id: "t2", title: "done", dueDate: "2026-10-22", status: "completed" }],
      chores: [{ id: "c1", title: "Laundry", assignedTo: "Sam" }, { id: "c2", title: "Trash", dueDate: "2026-10-21" }, { id: "c3", title: "x", done: true }],
    });
    expect(byDay["2026-10-20"].map(i => i.title)).toEqual(["Book fair", "Dentist"]);   // school dup dropped; untimed first
    expect(byDay["2026-10-23"][0]).toMatchObject({ title: "Picture day", kind: "school" });
    expect(byDay["2026-10-22"].map(i => i.kind)).toEqual(["task"]);
    expect(byDay["2026-10-21"][0]).toMatchObject({ kind: "chore", who: "Everyone" });
    expect(undated).toEqual([expect.objectContaining({ title: "Laundry", who: "Sam" })]);
    expect(Object.values(byDay).flat().some(i => i.title === "Out of week")).toBe(false);
  });
});

describe("birthdayEvents", () => {
  it("handles full dates and MM-DD across New Year", () => {
    const ev = birthdayEvents([{ id: "a", name: "Maya", birthDate: "2018-01-02" }, { id: "b", name: "Kim", birthday: "7-4" }], 2026);
    expect(ev.map(e => e.date)).toEqual(["2026-01-02", "2027-01-02", "2026-07-04", "2027-07-04"]);
  });
});

describe("familyDinnersToPlan", () => {
  it("maps old Family dinners onto this week's dates in order", () => {
    const plan = familyDinnersToPlan([
      { day: "Wednesday", dinner: "Tacos" },
      { day: "Monday", dinner: "Pasta" },
      { day: "Funday", dinner: "?" },
      { dayName: "Sunday", dinner: "Roast" },
    ], new Date(2026, 9, 25));
    expect(plan?.days).toEqual([
      { date: "2026-10-19", dayName: "Monday", dinner: "Pasta" },
      { date: "2026-10-21", dayName: "Wednesday", dinner: "Tacos" },
      { date: "2026-10-25", dayName: "Sunday", dinner: "Roast" },
    ]);
  });
  it("returns null when there is nothing to show", () => {
    expect(familyDinnersToPlan([])).toBeNull();
    expect(familyDinnersToPlan(undefined)).toBeNull();
  });
});

describe("billDatesInRange", () => {
  it("lists every due date of each bill inside the range", async () => {
    const { billDatesInRange } = await import("./planHelpers");
    const bills = [
      { id: "e", name: "Electric", cadence: "monthly" as const, dueDay: 15, addedOn: "2026-01-01" },
      { id: "w", name: "Daycare", cadence: "weekly" as const, dueDate: "2026-11-06", addedOn: "2026-01-01" },
      { id: "o", name: "Camp deposit", cadence: "once" as const, dueDate: "2026-12-20", addedOn: "2026-01-01" },
    ];
    const r = billDatesInRange(bills, "2026-11-01", "2026-11-30");
    expect(r.filter(b => b.id === "e").map(b => b.date)).toEqual(["2026-11-15"]);
    expect(r.filter(b => b.id === "w").map(b => b.date)).toEqual(["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"]);
    expect(r.some(b => b.id === "o")).toBe(false);
  });
});

describe("today's ring on Plan", () => {
  const today = "2026-12-05";
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();

  it("counts only what was finished today", () => {
    expect(doneTodayCount([
      { status: "completed", completedAt: at(2026, 11, 5, 8) },    // this morning
      { status: "completed", completedAt: at(2026, 11, 4, 23) },   // last night
      { status: "completed", completedAt: at(2026, 10, 1) },       // weeks ago
      { status: "pending", dueDate: today },
      { status: "completed", dueDate: today },                     // a chore due today, done
      { status: "completed", dueDate: "2026-12-01" },              // an old chore
      { status: "completed" },
    ], today)).toBe(2);
  });

  it("matches the Today list: left to do against done today", () => {
    expect(planProgress(3, 1, 5)).toEqual({ value: 0.25, center: "25%", headline: "3 to do today", detail: "1 of 4 done today" });
    expect(planProgress(0, 2, 0)).toMatchObject({ value: 1, center: "100%", headline: "All done for today. Nice work.", detail: "2 of 2 done today" });
  });

  it("says so when nothing is due today", () => {
    expect(planProgress(0, 0, 4)).toMatchObject({ value: 0, headline: "Nothing due today", detail: "4 on your list for later" });
    expect(planProgress(0, 0, 1, 3)).toMatchObject({ headline: "Nothing due today", detail: "3 waiting for your OK · 1 on your list for later" });
    expect(planProgress(0, 0, 0)).toMatchObject({ value: 0, headline: "Nothing planned yet" });
  });
});

describe("buildWeekItems: repeating HerNest events", () => {
  const week = sundayWeekDates(new Date(2026, 11, 8));   // Sun 6 Dec to Sat 12 Dec 2026
  const run = { id: "run", title: "School run", date: "2026-11-30", time: "08:15", source: "manual", repeat: { days: [1, 2, 3, 4, 5] } };

  it("shows a repeating event on every day it falls on in the week, marked as repeating", () => {
    const { byDay } = buildWeekItems({ week, events: [run, { id: "one", title: "Dentist", date: "2026-12-08", time: "15:00", source: "manual" }] });
    expect(week.map(d => byDay[d].filter(i => i.title === "School run").length)).toEqual([0, 1, 1, 1, 1, 1, 0]);
    expect(byDay["2026-12-08"].map(i => i.title)).toEqual(["School run", "Dentist"]);
    expect(byDay["2026-12-08"][0]).toMatchObject({ id: "ev:run@2026-12-08", kind: "event", time: "08:15", repeats: true, repeatOf: "run", repeatDate: "2026-12-08", editable: true });
    expect(byDay["2026-12-08"][1]).toMatchObject({ id: "ev:one", editable: true });
    expect(byDay["2026-12-08"][1]).not.toHaveProperty("repeats");
    expect(new Set(Object.values(byDay).flat().map(i => i.id)).size).toBe(6);       // every row has its own key
  });

  it("a month grid (six weeks, out of order) gets every day too", () => {
    const grid = Array.from({ length: 42 }, (_, i) => ymd(new Date(2026, 10, 29 + i)));
    const { byDay } = buildWeekItems({ week: [...grid].reverse(), events: [run] });
    expect(Object.values(byDay).flat()).toHaveLength(30);                              // weekdays from 30 Nov to 8 Jan
    expect(byDay["2026-11-29"]).toEqual([]);
    expect(byDay["2027-01-01"]).toHaveLength(1);
  });

  it("skipped days, one-off changes and the end date all show correctly", () => {
    const e = { ...run, repeat: { days: [1, 2, 3, 4, 5], until: "2026-12-10", exceptions: ["2026-12-07"], overrides: { "2026-12-09": { date: "2026-12-12", time: "10:00" } } } };
    const { byDay } = buildWeekItems({ week, events: [e] });
    expect(week.map(d => byDay[d].length)).toEqual([0, 0, 1, 0, 1, 0, 1]);
    expect(byDay["2026-12-12"][0]).toMatchObject({ time: "10:00", repeatDate: "2026-12-09", id: "ev:run@2026-12-09" });
  });

  it("events from connected calendars and school are not editable here, and nothing changes for single events", () => {
    const { byDay } = buildWeekItems({ week, events: [{ id: "google_1", title: "Gym", date: "2026-12-08", source: "google" }, { id: "s", title: "Picture day", date: "2026-12-08", source: "school" }] });
    for (const i of byDay["2026-12-08"]) { expect(i).not.toHaveProperty("editable"); expect(i).not.toHaveProperty("repeats"); }
  });

  it("the old 20-event school run (separate events sharing a seriesId) still shows as before", () => {
    const old = ["2026-12-07", "2026-12-08", "2026-12-09"].map((date, n) => ({ id: `old${n}`, title: "School run", date, time: "08:15", source: "manual", seriesId: "s1" }));
    const { byDay } = buildWeekItems({ week, events: old });
    expect(["2026-12-07", "2026-12-08", "2026-12-09"].map(d => byDay[d][0].id)).toEqual(["ev:old0", "ev:old1", "ev:old2"]);
    expect(byDay["2026-12-07"][0]).not.toHaveProperty("repeats");
  });
});
