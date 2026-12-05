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

  // Asks between the adults (partnerLoop.ts). u1 = Jess, sam = Sam, alex = another adult.
  const at = (day: number, hour = 9) => new Date(2026, 11, day, hour).getTime();
  const ask = (id: string, title: string, from: [string, string], to: [string, string], state: string, extra: Record<string, unknown> = {}) => ({
    id, title, status: state === "done" ? "completed" : "pending", state,
    createdBy: from[0], createdByName: from[1], assigneeUid: to[0], assigneeName: to[1], proposedAt: at(3), ...extra,
  });
  const JESS: [string, string] = ["u1", "Jess Rivera"], SAM: [string, string] = ["sam", "Sam Rivera"], ALEX: [string, string] = ["alex", "Alex Kim"];
  const withTasks = (tasks: unknown[], userId = "u1") =>
    renderCleoContext({ ...data, tasks: { tasks: [...TASKS, ...tasks] } }, { today: TODAY, userId, message: "", focus: "general" });

  it("tasks between other people stay out, wherever they stand", () => {
    const r = withTasks([
      ask("x1", "Sam's errand for Alex", SAM, ALEX, "accepted", { acceptedAt: at(3) }),
      ask("x2", "Alex's surprise for Jess", ALEX, SAM, "proposed", { handoffId: "h9", handoffTitle: "Jess's birthday", handoffLead: true, handoffNote: "don't tell her" }),
      ask("x3", "Sam's finished thing", ALEX, SAM, "done", { completedAt: at(4) }),
    ]);
    expect(r.text).not.toMatch(/errand|surprise|birthday|finished thing|don't tell/);
    expect(r.sections).not.toContain("asks");
  });

  it("what she asked someone is not listed as her own task, only as an ask with where it stands", () => {
    const t = withTasks([
      ask("a1", "Pick up the dry cleaning", JESS, SAM, "proposed", { dueDate: "2026-12-05" }),
      ask("a2", "Renew the car registration", JESS, SAM, "declined", { declinedAt: at(4), declineNote: "Away that week" }),
      ask("a3", "Call the plumber", JESS, SAM, "done", { completedAt: at(3, 15) }),
      ask("a4", "Old favour", JESS, SAM, "done", { completedAt: at(3) - 30 * 86_400_000 }),
    ]).text;
    expect(t).toContain("ASKS BETWEEN THE ADULTS");
    expect(t).toContain("- She asked Sam: Pick up the dry cleaning, for 2026-12-05. Status: waiting for Sam to answer.");
    expect(t).toContain(`- She asked Sam: Renew the car registration. Status: Sam can't do it ("Away that week"), so it's back with her.`);
    expect(t).toContain("- She asked Sam: Call the plumber. Status: done on 2026-12-03.");
    expect(t).not.toContain("Old favour");                       // finished over a week ago
    expect(t.split("\n").find(l => l.startsWith("TASKS"))).not.toContain("dry cleaning");
    expect(t).not.toContain("Rivera");                            // first names only
  });

  it("a hand-off is one line: how much is done, what is left, and her note", () => {
    const h = { handoffId: "h1", handoffTitle: "Leo's dentist" };
    const t = withTasks([
      ask("h1a", "Leo's dentist", JESS, SAM, "accepted", { ...h, handoffLead: true, handoffNote: "The forms are in the blue folder", dueDate: "2026-12-10", acceptedAt: at(3) }),
      ask("h1b", "Bring the insurance forms", JESS, SAM, "accepted", { ...h, dueDate: "2026-12-10", acceptedAt: at(3) }),
      ask("h1c", "Book the appointment", JESS, SAM, "done", { ...h, completedAt: at(4) }),
    ]).text;
    expect(t).toContain(`- She asked Sam: Leo's dentist (hand-off of 3 things; Sam has done: Book the appointment; still to do: Leo's dentist, Bring the insurance forms), for 2026-12-10. Status: Sam said yes and is on it. Her note: "The forms are in the blue folder"`);
    expect(t.match(/Bring the insurance forms/g)).toHaveLength(1);
  });

  it("what someone asked of her: open ones only, with their note; and the other side sees it as theirs", () => {
    const tasks = [
      ask("b1", "Book the sitter for the 12th", SAM, JESS, "proposed", { handoffId: "h2", handoffLead: true, handoffNote: "Ana said she is free", dueDate: "2026-12-12" }),
      ask("b2", "Sign the school form", SAM, JESS, "accepted", { acceptedAt: at(3), dueDate: "2026-12-07" }),
      ask("b3", "Already done for Sam", SAM, JESS, "done", { completedAt: at(4) }),
    ];
    const hers = withTasks(tasks).text;
    expect(hers).toContain(`- Sam asked her: Book the sitter for the 12th, for 2026-12-12. Status: waiting for her answer (she hasn't said yes or no). Sam's note: "Ana said she is free"`);
    expect(hers).toContain("- Sam asked her: Sign the school form, for 2026-12-07. Status: she said yes, it's hers to do.");
    expect(hers).not.toContain("Already done for Sam");
    const sams = withTasks(tasks, "sam").text;
    expect(sams).toContain("- She asked Jess: Book the sitter for the 12th");
    expect(withTasks(tasks, "alex").text).not.toMatch(/sitter|school form/);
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
