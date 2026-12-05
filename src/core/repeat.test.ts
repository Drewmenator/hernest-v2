// Repeating HerNest events: turning one saved event into its days, and the
// "just this one" changes. The last block runs the app's code and the
// server's copy (api/_lib/repeat.js) on the same cases so they can't drift.
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  expandEvents, isRepeating, occurrenceId, parseOccurrenceId, occurrenceOn, nextOccurrenceDate,
  skipOccurrence, overrideOccurrence, restoreOccurrence, makeRule, choiceOf, describeRepeat,
  isNoSchoolTitle, addDaysIso, weekdayOf, WEEKDAYS, EVERY_DAY, MAX_EXPAND_DAYS, type RepeatingEvent,
} from "./repeat";
// @ts-expect-error -- plain JS server module, no types
import * as server from "../../api/_lib/repeat.js";

const run = (over: Partial<RepeatingEvent> = {}, rule: Partial<NonNullable<RepeatingEvent["repeat"]>> = {}): RepeatingEvent => ({
  id: "run", title: "School run", date: "2026-12-07", time: "08:15", source: "manual", allDay: false,
  repeat: { days: [...WEEKDAYS], ...rule }, ...over,
});
const dates = (events: RepeatingEvent[], from: string, to: string) => expandEvents(events, from, to).map(e => e.date);

describe("events without repeat behave exactly as before", () => {
  it("passes single events through untouched, whatever the range", () => {
    const plain = [{ id: "a", title: "Dentist", date: "2026-01-02", time: "09:00" }, { id: "b", title: "Old", date: "2019-05-05" }, { id: "c", title: "No date" }];
    const out = expandEvents(plain, "2026-12-01", "2026-12-07");
    expect(out).toEqual(plain);
    expect(out[0]).toBe(plain[0]);                 // the same objects, not copies
    expect(out).not.toBe(plain);                   // but a new list (safe to sort)
  });

  it("an empty, missing or broken repeat is a single event", () => {
    for (const repeat of [undefined, null, {}, { days: [] }, { days: "mon" }, { days: [9, -1, 2.5] }]) {
      const e = { id: "a", title: "x", date: "2026-12-07", repeat } as unknown as RepeatingEvent;
      expect(isRepeating(e)).toBe(false);
      expect(expandEvents([e], "2026-12-01", "2026-12-31")).toEqual([e]);
    }
    expect(isRepeating({ id: "a", repeat: { days: [1] } })).toBe(false);            // no start date
    expect(expandEvents(null, "2026-12-01", "2026-12-31")).toEqual([]);
    expect(expandEvents(undefined, "2026-12-01", "2026-12-31")).toEqual([]);
  });

  it("a bad range shows single events and no repeating ones (never a crash, never a flood)", () => {
    const plain = { id: "a", title: "Dentist", date: "2026-12-08" };
    expect(expandEvents([plain, run()], "", "2026-12-31")).toEqual([plain]);
    expect(expandEvents([plain, run()], "2026-12-31", "nope")).toEqual([plain]);
    expect(expandEvents([run()], "2026-12-20", "2026-12-10")).toEqual([]);          // to before from
  });
});

