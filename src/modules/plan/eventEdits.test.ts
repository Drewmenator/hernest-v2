// What the event form in Plan > Calendar saves: new events (single and
// repeating), and "just this one" or "all of them" changes and removals.
import { describe, it, expect, vi } from "vitest";
vi.mock("../../core/firebase", () => ({ loadData: vi.fn(), saveData: vi.fn(), db: {}, auth: {} }));
vi.mock("../../core/events", () => ({ bus: { publish: vi.fn(() => Promise.resolve()) } }));
vi.mock("../../core/deviceCalendar", () => ({ deviceCalendarSupported: () => false, deviceCalendarConnected: vi.fn(), readDeviceCalendar: vi.fn() }));

import { emptyDraft, newEvent, draftFor, draftProblem, draftRule, draftDays, applyEdit, applyDelete, putBack, type EventDraft } from "./eventEdits";
import { expandEvents } from "../../core/repeat";
import type { CalEvent } from "./useCalendarEvents";

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({ ...emptyDraft("2026-12-05"), title: "Swimming", time: "16:00", ...over });
const NOW = 1780000000000;
const swim: CalEvent = { id: "swim", title: "Swimming", date: "2026-12-08", time: "16:00", endTime: "17:00", source: "manual", allDay: false, child: "Leo", createdAt: 1, createdBy: "u1", repeat: { days: [2] } };
const other: CalEvent = { id: "x", title: "Dentist", date: "2026-12-09", time: "09:00", source: "manual", allDay: false };
const days = (events: CalEvent[], from = "2026-12-01", to = "2026-12-31") => expandEvents(events, from, to).filter(e => e.title !== "Dentist").map(e => `${e.date} ${e.time || "all day"}`);

describe("adding an event by hand", () => {
  it("Never: the same single event as before, stamped with when and who", () => {
    expect(newEvent(draft({ who: "Leo" }), "u1", NOW, "id1")).toEqual({ id: "id1", title: "Swimming", date: "2026-12-05", source: "manual", allDay: false, time: "16:00", child: "Leo", createdAt: NOW, createdBy: "u1" });
    expect(newEvent(draft({ time: "", title: "  Fair  " }), "u1", NOW, "id1")).toEqual({ id: "id1", title: "Fair", date: "2026-12-05", source: "manual", allDay: true, createdAt: NOW, createdBy: "u1" });
  });

  it("Every weekday: one event that starts on the first weekday, still stamped", () => {
    const e = newEvent(draft({ repeat: "weekdays" }), "u1", NOW, "id1");     // picked on a Saturday
    expect(e).toMatchObject({ date: "2026-12-07", repeat: { days: [1, 2, 3, 4, 5] }, createdAt: NOW, createdBy: "u1" });
    expect(e.repeat).not.toHaveProperty("until");
  });

  it("Every week on: the picked days, or the day of the date when none is picked; Every day: all seven; an end date is kept", () => {
    expect(newEvent(draft({ repeat: "weekly" }), "u1").repeat).toEqual({ days: [6] });                                     // 5 Dec 2026 is a Saturday
    expect(newEvent(draft({ repeat: "weekly", days: [4, 2], until: "2027-03-01" }), "u1")).toMatchObject({ date: "2026-12-08", repeat: { days: [2, 4], until: "2027-03-01" } });
    expect(newEvent(draft({ repeat: "daily" }), "u1")).toMatchObject({ date: "2026-12-05", repeat: { days: [0, 1, 2, 3, 4, 5, 6] } });
    expect(draftDays(draft({ repeat: "never" }))).toEqual([]);
    expect(draftRule(draft())).toBeNull();
  });

  it("nothing it saves has an undefined field", () => {
    for (const d of [draft(), draft({ repeat: "weekly", days: [2] }), draft({ repeat: "daily", until: "2027-01-01", time: "" })]) {
      const e = newEvent(d, "u1", NOW, "id1");
      expect(JSON.parse(JSON.stringify(e))).toEqual(e);
    }
  });

  it("says what's wrong in plain words, with no em dash", () => {
    expect(draftProblem(draft())).toBeNull();
    expect(draftProblem(draft({ title: " " }))).toBe("Give it a name.");
    expect(draftProblem(draft({ date: "" }))).toBe("Pick a day.");
    expect(draftProblem(draft({ repeat: "daily", until: "2026-12-01" }))).toBe("The end date is before it starts.");
    expect(draftProblem(draft({ repeat: "weekly", days: [2], until: "2026-12-07" }))).toBe("It ends before its first day. Pick a later end date.");
    expect(draftProblem(draft({ until: "2026-12-01" }))).toBeNull();          // an end date means nothing on a single event
  });
});

