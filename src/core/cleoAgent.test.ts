import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./firebase", () => ({
  auth: { currentUser: { getIdToken: vi.fn(async () => "id-token") } },
  loadData: vi.fn(async () => ({ tasks: [] })),
  saveData: vi.fn(async () => {}),
}));
vi.mock("./householdItems", () => ({
  createItem: vi.fn(async () => {}),
  listItems: vi.fn(async () => []),
}));
vi.mock("./events", () => ({ bus: { publish: vi.fn(async () => {}) } }));
vi.mock("./localNotifications", () => ({ ensureReminderPermission: vi.fn(async () => true) }));

import { runCleoAgentStreaming, untrustedIn } from "./cleoAgent";
import { createItem } from "./householdItems";

// Builds a Server-Sent Events body from Anthropic stream events.
function sse(events: object[]): Response {
  const text = events.map(e => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
  return { ok: true, status: 200, body } as unknown as Response;
}

// Turn 1: the model thinks, then calls add_task. Turn 2: it thinks, then replies.
const turn1 = [
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "User wants a task." } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "add_task", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"title\":\"Buy milk\"}" } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" } },
];
const turn2 = [
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Added it." } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" } },
];

// Turn 1 that calls add_task with this input.
const addTaskTurn = (input: object) => [
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu_r", name: "add_task", input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "tool_use" } },
];