describe("weekday rules", () => {
  it("every weekday: Monday to Friday, never the weekend", () => {
    expect(dates([run()], "2026-12-05", "2026-12-20")).toEqual([
      "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
      "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18",
    ]);
  });

  it("every day: all seven", () => {
    expect(dates([run({}, { days: [...EVERY_DAY] })], "2026-12-07", "2026-12-13")).toHaveLength(7);
  });

  it("every week on chosen days (order and repeats in `days` don't matter)", () => {
    expect(dates([run({}, { days: [4, 2, 2] })], "2026-12-07", "2026-12-20")).toEqual(["2026-12-08", "2026-12-10", "2026-12-15", "2026-12-17"]);
    expect(dates([run({}, { days: [0] })], "2026-12-07", "2026-12-20")).toEqual(["2026-12-13", "2026-12-20"]);   // Sundays
  });

  it("starts on its start date: nothing before it, and a start on an off day waits for the next one", () => {
    expect(dates([run()], "2026-11-01", "2026-12-08")).toEqual(["2026-12-07", "2026-12-08"]);
    // Saved on a Saturday, repeats on weekdays: first day is the Monday.
    expect(dates([run({ date: "2026-12-05" })], "2026-12-01", "2026-12-08")).toEqual(["2026-12-07", "2026-12-08"]);
    // A start date with a time part still counts as that day.
    expect(dates([run({ date: "2026-12-07T08:15:00" })], "2026-12-07", "2026-12-07")).toEqual(["2026-12-07"]);
  });

  it("each day keeps the event's details, gets its own id, and points back at the series", () => {
    const [mon, tue] = expandEvents([run({ child: "Emma", location: "Gate B" })], "2026-12-07", "2026-12-08");
    expect(mon).toEqual({
      id: "run@2026-12-07", title: "School run", date: "2026-12-07", time: "08:15", source: "manual", allDay: false, child: "Emma", location: "Gate B",
      repeatOf: "run", repeatDate: "2026-12-07", repeats: true,
    });
    expect(tue.id).toBe("run@2026-12-08");
    expect(mon).not.toHaveProperty("repeat");
    // Expanding twice changes nothing (a day is a single event).
    expect(expandEvents([mon, tue], "2026-12-01", "2026-12-31")).toEqual([mon, tue]);
  });

  it("does not change the saved event", () => {
    const saved = run({}, { exceptions: ["2026-12-08"] });
    const copy = structuredClone(saved);
    expandEvents([saved], "2026-12-01", "2026-12-31");
    expect(saved).toEqual(copy);
  });
});

describe("range edges", () => {
  it("both ends are included", () => {
    expect(dates([run()], "2026-12-08", "2026-12-08")).toEqual(["2026-12-08"]);
    expect(dates([run()], "2026-12-11", "2026-12-14")).toEqual(["2026-12-11", "2026-12-14"]);   // Fri and Mon
    expect(dates([run()], "2026-12-12", "2026-12-13")).toEqual([]);                             // a weekend
  });

  it("a very long range is capped, not endless", () => {
    const out = expandEvents([run({}, { days: [...EVERY_DAY] })], "2026-12-07", "2099-12-31");
    expect(out).toHaveLength(MAX_EXPAND_DAYS + 1);
  });
});

describe("until", () => {
  it("the last day is included, and nothing after it", () => {
    const e = run({}, { until: "2026-12-16" });
    expect(dates([e], "2026-12-14", "2026-12-31")).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
    expect(dates([e], "2026-12-17", "2027-12-31")).toEqual([]);
  });

  it("an until on an off day ends on the day before it; a broken until means no end", () => {
    expect(dates([run({}, { until: "2026-12-13" })], "2026-12-10", "2026-12-31")).toEqual(["2026-12-10", "2026-12-11"]);
    expect(dates([run({}, { until: "soon" as string })], "2026-12-28", "2026-12-29")).toEqual(["2026-12-28", "2026-12-29"]);
  });
});

