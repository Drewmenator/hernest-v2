import { describe, it, expect, vi } from "vitest";

// aiOrchestrator pulls in the whole intelligence stack at module level —
// stub the heavy chains; we're testing the pure local intent classifier.
vi.mock("./ai", () => ({ ai: vi.fn(), aiJSON: vi.fn() }));
vi.mock("./cleoAgent", () => ({ runCleoAgent: vi.fn(), runCleoAgentStreaming: vi.fn() }));
vi.mock("./contextBuilder", () => ({ buildAppContext: vi.fn(), buildBriefingPrompt: vi.fn() }));
vi.mock("./household/householdSnapshot", () => ({ buildHouseholdSnapshot: vi.fn() }));
vi.mock("./events", () => ({ bus: { publish: vi.fn(), subscribe: vi.fn() } }));
vi.mock("./household/householdStateEngine", () => ({ computeHouseholdState: vi.fn(), buildStatePromptAddendum: vi.fn() }));
vi.mock("./household/responseValidator", () => ({ validateResponse: vi.fn() }));
vi.mock("./contextRetrieval", () => ({ invalidateCache: vi.fn(), loadModule: vi.fn() }));
vi.mock("./cleo/contextGateway", () => ({ getCleoContext: vi.fn(async () => ({ text: "", sections: [], focus: "general", memoriesUsed: 0, state: null, stateAddendum: "", assumptions: [] })) }));
vi.mock("./store", () => ({ useStore: { getState: vi.fn(() => ({})) } }));
vi.mock("./identity", () => ({ getHouseholdId: vi.fn(() => null) }));
vi.mock("./firebase", () => ({ loadData: vi.fn(), saveData: vi.fn(), db: {}, auth: {} }));
vi.mock("./memoryServiceV2", () => ({ buildMemoryContextV2: vi.fn(), proposeMemory: vi.fn(), extractMemoryCandidates: vi.fn(async () => []) }));

import { classifyIntentLocally, buildSystemPrompt, orchestrate } from "./aiOrchestrator";
import { ai } from "./ai";
import { validateResponse } from "./household/responseValidator";
import type { Mock } from "vitest";

describe("classifyIntentLocally — the router that decides which brain answers", () => {
  it("routes clearly financial questions to the CFO", () => {
    const r = classifyIntentLocally("can we afford the car payment this month with our budget?", "cleo");
    expect(r?.intent).toBe("financial_analysis");
    expect(r?.feature).toBe("household_cfo");
    expect(r?.financialDataRequired).toBe(true);
  });

  it("one financial keyword from the finances screen is enough", () => {
    const r = classifyIntentLocally("what about the budget?", "finances");
    expect(r?.intent).toBe("financial_analysis");
  });

  it("routes emotional messages to warm chat with full context", () => {
    const r = classifyIntentLocally("I'm so overwhelmed and exhausted today", "cleo");
    expect(r?.intent).toBe("emotional_support");
    expect(r?.emotionalWeight).toBe("high");
    expect(r?.decisionRequired).toBe(false);
  });

  it("detects task creation", () => {
    const r = classifyIntentLocally("remind me to sign the permission slip tomorrow", "cleo");
    expect(r?.intent).toBe("task_creation");
  });

  it("wellness screen context biases to the wellness coach", () => {
    const r = classifyIntentLocally("how am I doing?", "wellness");
    expect(r?.intent).toBe("wellness_check");
  });

  it("returns null for ambiguous messages (falls through to AI classification)", () => {
    const r = classifyIntentLocally("hello there", "cleo");
    expect(r).toBeNull();
  });
});


describe("buildSystemPrompt — intent addenda now live (ported from CleoScreen's dead prompt)", () => {
  const base = { requiredModules: [], emotionalWeight: "low" as const, decisionRequired: false, financialDataRequired: false, needsFullContext: false };

  it("financial analysis instructs the educational-guidance disclaimer", () => {
    const p = buildSystemPrompt({ ...base, intent: "financial_analysis", feature: "household_cfo" } as any);
    expect(p).toContain("Educational guidance, not financial advice");
  });

  it("task creation instructs TASKS_JSON and forbids claiming completion", () => {
    const p = buildSystemPrompt({ ...base, intent: "task_creation", feature: "task_extraction" } as any);
    expect(p).toContain("TASKS_JSON");
    expect(p).toContain("never claim they were added");
  });

  it("plain chat gets neither addendum", () => {
    const p = buildSystemPrompt({ ...base, intent: "unknown", feature: "cleo_chat" } as any);
    expect(p).not.toContain("TASKS_JSON");
    expect(p).not.toContain("not financial advice");
  });
});

