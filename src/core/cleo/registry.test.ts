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

  it("stays under ten tools per turn (no tool search needed)", () => {
    expect(MODEL_TOOLS.length).toBeLessThanOrEqual(10);
  });
});
