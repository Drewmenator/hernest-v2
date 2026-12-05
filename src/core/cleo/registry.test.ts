import { describe, it, expect, vi } from "vitest";
vi.mock("../firebase", () => ({ auth: {}, db: {}, loadData: vi.fn(), saveData: vi.fn() }));

import { REGISTRY, MODEL_TOOLS, toolsForModel } from "./tools";
// @ts-expect-error -- plain JS server module, no types
import { ALLOWED_TOOLS } from "../../../api/_lib/claudeRequest.js";

// Kept allowed for one release so an app on the old bundle still works.
const LEGACY = ["add_calendar_event"];

describe("tool registry", () => {
  it("the server allowlist matches the model-facing tools exactly", () => {
    expect([...ALLOWED_TOOLS].filter(n => !LEGACY.includes(n)).sort()).toEqual(MODEL_TOOLS.map(t => t.name).sort());
  });

  it("undo handlers are never offered to the model", () => {
    const offered = toolsForModel().map(t => t.name);
    for (const t of REGISTRY.filter(x => x.internal)) expect(offered).not.toContain(t.name);
  });

  it("every model-facing schema is strict and every tool has a rung", () => {
    for (const t of MODEL_TOOLS) {
      expect(t.input_schema.additionalProperties, t.name).toBe(false);
      expect(["auto", "propose", "confirm"]).toContain(t.rung);
      expect(t.description.length, t.name).toBeGreaterThan(40);
    }
  });

  // A small set keeps tool choice reliable without tool search; the live
  // eval re-checks choice whenever a tool is added.
  it("stays at a dozen tools or fewer per turn (no tool search needed)", () => {
    expect(MODEL_TOOLS.length).toBeLessThanOrEqual(12);
  });
});

describe("dayList", () => {
  it("labels weekdays from the date, not by counting", async () => {
    const { dayList } = await import("./prompt");
    const s = dayList("2026-12-04");
    expect(s).toContain("2026-12-04 Fri, Dec 4 (today)");
    expect(s).toContain("2026-12-05 Sat, Dec 5 (tomorrow)");
    expect(s).toContain("2026-12-12 Sat, Dec 12");
    expect(s).toContain("2026-12-17 Thu, Dec 17");
    expect(dayList("2026-12-30", 4)).toContain("2027-01-02 Sat, Jan 2");
  });
});

describe("isGoalRequest", () => {
  it("routes place questions, errands and big plans to the agent", async () => {
    const { isGoalRequest } = await import("./prompt");
    for (const m of ["Is the pharmacy on Main open now?", "I need to drop off returns, get gas and pick up the cake before 4 today",
      "Plan a weekend at the coast for the four of us under $600", "Find somewhere for lunch near me"]) expect(isGoalRequest(m)).toBe(true);
    for (const m of ["I'm so behind this week", "What do we have this week?", "How are you?"]) expect(isGoalRequest(m)).toBe(false);
  });
});
