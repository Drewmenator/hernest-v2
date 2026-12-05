import { describe, it, expect } from "vitest";
import { renderCleoContext, focusFor, privacyFilter } from "./context";
import { PROFILE, FAMILY, BILLS, MEMORY, EVENTS, TASKS, TODAY } from "./evals/fixtures";

const data = {
  profile: PROFILE, family: FAMILY, synced: { events: EVENTS }, tasks: { tasks: TASKS }, bills: BILLS, memory: MEMORY,
  connections: { googleConnected: true, googleCanWrite: true },
};
const render = (focus: Parameters<typeof renderCleoContext>[1]["focus"], message = "find lunch") =>
  renderCleoContext(data, { today: TODAY, userId: "u1", message, focus });

describe("renderCleoContext: the one context Cleo gets", () => {
  it("always carries the core: people, week, tasks, bills, connections", () => {
    const t = render("general").text;
    expect(t).toContain("User: Jess (mom). Partner: Sam.");
    expect(t).toContain("Maya (7, 2nd grade, nut allergy; teacher Ms. Lee (ms.lee@school.example))");
    expect(t).toContain("Leo (4, preschool)");
    expect(t).toContain("Home area: Park Slope, Brooklyn.");
    expect(t).toContain("- 2026-12-07 13:00-13:30 Call with school (Ms. Lee)");
    expect(t).toContain("- 2026-12-12 all day Sam away");
    expect(t).toContain("Return library book to school (due 2026-12-07)");
    expect(t).toContain("Electric (ConEd) $142 due 2026-12-10, not marked paid");
    expect(t).not.toContain("Internet");
    expect(t).toContain("Google Calendar connected, Cleo can add events");
    expect(renderCleoContext({ ...data, adults: ["Sam"] }, { today: TODAY, userId: "u1", message: "", focus: "general" }).text)
      .toContain("In her HerNest household (Cleo can send them a request): Sam.");
    expect(renderCleoContext({ ...data, adults: [] }, { today: TODAY, userId: "u1", message: "", focus: "general" }).text)
      .toContain("can't send anyone a request");
  });

  it("memories: only active ones; health ones only for wellbeing", () => {
    const g = render("general").text;
    expect(g).toContain("Prefers quiet places for work lunches");
    expect(g).not.toContain("migraines");
    expect(g).not.toContain("Thursday pickup");          // waiting for her OK
    expect(render("wellbeing", "I'm exhausted").text).toContain("migraines");
  });

  it("body data is shown for wellbeing only", () => {
    const d = { ...data, wellness: ["slept 5.2h"] };
    expect(renderCleoContext(d, { today: TODAY, userId: "u1", message: "", focus: "general" }).text).not.toContain("slept");
    expect(renderCleoContext(d, { today: TODAY, userId: "u1", message: "", focus: "wellbeing" }).text).toContain("BODY (measured): slept 5.2h");
  });

  it("doesn't repeat an event seen in two calendars, and skips past ones", () => {
    const t = renderCleoContext({ ...data, calendar: { events: [EVENTS[0], { title: "Old", date: "2026-11-01" }] } },
      { today: TODAY, userId: "u1", message: "", focus: "general" }).text;
    expect(t.match(/Maya soccer/g)).toHaveLength(1);
    expect(t).not.toContain("Old");
  });

  it("handed-off tasks that aren't hers stay out", () => {
    const t = renderCleoContext({ ...data, tasks: { tasks: [...TASKS, { title: "Sam's errand", status: "pending", handoff: true, assigneeUid: "sam", createdBy: "u1", state: "accepted" }] } },
      { today: TODAY, userId: "u1", message: "", focus: "general" }).text;
    expect(t).not.toContain("Sam's errand");
  });

  it("an empty household still renders without crashing", () => {
    expect(renderCleoContext({ profile: {} }, { today: TODAY, userId: "u", message: "", focus: "general" }).text)
      .toBe("User: HerNest user.\nCALENDAR (next 10 days): nothing on it.");
  });

  it("focus: wellbeing, money, planning, general", () => {
    expect(focusFor("emotional_support", "cleo_chat")).toBe("wellbeing");
    expect(focusFor("unknown", "household_cfo")).toBe("money");
    expect(focusFor("household_summary", "cleo_chat")).toBe("planning");
    expect(focusFor("unknown", "cleo_chat")).toBe("general");
    expect(privacyFilter([{ kind: "health" }, { kind: "people" }], "general")).toEqual([{ kind: "people" }]);
  });
});

describe("renderCleoContext: repeating HerNest events", () => {
  const run = { id: "run", title: "School run", date: "2026-11-02", time: "08:15", source: "manual", repeat: { days: [1, 2, 3, 4, 5], exceptions: ["2026-12-08"] } };
  const text = renderCleoContext({ ...data, calendar: { events: [run, { id: "one", title: "Haircut", date: TODAY, time: "11:00" }] } }, { today: TODAY, userId: "u1", message: "", focus: "general" }).text;

  it("lists each day it falls on in the next 10 days, marked as repeating, and leaves out skipped days and weekends", () => {
    const lines = text.split("\n").filter(l => l.includes("School run"));
    expect(lines.map(l => l.slice(2, 12))).toEqual(["2026-12-04", "2026-12-07", "2026-12-09", "2026-12-10", "2026-12-11"]);   // Fri 4 Dec to Sun 13 Dec
    expect(lines[0]).toBe("- 2026-12-04 08:15 School run (repeats)");
    expect(text).toContain(`- ${TODAY} 11:00 Haircut`);
    expect(text).not.toContain("Haircut (repeats)");
  });
});