describe("orchestrate — streamed responses are validated (previously skipped)", () => {
  it("runs validateResponse on the streaming path and returns its text", async () => {
    (ai as Mock).mockResolvedValue({ text: "raw model text" });
    (validateResponse as Mock).mockReturnValue({
      valid: true, text: "VALIDATED TEXT", warnings: [], repaired: false,
      confidenceNormalized: false, lengthAdjusted: false,
    });
    const res = await orchestrate({
      userId: "u1",
      profile: { name: "Test" },
      sourceModule: "cleo",
      userMessage: "hello there, just checking in on things today okay",
      conversationHistory: [],
      options: { onToken: () => {} },
    });
    expect(validateResponse).toHaveBeenCalled();
    expect(res.text).toBe("VALIDATED TEXT");
  });
});

describe("orchestrate: crisis check (Cleo tab, every Ask Cleo prefill)", () => {
  it("answers distress language with the helplines and never calls the AI", async () => {
    const { runCleoAgent, runCleoAgentStreaming } = await import("./cleoAgent");
    const { askCleo, askCleoStreaming } = await import("./aiOrchestrator");
    const { crisisResponse } = await import("./crisis");
    for (const m of [ai, runCleoAgent, runCleoAgentStreaming]) (m as Mock).mockClear();
    const a = await askCleo("u1", {}, "I don't want to wake up tomorrow");
    const b = await askCleoStreaming("u1", {}, "thinking about self-harm again", [], () => {});
    for (const text of [a, b]) {
      expect(text).toBe(crisisResponse());
      expect(text).toContain("988");
    }
    expect(ai).not.toHaveBeenCalled();
    expect(runCleoAgent).not.toHaveBeenCalled();
    expect(runCleoAgentStreaming).not.toHaveBeenCalled();
  });

  it("server backstop on the single-shot path shows the helplines too", async () => {
    const { crisisResponse } = await import("./crisis");
    (ai as Mock).mockResolvedValue({ text: "", error: "x", code: "crisis_detected" });
    const res = await orchestrate({ userId: "u1", profile: {}, sourceModule: "finances", userMessage: "what about the budget?", options: {} });
    expect(res.text).toBe(crisisResponse());
  });
});

describe("Cleo stays grounded and acts through her tools", () => {
  it("'remind me to pay the water bill' is a task, not a money question", () => {
    const r = classifyIntentLocally("remind me to pay the water bill on friday", "cleo");
    expect(r?.intent).toBe("task_creation");
  });

  it("every prompt says: only facts from her data, no claims without a tool, no filler advice", () => {
    for (const feature of ["cleo_chat", "household_cfo", "wellness_coach"]) {
      const p = buildSystemPrompt({ intent: "unknown", feature } as unknown as Parameters<typeof buildSystemPrompt>[0]);
      expect(p).toMatch(/If it isn't there, say you don't have that yet/);
      expect(p).toMatch(/only by calling a tool/);
      expect(p).toMatch(/never say you added, scheduled, completed or will remind/);
      expect(p).toMatch(/generic parenting or self-care advice/);
    }
  });

  it("with tools, task requests don't ask for TASKS_JSON", () => {
    const p = buildSystemPrompt({ intent: "task_creation", feature: "task_extraction" } as unknown as Parameters<typeof buildSystemPrompt>[0], { agent: true });
    expect(p).not.toContain("TASKS_JSON");
  });

  it("task requests go to the tool loop, so reminders are really set", async () => {
    const { runCleoAgent } = await import("./cleoAgent");
    (runCleoAgent as Mock).mockReset().mockResolvedValue({ text: "I'll remind you at 3:00 PM.", actions: [], usedTools: true });
    (validateResponse as Mock).mockImplementation(({ rawText }: { rawText: string }) => ({
      valid: true, text: rawText, warnings: [], repaired: false, confidenceNormalized: false, lengthAdjusted: false,
    }));
    const res = await orchestrate({
      userId: "u1", profile: { name: "Test" }, sourceModule: "cleo",
      userMessage: "remind me at 3pm to call the dentist", conversationHistory: [], options: {},
    });
    expect(runCleoAgent).toHaveBeenCalledTimes(1);
    const { system } = (runCleoAgent as Mock).mock.calls[0][0];
    expect(system).not.toContain("TASKS_JSON");
    expect(system).toContain("remindAt");
    expect(res.text).toContain("3:00 PM");
  });
});