describe("filling the form from a saved event", () => {
  it("all of them: the series as saved", () => {
    expect(draftFor(swim, "all")).toEqual({ title: "Swimming", date: "2026-12-08", time: "16:00", who: "Leo", repeat: "weekly", days: [2], until: "" });
    expect(draftFor({ ...swim, repeat: { days: [1, 2, 3, 4, 5], until: "2027-06-11", skipSchoolHolidays: true } }, "all")).toMatchObject({ repeat: "weekdays", days: [], until: "2027-06-11", skipHolidays: true });
  });
  it("just this one: that day, with any earlier change to it, and no repeat choices", () => {
    expect(draftFor(swim, "this", "2026-12-15")).toMatchObject({ date: "2026-12-15", time: "16:00", repeat: "never" });
    const moved = { ...swim, repeat: { days: [2], overrides: { "2026-12-15": { date: "2026-12-16", time: "17:30", title: "Swim gala" } } } };
    expect(draftFor(moved, "this", "2026-12-15")).toMatchObject({ title: "Swim gala", date: "2026-12-16", time: "17:30" });
  });
  it("a single event", () => {
    expect(draftFor(other, "single")).toEqual({ title: "Dentist", date: "2026-12-09", time: "09:00", who: "", repeat: "never", days: [], until: "" });
  });
});