describe("month, year and leap-day boundaries", () => {
  it("runs across a month end and New Year", () => {
    expect(dates([run()], "2026-12-30", "2027-01-05")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-04", "2027-01-05"]);
    expect(dates([run({}, { days: [...EVERY_DAY] })], "2027-01-30", "2027-02-02")).toEqual(["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"]);
  });

  it("knows February: 28 days in 2027, 29 in 2028", () => {
    const daily = run({}, { days: [...EVERY_DAY] });
    expect(dates([daily], "2027-02-27", "2027-03-01")).toEqual(["2027-02-27", "2027-02-28", "2027-03-01"]);
    expect(dates([daily], "2028-02-27", "2028-03-01")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(weekdayOf("2028-02-29")).toBe(2);   // a Tuesday
  });

  it("date helpers", () => {
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysIso("2027-03-01", -1)).toBe("2027-02-28");
    expect(weekdayOf("2026-12-07")).toBe(1);
    expect(weekdayOf("2026-12-13")).toBe(0);
  });
});

describe("clock changes and time zones", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("the test really does switch the clock's zone", () => {
    vi.stubEnv("TZ", "Pacific/Kiritimati");
    expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(-840);
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(480);
  });

  // Every day across the US spring-forward (8 Mar 2026), fall-back (1 Nov
  // 2026), the UK changes (29 Mar, 25 Oct 2026) and Lord Howe's half hour.
  const spans: Array<[string, string]> = [["2026-03-05", "2026-03-11"], ["2026-10-29", "2026-11-04"], ["2026-03-26", "2026-04-01"], ["2026-10-22", "2026-10-28"], ["2026-04-02", "2026-04-08"]];
  const zones = ["America/New_York", "America/Los_Angeles", "Europe/London", "Africa/Lagos", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Australia/Lord_Howe", "UTC"];

  it("gives the same days in every time zone, one per day across a clock change, with the time untouched", () => {
    const daily = run({ date: "2026-01-01", time: "02:30" }, { days: [...EVERY_DAY] });   // 02:30 doesn't exist on spring-forward night
    for (const [from, to] of spans) {
      const want = Array.from({ length: 7 }, (_, i) => addDaysIso(from, i));
      for (const tz of zones) {
        vi.stubEnv("TZ", tz);
        const out = expandEvents([daily], from, to);
        expect(out.map(e => e.date), `${tz} ${from}`).toEqual(want);
        expect(out.every(e => e.time === "02:30"), `${tz} time`).toBe(true);
      }
    }
  });

  it("weekdays stay weekdays in every zone (a Monday is never shifted to Sunday or Tuesday)", () => {
    for (const tz of zones) {
      vi.stubEnv("TZ", tz);
      const out = dates([run({ date: "2026-01-01" })], "2026-03-01", "2026-03-31");
      expect(out, tz).toHaveLength(22);
      for (const d of out) expect([0, 6], `${tz} ${d}`).not.toContain(weekdayOf(d!));
      expect(out[0]).toBe("2026-03-02");
      expect(out).toContain("2026-03-09");      // the Monday after US clocks change
    }
  });
});

describe("skipped days and one-off changes", () => {
  it("a skipped day is left out; the rest stay", () => {
    const e = skipOccurrence(run(), "2026-12-09");
    expect(e.repeat!.exceptions).toEqual(["2026-12-09"]);
    expect(dates([e], "2026-12-07", "2026-12-11")).toEqual(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"]);
    expect(skipOccurrence(e, "2026-12-09").repeat!.exceptions).toEqual(["2026-12-09"]);   // skipping twice is the same
  });

  it("a one-off time change shows on that day only", () => {
    const e = overrideOccurrence(run({ endTime: "08:45" }), "2026-12-09", { time: "07:30", endTime: "08:00", title: "School run (early)" });
    const out = expandEvents([e], "2026-12-08", "2026-12-10");
    expect(out.map(o => [o.date, o.time, o.endTime, o.title])).toEqual([
      ["2026-12-08", "08:15", "08:45", "School run"], ["2026-12-10", "08:15", "08:45", "School run"], ["2026-12-09", "07:30", "08:00", "School run (early)"],
    ]);
    expect(out[2]).toMatchObject({ id: "run@2026-12-09", repeatDate: "2026-12-09", repeats: true });
  });

  it("a day moved to another date shows there (even on a weekend, even out of the old week), and not on its old day", () => {
    const e = overrideOccurrence(run(), "2026-12-09", { date: "2026-12-12" });
    expect(dates([e], "2026-12-07", "2026-12-11")).toEqual(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"]);
    const sat = expandEvents([e], "2026-12-12", "2026-12-12");
    expect(sat).toHaveLength(1);
    expect(sat[0]).toMatchObject({ date: "2026-12-12", id: "run@2026-12-09", repeatDate: "2026-12-09" });
    // A range that only holds the old day shows nothing for it.
    expect(dates([e], "2026-12-09", "2026-12-09")).toEqual([]);
  });

  it("one day made all-day loses its time", () => {
    const e = overrideOccurrence(run({ endTime: "08:45" }), "2026-12-09", { allDay: true });
    const day = expandEvents([e], "2026-12-09", "2026-12-09")[0];
    expect(day.allDay).toBe(true);
    expect(day).not.toHaveProperty("time");
    expect(day).not.toHaveProperty("endTime");
  });

  it("changes merge, an emptied change disappears, and skip wins over a change", () => {
    let e = overrideOccurrence(run(), "2026-12-09", { time: "07:30" });
    e = overrideOccurrence(e, "2026-12-09", { title: "Early" });
    expect(e.repeat!.overrides).toEqual({ "2026-12-09": { time: "07:30", title: "Early" } });
    expect(overrideOccurrence(run(), "2026-12-09", { date: "2026-12-09" }).repeat).not.toHaveProperty("overrides");   // moved to its own day = no change
    const skipped = skipOccurrence(e, "2026-12-09");
    expect(skipped.repeat).not.toHaveProperty("overrides");
    expect(dates([skipped], "2026-12-09", "2026-12-09")).toEqual([]);
    // Changing a skipped day brings it back.
    expect(overrideOccurrence(skipped, "2026-12-09", { time: "09:00" }).repeat).not.toHaveProperty("exceptions");
  });

  it("ignores changes for days that aren't part of it (a weekend, before the start, after the end)", () => {
    const e = run({}, { until: "2026-12-18", overrides: { "2026-12-12": { time: "10:00" }, "2026-11-30": { time: "10:00" }, "2026-12-21": { time: "10:00" }, "junk": { time: "10:00" } } });
    expect(expandEvents([e], "2026-11-01", "2027-01-31").filter(o => o.time === "10:00")).toEqual([]);
  });

  it("undo puts a day back exactly: skipped, changed or plain", () => {
    const base = overrideOccurrence(run(), "2026-12-09", { time: "07:30" });
    expect(restoreOccurrence(skipOccurrence(base, "2026-12-09"), "2026-12-09", { override: { time: "07:30" } })).toEqual(base);
    expect(restoreOccurrence(skipOccurrence(run(), "2026-12-09"), "2026-12-09", {})).toEqual(run());
    expect(restoreOccurrence(run(), "2026-12-09", { skipped: true })).toEqual(skipOccurrence(run(), "2026-12-09"));
  });

  it("nothing saved has an undefined or empty field (Firestore refuses undefined)", () => {
    const e = overrideOccurrence(skipOccurrence(run(), "2026-12-10"), "2026-12-09", { time: "07:30", endTime: undefined, title: "" });
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
    expect(e.repeat!.overrides!["2026-12-09"]).toEqual({ time: "07:30" });
  });
});

describe("finding one day, and the next day", () => {
  it("occurrence ids round-trip, including ids with @ or _ in them", () => {
    expect(parseOccurrenceId(occurrenceId("run", "2026-12-09"))).toEqual({ id: "run", date: "2026-12-09" });
    expect(parseOccurrenceId("a@b@2026-12-09")).toEqual({ id: "a@b", date: "2026-12-09" });
    for (const plain of ["run", "google_abc_20261209T160000Z", "someone@example.com", "@2026-12-09", ""]) expect(parseOccurrenceId(plain)).toBeNull();
  });

  it("occurrenceOn finds a day by the date it normally falls on, with its change applied", () => {
    const e = overrideOccurrence(run(), "2026-12-09", { date: "2026-12-12", time: "10:00" });
    expect(occurrenceOn(e, "2026-12-09")).toMatchObject({ date: "2026-12-12", time: "10:00", repeatDate: "2026-12-09" });
    expect(occurrenceOn(e, "2026-12-08")).toMatchObject({ date: "2026-12-08", time: "08:15" });
    expect(occurrenceOn(e, "2026-12-12")).toBeNull();                                 // a Saturday isn't one of its days
    expect(occurrenceOn(skipOccurrence(e, "2026-12-08"), "2026-12-08")).toBeNull();
    expect(occurrenceOn({ id: "p", date: "2026-12-08" }, "2026-12-08")).toBeNull();
  });

  it("nextOccurrenceDate skips weekends and skipped days, and stops at the end", () => {
    expect(nextOccurrenceDate(run(), "2026-12-05")).toBe("2026-12-07");
    expect(nextOccurrenceDate(run(), "2026-01-01")).toBe("2026-12-07");               // not before it starts
    expect(nextOccurrenceDate(skipOccurrence(run(), "2026-12-07"), "2026-12-05")).toBe("2026-12-08");
    expect(nextOccurrenceDate(run({}, { until: "2026-12-11" }), "2026-12-12")).toBeNull();
    expect(nextOccurrenceDate({ date: "2026-12-05", repeat: { days: [2] } }, "2026-12-05")).toBe("2026-12-08");
  });
});

describe("school holidays", () => {
  const noSchool = (date: string, title = "No school, teacher workday", child?: string): RepeatingEvent => ({ id: `s_${date}`, title, date, source: "school", allDay: true, ...(child ? { child } : {}) });

  it("a run that skips school holidays leaves out days the school calendar says are off", () => {
    const sr = run({}, { skipSchoolHolidays: true });
    const out = expandEvents([sr, noSchool("2026-12-09"), noSchool("2026-12-10", "Picture day")], "2026-12-07", "2026-12-11");
    expect(out.filter(e => e.repeats).map(e => e.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"]);
    expect(out.filter(e => !e.repeats)).toHaveLength(2);                              // the school dates themselves still show
  });

  it("only when asked: an ordinary repeating event ignores school holidays", () => {
    expect(dates([run(), noSchool("2026-12-09")], "2026-12-09", "2026-12-09").filter(Boolean)).toHaveLength(2);
  });

  it("a run for one named child only skips that child's days off", () => {
    const emma = run({ child: "Emma" }, { skipSchoolHolidays: true });
    const on = (events: RepeatingEvent[]) => expandEvents(events, "2026-12-09", "2026-12-09").some(e => e.repeats);
    expect(on([emma, noSchool("2026-12-09", "No school", "Jake")])).toBe(true);
    expect(on([emma, noSchool("2026-12-09", "No school", "emma")])).toBe(false);
    expect(on([emma, noSchool("2026-12-09", "No school")])).toBe(false);              // no child named: everyone
    expect(on([run({}, { skipSchoolHolidays: true }), noSchool("2026-12-09", "No school", "Jake")])).toBe(false);   // the family's run
  });

  it("only dates from the school calendar count (not her own events or a synced calendar)", () => {
    const sr = run({}, { skipSchoolHolidays: true });
    const mine = { id: "m", title: "No school today!", date: "2026-12-09", source: "manual" };
    expect(expandEvents([sr, mine], "2026-12-09", "2026-12-09")).toHaveLength(2);
  });

  it("a day she changed by hand still shows on a holiday", () => {
    const sr = overrideOccurrence(run({}, { skipSchoolHolidays: true }), "2026-12-09", { time: "10:00" });
    expect(expandEvents([sr, noSchool("2026-12-09")], "2026-12-09", "2026-12-09").find(e => e.repeats)).toMatchObject({ time: "10:00" });
  });

  it("reads a school closed title, and is careful with everything else", () => {
    for (const t of ["No school", "NO SCHOOL - Teacher Work Day", "Winter Break", "Spring break", "Thanksgiving", "Labor Day", "Martin Luther King Jr. Day", "Half term", "INSET day",
      "Staff development day", "Professional Development Day", "School closed", "Schools closed for snow", "Presidents' Day", "Non-student day", "Bank holiday", "Good Friday", "Christmas holiday"]) {
      expect(isNoSchoolTitle(t), t).toBe(true);
    }
    for (const t of ["Picture day", "Holiday concert", "Winter break begins after school", "School resumes after winter break", "Early dismissal before Thanksgiving break", "Half day",
      "Thanksgiving feast", "Spring break camp sign-up deadline", "Book fair", "Field trip", "Last day before winter break", "First day of school", "Christmas party", "", "PTA meeting"]) {
      expect(isNoSchoolTitle(t), t).toBe(false);
    }
  });
});

describe("building and describing a rule", () => {
  it("makeRule tidies the days and never leaves an empty field", () => {
    expect(makeRule([5, 1, 1, 9], "2026-12-31")).toEqual({ days: [1, 5], until: "2026-12-31" });
    expect(makeRule([2])).toEqual({ days: [2] });
    expect(makeRule([2], "")).toEqual({ days: [2] });
    expect(makeRule([2], "junk")).toEqual({ days: [2] });
    expect(makeRule([])).toBeNull();
    expect(makeRule([2], null, { skipSchoolHolidays: true })).toEqual({ days: [2], skipSchoolHolidays: true });
  });

  it("names the choice and says it plainly, with no em dash", () => {
    expect(choiceOf(undefined)).toBe("never");
    expect(choiceOf({ days: [1, 2, 3, 4, 5] })).toBe("weekdays");
    expect(choiceOf({ days: [0, 1, 2, 3, 4, 5, 6] })).toBe("daily");
    expect(choiceOf({ days: [2] })).toBe("weekly");
    expect(describeRepeat({ days: [1, 2, 3, 4, 5] })).toBe("Every weekday");
    expect(describeRepeat({ days: [0, 1, 2, 3, 4, 5, 6] })).toBe("Every day");
    expect(describeRepeat({ days: [2] })).toBe("Every Tuesday");
    expect(describeRepeat({ days: [0, 1, 3] })).toBe("Every Mon, Wed and Sun");
    expect(describeRepeat({ days: [2, 4], until: "2027-06-12" })).toBe("Every Tue and Thu until Jun 12");
    expect(describeRepeat(null)).toBe("");
    expect(describeRepeat({ days: [2, 4], until: "2027-06-12" })).not.toMatch(/—/);
  });
});

// ── The server's copy must give the same answers ───────────────────
describe("api/_lib/repeat.js matches the app (drift check)", () => {
  const school = [
    { id: "s1", title: "No school", date: "2026-12-09", source: "school" },
    { id: "s2", title: "Winter Break", date: "2026-12-23", source: "school", child: "Emma" },
    { id: "s3", title: "Picture day", date: "2026-12-10", source: "school" },
  ];
  const cases: RepeatingEvent[][] = [
    [run()],
    [run({}, { days: [...EVERY_DAY], until: "2026-12-20" })],
    [run({}, { days: [2, 4], exceptions: ["2026-12-10"], overrides: { "2026-12-15": { date: "2026-12-19", time: "10:00" }, "2026-12-17": { allDay: true } } })],
    [run({ child: "Emma" }, { skipSchoolHolidays: true }), ...school],
    [run({}, { skipSchoolHolidays: true }), ...school, { id: "p", title: "Dentist", date: "2026-12-08", time: "15:00" }],
    [{ id: "p", title: "Dentist", date: "2026-12-08" }, { id: "q", title: "Broken", date: "2026-12-08", repeat: { days: [] } } as RepeatingEvent],
    [run({ date: "2026-12-05" }, { days: [0, 6], until: "junk" })],
  ];
  const ranges: Array<[string, string]> = [["2026-12-01", "2026-12-31"], ["2026-12-09", "2026-12-09"], ["2026-11-01", "2027-02-28"], ["2026-12-31", "2026-12-01"], ["", "2026-12-31"], ["2026-12-07", "2099-01-01"]];

  it("same days, same ids, same details for every case and range", () => {
    for (const events of cases) for (const [from, to] of ranges) {
      expect(server.expandEvents(events, from, to), `${JSON.stringify(events[0])} ${from}..${to}`).toEqual(expandEvents(events, from, to));
    }
  });

  it("same answers on 300 made-up rules (seeded, so a failure repeats)", () => {
    let seed = 20261205;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let i = 0; i < 300; i++) {
      const start = addDaysIso("2026-01-01", rnd(700));
      const days = Array.from({ length: 1 + rnd(7) }, () => rnd(7));
      const day = () => addDaysIso(start, rnd(120));
      const e: RepeatingEvent = {
        id: `e${i}`, title: "T", date: start, ...(rnd(2) ? { time: "09:00" } : { allDay: true }), source: "manual", ...(rnd(3) ? {} : { child: "Emma" }),
        repeat: {
          days, ...(rnd(2) ? { until: addDaysIso(start, rnd(200)) } : {}), ...(rnd(2) ? { exceptions: [day(), day()] } : {}),
          ...(rnd(2) ? { overrides: { [day()]: { date: day() }, [day()]: { time: "11:00" }, [day()]: { allDay: true } } } : {}),
          ...(rnd(2) ? { skipSchoolHolidays: true } : {}),
        },
      };
      const list = [e, { id: "h", title: "No school", date: day(), source: "school" }, { id: "p", title: "Plain", date: day() }];
      const from = addDaysIso(start, rnd(60) - 20), to = addDaysIso(from, rnd(120));
      expect(server.expandEvents(list, from, to), `case ${i}`).toEqual(expandEvents(list, from, to));
    }
  });

  it("same helpers and the same school-holiday reading", () => {
    for (const t of ["No school", "Winter Break", "Holiday concert", "Half day", "Labor Day", "Picture day", "Thanksgiving feast", "INSET day"]) expect(server.isNoSchoolTitle(t), t).toBe(isNoSchoolTitle(t));
    expect(server.isRepeating(run())).toBe(true);
    expect(server.isRepeating({ id: "a", date: "2026-12-07" })).toBe(false);
    expect(server.addDaysIso("2026-12-31", 1)).toBe(addDaysIso("2026-12-31", 1));
    expect(server.weekdayOf("2026-12-07")).toBe(weekdayOf("2026-12-07"));
    expect(server.occurrenceId("a", "2026-12-07")).toBe(occurrenceId("a", "2026-12-07"));
    expect(server.MAX_EXPAND_DAYS).toBe(MAX_EXPAND_DAYS);
  });
});