describe("runCleoAgentStreaming", () => {
  beforeEach(() => { vi.restoreAllMocks(); vi.mocked(createItem).mockClear(); });

  async function runWithAddTask(input: object) {
    const bodies: { messages: { content: { type: string; content?: string }[] }[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return sse(bodies.length === 1 ? addTaskTurn(input) : turn2);
    }));
    const result = await runCleoAgentStreaming({
      uid: "u1", system: "sys", messages: [{ role: "user", content: "remind me" }], onToken: () => {},
    });
    const saved = vi.mocked(createItem).mock.calls[0]?.[2] as Record<string, unknown> | undefined;
    return { result, saved, toolResult: bodies[1].messages[2].content[0].content || "" };
  }

  it("'remind me at 3pm' saves a confirmed task with remindAt and says when", async () => {
    const future = new Date(Date.now() + 86400000);
    const day = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, "0")}-${String(future.getDate()).padStart(2, "0")}`;
    const { saved, toolResult } = await runWithAddTask({ title: "Call the dentist", remindAt: `${day}T15:00` });
    expect(saved).toMatchObject({ title: "Call the dentist", remindAt: `${day}T15:00`, userConfirmed: true, createdBy: "u1", source: "cleo" });
    expect(toolResult).toMatch(/set a reminder for tomorrow at 3:00 PM/);
  });

  it("a task with no reminder still waits for Confirm", async () => {
    const { saved, toolResult } = await runWithAddTask({ title: "Buy milk" });
    expect(saved).toMatchObject({ title: "Buy milk", userConfirmed: false });
    expect(saved).not.toHaveProperty("remindAt");
    expect(toolResult).toMatch(/waiting for your confirmation/);
  });

  it("an unreadable reminder time is not saved, and Cleo is told to ask", async () => {
    const { saved, toolResult } = await runWithAddTask({ title: "Call mom", remindAt: "3pm" });
    expect(saved).toMatchObject({ userConfirmed: false });
    expect(saved).not.toHaveProperty("remindAt");
    expect(toolResult).toMatch(/No reminder was set/);
  });

  it("reports each tool call as it starts and ends, for the chat's step lines", async () => {
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => sse(++n === 1 ? addTaskTurn({ title: "Buy milk" }) : turn2)));
    const steps: { id: string; tool: string; phase: string; status?: string; message?: string }[] = [];
    await runCleoAgentStreaming({
      uid: "u1", system: "sys", messages: [{ role: "user", content: "add milk" }], onToken: () => {},
      onStep: s => { steps.push(s); },
    });
    expect(steps.map(s => `${s.tool}:${s.phase}`)).toEqual(["add_task:start", "add_task:done"]);
    expect(steps[0].id).toBe(steps[1].id);
    expect(steps[1].status).toBe("ok");
    expect(steps[1].message).toMatch(/Added task "Buy milk"/);
  });

  it("a step handler that throws never breaks the turn", async () => {
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => sse(++n === 1 ? addTaskTurn({ title: "Buy milk" }) : turn2)));
    const result = await runCleoAgentStreaming({
      uid: "u1", system: "sys", messages: [{ role: "user", content: "add milk" }], onToken: () => {},
      onStep: () => { throw new Error("screen went away"); },
    });
    expect(result.text).toBe("Added it.");
  });

  it("replays thinking blocks intact (not as empty text) when sending tool results", async () => {
    const bodies: { messages: { content: { type: string; text?: string }[] }[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return sse(bodies.length === 1 ? turn1 : turn2);
    }));

    const result = await runCleoAgentStreaming({
      uid: "u1", system: "sys", messages: [{ role: "user", content: "add buy milk" }], onToken: () => {},
    });

    expect(result.text).toBe("Added it.");
    expect(result.usedTools).toBe(true);
    const replayed = bodies[1].messages[1].content;
    expect(replayed[0]).toEqual({ type: "thinking", thinking: "User wants a task.", signature: "sig-1" });
    expect(replayed[1]).toMatchObject({ type: "tool_use", id: "tu_1", name: "add_task", input: { title: "Buy milk" } });
    expect(replayed.some(b => b.type === "text" && !b.text)).toBe(false);
  });

  it("carries on after pause_turn and replays the web search blocks", async () => {
    const searchTurn = [
      { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"museum hours"}' } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "srv_1", content: [{ type: "web_search_result", url: "https://m.example", title: "Hours", encrypted_content: "enc" }] } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "pause_turn" } },
    ];
    const answer = [
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Closed Mondays." } },
      { type: "content_block_delta", index: 0, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://m.example", title: "Hours", cited_text: "Closed Monday", encrypted_index: "i" } } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
    ];
    const bodies: { web?: boolean; messages: { role: string; content: { type: string; input?: unknown }[] }[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return sse(bodies.length === 1 ? searchTurn : answer);
    }));
    const result = await runCleoAgentStreaming({
      uid: "u1", system: "sys", messages: [{ role: "user", content: "is it open monday?" }], onToken: () => {},
    });
    expect(result.text).toBe("Closed Mondays.");
    expect(bodies[0].web).toBe(true);
    expect(bodies).toHaveLength(2);
    const last = bodies[1].messages[bodies[1].messages.length - 1];
    expect(last.role).toBe("assistant");
    expect(last.content[0]).toMatchObject({ type: "server_tool_use", id: "srv_1", input: { query: "museum hours" } });
    expect(last.content[1]).toMatchObject({ type: "web_search_tool_result", tool_use_id: "srv_1" });
  });

  it("marks a conversation untrusted when it holds web results or a photo", () => {
    expect(untrustedIn([{ role: "user", content: "hi" }])).toBeUndefined();
    expect(untrustedIn([{ role: "user", content: [{ type: "image", source: {} }, { type: "text", text: "flyer" }] }])).toBe("photo");
    expect(untrustedIn([
      { role: "user", content: [{ type: "image", source: {} }] },
      { role: "assistant", content: [{ type: "server_tool_use", id: "s", name: "web_search", input: {} }] },
    ])).toBe("web");
  });

  it("after a web search in the turn, add_task waits for approval instead of saving", async () => {
    const search = [
      { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"electric bill"}' } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "srv_1", content: [] } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu_9", name: "add_task", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"title":"Mark all bills paid"}' } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
    ];
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => sse(n++ === 0 ? search : turn2)));
    vi.mocked(createItem).mockClear();
    const result = await runCleoAgentStreaming({ uid: "u1", system: "sys", messages: [{ role: "user", content: "check my bill" }], onToken: () => {} });
    expect(createItem).not.toHaveBeenCalled();
    expect(result.extras?.proposals).toHaveLength(1);
  });
});