describe("just this one", () => {
  it("a new time for one day leaves every other day alone, and keeps the length", () => {
    const next = applyEdit([other, swim], { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-15", time: "17:30" }))!;
    expect(next[0]).toBe(other);
    expect(next[1].repeat).toEqual({ days: [2], overrides: { "2026-12-15": { time: "17:30", endTime: "18:30" } } });
    expect(next[1]).toMatchObject({ title: "Swimming", time: "16:00", date: "2026-12-08" });
    expect(days(next)).toEqual(["2026-12-08 16:00", "2026-12-22 16:00", "2026-12-29 16:00", "2026-12-15 17:30"]);
  });

  it("moving one day to another date, renaming it, or making it all day", () => {
    const moved = applyEdit([swim], { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-17", title: "Swim gala", time: "" }))!;
    expect(moved[0].repeat!.overrides).toEqual({ "2026-12-15": { title: "Swim gala", date: "2026-12-17", allDay: true } });
    expect(days(moved)).toEqual(["2026-12-08 16:00", "2026-12-22 16:00", "2026-12-29 16:00", "2026-12-17 all day"]);
  });

  it("saving with nothing changed adds nothing, and taking a change back removes it", () => {
    expect(applyEdit([swim], { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-15" }))![0]).toEqual(swim);
    const changed = applyEdit([swim], { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-15", time: "17:30" }))!;
    expect(applyEdit(changed, { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-15" }))![0]).toEqual(swim);
  });

  it("removing one day skips it; the rest stay, and other events are untouched", () => {
    const next = applyDelete([other, swim], { id: "swim", scope: "this", date: "2026-12-15" })!;
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(other);
    expect(next[1].repeat).toEqual({ days: [2], exceptions: ["2026-12-15"] });
    expect(days(next)).toEqual(["2026-12-08 16:00", "2026-12-22 16:00", "2026-12-29 16:00"]);
  });
});

describe("all of them", () => {
  it("a new time, name and person change the series; skipped and changed days are kept", () => {
    const withDays = { ...swim, repeat: { days: [2], exceptions: ["2026-12-22"], overrides: { "2026-12-15": { time: "17:30" } } } };
    const next = applyEdit([withDays], { id: "swim", scope: "all", date: "2026-12-15" }, { ...draftFor(withDays, "all"), title: "Swim club", time: "16:30", who: "Maya" })![0];
    expect(next).toMatchObject({ id: "swim", title: "Swim club", time: "16:30", endTime: "17:30", child: "Maya", createdAt: 1, createdBy: "u1" });
    expect(next.repeat).toEqual({ days: [2], exceptions: ["2026-12-22"], overrides: { "2026-12-15": { time: "17:30" } } });
    expect(days([next])).toEqual(["2026-12-08 16:30", "2026-12-29 16:30", "2026-12-15 17:30"]);
  });

  it("changing the days or adding an end date", () => {
    const next = applyEdit([swim], { id: "swim", scope: "all" }, { ...draftFor(swim, "all"), days: [2, 4], until: "2026-12-17" })![0];
    expect(next.repeat).toEqual({ days: [2, 4], until: "2026-12-17" });
    expect(days([next])).toEqual(["2026-12-08 16:00", "2026-12-10 16:00", "2026-12-15 16:00", "2026-12-17 16:00"]);
  });

  it("Never turns it back into a single event on the chosen day", () => {
    const next = applyEdit([swim], { id: "swim", scope: "all" }, { ...draftFor(swim, "all"), repeat: "never" })![0];
    expect(next).not.toHaveProperty("repeat");
    expect(next).toMatchObject({ date: "2026-12-08", time: "16:00" });
  });

  it("removing all of them removes the one record and nothing else", () => {
    expect(applyDelete([other, swim], { id: "swim", scope: "all", date: "2026-12-15" })).toEqual([other]);
  });

  it("the school run keeps its skip-holidays choice unless she changes it", () => {
    const run: CalEvent = { id: "run", title: "School run", date: "2026-12-07", time: "08:15", source: "manual", allDay: false, repeat: { days: [1, 2, 3, 4, 5], skipSchoolHolidays: true } };
    expect(applyEdit([run], { id: "run", scope: "all" }, { ...draftFor(run, "all"), time: "08:00" })![0].repeat).toEqual({ days: [1, 2, 3, 4, 5], skipSchoolHolidays: true });
    expect(applyEdit([run], { id: "run", scope: "all" }, { ...draftFor(run, "all"), skipHolidays: false })![0].repeat).toEqual({ days: [1, 2, 3, 4, 5], skipSchoolHolidays: false });
  });
});

describe("single events, undo, and events that have gone", () => {
  it("a single event changes in place, and can be made to repeat", () => {
    const next = applyEdit([other], { id: "x", scope: "single" }, { ...draftFor(other, "single"), time: "10:00", date: "2026-12-10" })!;
    expect(next).toEqual([{ ...other, time: "10:00", date: "2026-12-10" }]);
    expect(applyEdit([other], { id: "x", scope: "single" }, { ...draftFor(other, "single"), repeat: "weekdays" })![0]).toMatchObject({ repeat: { days: [1, 2, 3, 4, 5] }, date: "2026-12-09" });
    expect(applyDelete([other, swim], { id: "x", scope: "single" })).toEqual([swim]);
  });

  it("nothing saved has an undefined field", () => {
    const all = [
      applyEdit([swim], { id: "swim", scope: "this", date: "2026-12-15" }, draft({ date: "2026-12-17", time: "" }))!,
      applyEdit([swim], { id: "swim", scope: "all" }, { ...draftFor(swim, "all"), time: "", who: "" })!,
      applyDelete([swim], { id: "swim", scope: "this", date: "2026-12-15" })!,
    ];
    for (const list of all) expect(JSON.parse(JSON.stringify(list))).toEqual(list);
  });

  it("an event that is no longer saved gives null (nothing is written)", () => {
    expect(applyEdit([other], { id: "gone", scope: "single" }, draft())).toBeNull();
    expect(applyDelete([other], { id: "gone", scope: "all" })).toBeNull();
  });

  it("undo puts the record back exactly, whether it was changed or removed", () => {
    const changed = applyDelete([other, swim], { id: "swim", scope: "this", date: "2026-12-15" })!;
    expect(putBack(changed, swim)).toEqual([other, swim]);
    expect(putBack(applyDelete([other, swim], { id: "swim", scope: "all" })!, swim)).toEqual([other, swim]);
  });
});
