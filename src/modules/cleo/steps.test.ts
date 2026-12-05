import { describe, it, expect } from "vitest";
import { applyStep, settleSteps, stepsSummary, resultLine, changedSomething, type ChatStep } from "./steps";

describe("Cleo's step lines", () => {
  it("shows a tool as running, then rewrites the same line when it ends", () => {
    let steps: ChatStep[] = [];
    steps = applyStep(steps, { id: "a", tool: "get_events", phase: "start" });
    expect(steps).toEqual([{ id: "a", tool: "get_events", label: "Checking your calendar…", state: "running" }]);
    steps = applyStep(steps, { id: "a", tool: "get_events", phase: "done", status: "ok" });
    expect(steps).toEqual([{ id: "a", tool: "get_events", label: "Checked your calendar", state: "done" }]);
  });

  it("uses the result line for a change that went through", () => {
    const steps = applyStep([], {
      id: "b", tool: "create_calendar_event", phase: "done", status: "ok",
      message: "Added to Google Calendar: Dentist, Thu 10 Dec, 3:00pm.",
    });
    expect(steps[0].label).toBe("Added to Google Calendar: Dentist, Thu 10 Dec, 3:00pm");
  });

  it("drops notes meant for the model from a result line", () => {
    expect(resultLine("Added task \"Call school\" and set a reminder for 3:00pm. Tell the user exactly when you'll remind them."))
      .toBe("Added task \"Call school\" and set a reminder for 3:00pm");
    expect(resultLine("Added task \"Buy milk\" — it's waiting for your confirmation in Plan.")).toBe("Added task \"Buy milk\"");
  });

  it("never shows what a read returned", () => {
    const steps = applyStep([], { id: "c", tool: "get_meal_plan", phase: "done", status: "ok", message: "Mon: pasta. Tue: soup." });
    expect(steps[0].label).toBe("Checked your meal plan");
  });

  it("marks a change that waits on a card", () => {
    const steps = applyStep([], { id: "d", tool: "create_calendar_event", phase: "done", status: "ok", proposedTitle: "Lunch at Maru · Fri 1:00pm" });
    expect(steps[0]).toMatchObject({ label: "Waiting for your OK: Lunch at Maru · Fri 1:00pm", state: "waiting" });
  });

  it("says plainly when a service can't be reached", () => {
    expect(applyStep([], { id: "e", tool: "get_events", phase: "done", status: "provider_unavailable" })[0])
      .toMatchObject({ label: "Couldn't reach your calendar", state: "failed" });
    expect(applyStep([], { id: "f", tool: "create_calendar_event", phase: "done", status: "authorization_expired" })[0])
      .toMatchObject({ label: "Couldn't get into your calendar", state: "failed" });
  });

  it("words a cancel differently from a move", () => {
    expect(applyStep([], { id: "g", tool: "change_calendar_event", phase: "start", input: { action: "cancel" } })[0].label).toBe("Cancelling that event…");
    expect(applyStep([], { id: "h", tool: "change_calendar_event", phase: "start", input: { action: "move" } })[0].label).toBe("Moving that event…");
  });

  it("has calm wording for a tool it doesn't know", () => {
    expect(applyStep([], { id: "i", tool: "something_new", phase: "start" })[0].label).toBe("Working on it…");
  });

  it("ignores a repeated start", () => {
    const one = applyStep([], { id: "a", tool: "web_search", phase: "start" });
    expect(applyStep(one, { id: "a", tool: "web_search", phase: "start" })).toHaveLength(1);
  });

  it("leaves nothing spinning once the turn is over", () => {
    const steps = settleSteps(applyStep([], { id: "a", tool: "web_search", phase: "start" }));
    expect(steps[0]).toMatchObject({ label: "Searched the web", state: "done" });
  });

  it("folds the steps into one line", () => {
    expect(stepsSummary([])).toBe("");
    const a: ChatStep = { id: "a", tool: "get_events", label: "Checked your calendar", state: "done" };
    const b: ChatStep = { id: "b", tool: "add_task", label: "Added task \"Buy milk\"", state: "done" };
    const c: ChatStep = { id: "c", tool: "search_places", label: "Couldn't reach place search", state: "failed" };
    expect(stepsSummary([a])).toBe("Checked your calendar");
    expect(stepsSummary([a, b])).toBe("Added task \"Buy milk\" and 1 more step");
    expect(stepsSummary([a, c, b])).toBe("Couldn't reach place search and 2 more steps");
  });

  it("knows when a turn already changed something", () => {
    const read = applyStep([], { id: "a", tool: "get_events", phase: "done", status: "ok" });
    expect(changedSomething(read)).toBe(false);
    expect(changedSomething(applyStep(read, { id: "b", tool: "add_task", phase: "done", status: "ok", message: "Added task \"Buy milk\"." }))).toBe(true);
    expect(changedSomething(applyStep(read, { id: "c", tool: "create_calendar_event", phase: "done", status: "ok", proposedTitle: "Lunch" }))).toBe(true);
    expect(changedSomething(applyStep(read, { id: "d", tool: "add_task", phase: "done", status: "validation_failed" }))).toBe(false);
  });

  it("never uses an em dash", () => {
    const all = ["get_events", "create_calendar_event", "change_calendar_event", "search_places", "present_choices", "get_meal_plan", "plan_meals", "add_to_grocery_list", "update_bill", "draft_message", "add_task", "complete_task", "web_search", "x"];
    const statuses = ["ok", "duplicate_detected", "no_results", "ambiguous_result", "calendar_conflict", "validation_failed", "offline_pending", "permission_required", "authorization_expired", "provider_unavailable"];
    for (const tool of all) {
      expect(applyStep([], { id: "1", tool, phase: "start" })[0].label).not.toContain("—");
      for (const status of statuses) expect(applyStep([], { id: "1", tool, phase: "done", status })[0].label).not.toContain("—");
    }
  });
});
