// ─── Cleo v2 — Agent tool loop (Phase 2) ────────────────────────
// Turns Cleo from a single-shot chat responder into an executive assistant
// that can take real actions: add tasks, schedule events, complete tasks.
//
// Architecture: the loop runs CLIENT-side because the tools operate on the
// user's own data (Firestore via saveData/loadData + the in-app event bus).
// `api/claude.js` is a thin Anthropic proxy that now forwards `tools`. We POST
// the conversation + tool defs; if the model returns tool_use blocks we execute
// them locally, append tool_result, and loop until a final text answer.
//
// Safety: tools are additive and reversible (add a task/event, complete a task).
// Descriptions tell the model to act ONLY on an explicit request. Any failure
// falls back to plain chat in the orchestrator.

import { auth } from "./firebase";
import { AI } from "../config";
import { limitReached } from "./ai";
import { timeoutSignal } from "./timeout";
import { toolsForModel, TOOLS_VERSION, getTool } from "./cleo/tools";
import { runToolCall, type Untrusted } from "./cleo/pipeline";
import { newRun, getRun, saveRun, trace } from "./cleo/runs";
import type { AssistantRun, AgentTurnExtras } from "./cleo/types";

// search → choose → propose can take a few rounds; the cap keeps a confused
// loop from spending the household's AI allowance.
const MAX_ITERS = 8;

export interface AgentMessage {
  role: "user" | "assistant";
  content: unknown; // string, or an array of content blocks (tool_use / tool_result)
}

export interface AgentResult {
  text: string;
  actions: string[];   // human-readable summary of what Cleo did
  usedTools: boolean;
  extras?: AgentTurnExtras;  // choices, proposals and done actions for the cards
}

// ─── Tools ─────────────────────────────────────────────────────
// Tools, their rungs and execution live in the registry (./cleo/tools) and
// the pipeline (./cleo/pipeline): auto tools run here, propose/confirm tools
// become cards the person approves. Every call is traced on the run.
const TOOLS = toolsForModel();

async function startRun(uid: string, runId: string | undefined, goal: string, model: string): Promise<AssistantRun> {
  const existing = runId ? await getRun(uid, runId) : null;
  const run = existing || newRun(uid, goal, TOOLS_VERSION);
  run.versions.model = model;
  if (run.state === "awaiting_choice" || run.state === "completed") run.state = "working";
  return run;
}

function lastUserText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && typeof messages[i].content === "string") return messages[i].content as string;
  }
  return "";
}

// What this turn produced for the screen: the newest choice set, proposals
// and done actions created during the turn.
function turnExtras(run: AssistantRun, choicesBefore: number, proposalsBefore: number, doneBefore: number): AgentTurnExtras {
  return {
    runId: run.id,
    choices: run.choices.length > choicesBefore ? run.choices[run.choices.length - 1] : undefined,
    proposals: run.proposals.slice(proposalsBefore),
    done: run.done.slice(doneBefore),
  };
}

async function getIdToken(): Promise<string | null> {
  try {
    const user = auth.currentUser;
    return user ? await user.getIdToken() : null;
  } catch {
    return null;
  }
}

// ─── The agent loop ─────────────────────────────────────────────
// One loop for both transports. Each tool call goes through the pipeline
// (validate → rung → run now or propose). Returns text + what happened; on a
// non-OK response throws so the orchestrator can fall back to plain chat.
// One Anthropic content block (text, thinking, tool_use, server_tool_use, ...).
// Kept loose: blocks are replayed to the API verbatim, so unknown fields stay.
interface ContentBlock {
  type?: string;
  id?: string;
  name?: string;
  input?: unknown;
  text?: string;
  thinking?: string;
  signature?: string;
  citations?: unknown[];
  [key: string]: unknown;
}
type ToolUseBlock = ContentBlock & { type: "tool_use"; id: string; name: string };
interface ModelReply { content: ContentBlock[]; stopReason: string | null }
type ModelCall = (convo: AgentMessage[]) => Promise<ModelReply>;

// One step of a turn, for the chat's "what Cleo is doing" lines. A tool
// call fires "start" then "done". Only short facts leave here: the name, the
// input she asked for, the result's status, and for a change the one-line
// result (never what a read returned).
export interface AgentStep {
  id: string;
  tool: string;
  phase: "start" | "done";
  input?: Record<string, unknown>;
  status?: string;
  message?: string;      // a change that went through: its result line
  proposedTitle?: string; // a change waiting on a card: the card's title
}
export type OnStep = (step: AgentStep) => void;
// A screen's step handler must never break the turn.
const tell = (onStep: OnStep | undefined, step: AgentStep) => { try { onStep?.(step); } catch { /* display only */ } };

interface LoopParams { uid: string; messages: AgentMessage[]; model?: string; runId?: string; onStep?: OnStep }

async function agentLoop(params: LoopParams, callModel: ModelCall): Promise<AgentResult> {
  const convo: AgentMessage[] = params.messages.map((m) => ({ role: m.role, content: m.content }));
  // Anthropic requires the first message to be a user turn.
  while (convo.length && convo[0].role !== "user") convo.shift();
  const model = params.model || AI.SONNET;
  const run = await startRun(params.uid, params.runId, lastUserText(convo), model);
  const before = [run.choices.length, run.proposals.length, run.done.length] as const;
  const actions: string[] = [];
  let usedTools = false;
  const finish = async (text: string): Promise<AgentResult> => {
    if (usedTools) await saveRun(run);
    const extras = turnExtras(run, ...before);
    const hasCards = !!extras.choices || extras.proposals.length > 0 || extras.done.length > 0;
    return { text, actions, usedTools, ...(usedTools || hasCards ? { extras } : {}) };
  };

  for (let i = 0; i < MAX_ITERS; i++) {
    const t0 = Date.now();
    let reply: ModelReply;
    try { reply = await callModel(convo); }
    catch (e) { trace(run, { kind: "error", name: "model", note: (e as Error)?.message }); if (usedTools) await saveRun(run); throw e; }
    trace(run, { kind: "model", name: model, ms: Date.now() - t0, status: reply.stopReason || "" });
    const content = reply.content;
    // Record the assistant turn verbatim (text, thinking and tool_use blocks).
    convo.push({ role: "assistant", content });

    // A web search (run by Anthropic) can pause a long turn; sending the
    // conversation back as it is lets the model carry on.
    if (reply.stopReason === "pause_turn") continue;

    const toolUses = content.filter((b): b is ToolUseBlock => b?.type === "tool_use");
    if (reply.stopReason !== "tool_use" || toolUses.length === 0) {
      return finish(content.filter((b) => b?.type === "text").map((b) => b.text).join(""));
    }

    usedTools = true;
    run.state = "working";
    const toolResults = [];
    for (const tu of toolUses) {
      tell(params.onStep, { id: tu.id, tool: tu.name, phase: "start", input: (tu.input || {}) as Record<string, unknown> });
      const r = await runToolCall(run, params.uid, tu.name, tu.input || {}, { untrusted: untrustedIn(convo) });
      const proposalId = r.outcome.data?.proposalId;
      const proposed = typeof proposalId === "string" ? run.proposals.find(p => p.id === proposalId) : undefined;
      tell(params.onStep, {
        id: tu.id, tool: tu.name, phase: "done", status: r.outcome.status,
        ...(proposed ? { proposedTitle: proposed.title } : {}),
        ...(!proposed && r.outcome.status === "ok" && !getToolReadOnly(tu.name) ? { message: r.outcome.message } : {}),
      });
      if (!getToolReadOnly(tu.name)) actions.push(r.text);
      toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: r.text });
    }
    convo.push({ role: "user", content: toolResults });
  }

  // Ran out of iterations: say what happened rather than "done".
  return finish(actions.length
    ? "Here's where I got to. Tap a card below, or tell me what to change."
    : "I started on that but need a bit more detail to finish. Can you tell me the specifics?");
}

const getToolReadOnly = (name: string) => !!getTool(name)?.readOnly;

// Web results (from Anthropic's search) or a photo anywhere in the
// conversation make every change this turn a card she approves: text in a
// page or an image is never allowed to act on her behalf.
export function untrustedIn(convo: AgentMessage[]): Untrusted | undefined {
  let photo = false;
  for (const m of convo) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content as { type?: string }[]) {
      if (b?.type === "server_tool_use" || b?.type === "web_search_tool_result") return "web";
      if (b?.type === "image" || b?.type === "document") photo = true;
    }
  }
  return photo ? "photo" : undefined;
}

export async function runCleoAgent(params: {
  uid: string;
  system: string;
  messages: AgentMessage[];
  model?: string;
  runId?: string;
  onStep?: OnStep;
}): Promise<AgentResult> {
  const idToken = await getIdToken();
  if (!idToken) throw new Error("not authenticated");
  return agentLoop(params, async (convo) => {
    const res = await fetch("/api/claude", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({
        system: params.system,
        feature: "cleo_chat",
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        model: params.model || AI.SONNET,
        messages: convo,
        tools: TOOLS,
        web: true,
        max_tokens: 2000,
      }),
      signal: timeoutSignal(60_000),   // never leave Cleo "thinking" forever
    });
    if (res.status === 429) throw new Error(await limitReached(res));
    if (!res.ok) throw new Error(`agent_http_${res.status}`);
    const data = await res.json();
    // Server crisis backstop: the model wasn't called (see api/_lib/crisis.js).
    if (data?.crisis) throw new Error("crisis_detected");
    return { content: Array.isArray(data.content) ? data.content : [], stopReason: data.stop_reason || null };
  });
}

// One parsed SSE frame from Anthropic's streaming API (only the fields read here).
interface StreamEvent {
  type?: string;
  index: number;
  content_block?: ContentBlock;
  delta?: {
    type?: string; text?: string; partial_json?: string; thinking?: string;
    signature?: string; citation?: unknown; stop_reason?: string;
  };
}

// ─── Streaming variant ──────────────────────────────────────────
// One streamed call: parses Anthropic's SSE, fires onToken for each text delta,
// and reconstructs the full content blocks (incl. tool_use, whose JSON input
// arrives as partial deltas) so the loop can still detect + run tools.
async function streamClaude(params: {
  idToken: string; system: string; model: string; messages: AgentMessage[]; onToken: (t: string) => void; onStep?: OnStep;
}): Promise<ModelReply> {
  const res = await fetch("/api/claude", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.idToken}` },
    body: JSON.stringify({
      system: params.system, feature: "cleo_chat", model: params.model,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      messages: params.messages, tools: TOOLS, web: true, max_tokens: 2000, stream: true,
    }),
    signal: timeoutSignal(90_000),   // a stream cut off when the phone sleeps ends with Try again
  });
  if (res.status === 429) throw new Error(await limitReached(res));
  // Server crisis backstop answers with JSON instead of a stream.
  if (res.ok && res.headers?.get("content-type")?.includes("application/json")) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.crisis ? "crisis_detected" : "agent_stream_bad_response");
  }
  if (!res.ok || !res.body) throw new Error(`agent_stream_http_${res.status}`);

  const blocks: ContentBlock[] = [];
  const toolJson: Record<number, string> = {};
  let stopReason: string | null = null;

  // A web search runs on Anthropic's side: its start and its results arrive
  // as blocks in the stream.
  let searchId = "";
  const handle = (e: StreamEvent) => {
    if (e.type === "content_block_start") {
      const cb = e.content_block || {};
      if (cb.type === "server_tool_use") { searchId = String(cb.id || `search_${e.index}`); tell(params.onStep, { id: searchId, tool: String(cb.name || "web_search"), phase: "start" }); }
      else if (cb.type === "web_search_tool_result" && searchId) { tell(params.onStep, { id: searchId, tool: "web_search", phase: "done", status: "ok" }); searchId = ""; }
      // Thinking blocks (Haiku/Sonnet 5.5 think by default) must be replayed
      // unchanged, signature included, when we send tool results back; turning
      // them into empty text blocks made the follow-up request fail.
      if (cb.type === "tool_use" || cb.type === "server_tool_use") { blocks[e.index] = { type: cb.type, id: cb.id, name: cb.name, input: {} }; toolJson[e.index] = ""; }
      else if (cb.type === "text") blocks[e.index] = { type: "text", text: "" };
      else blocks[e.index] = { ...cb };
    } else if (e.type === "content_block_delta") {
      const d = e.delta || {};
      const b = blocks[e.index];
      if (d.type === "text_delta") { if (b) b.text = (b.text as string) + (d.text as string); params.onToken(d.text || ""); }
      else if (d.type === "input_json_delta") { toolJson[e.index] = (toolJson[e.index] || "") + (d.partial_json || ""); }
      else if (d.type === "thinking_delta" && b) { b.thinking = (b.thinking || "") + (d.thinking || ""); }
      else if (d.type === "signature_delta" && b) { b.signature = (b.signature || "") + (d.signature || ""); }
      // Web answers carry their sources; kept so the turn replays intact.
      else if (d.type === "citations_delta" && b && d.citation) { (b.citations ||= []).push(d.citation); }
    } else if (e.type === "content_block_stop") {
      const b = blocks[e.index];
      if (b?.type === "tool_use" || b?.type === "server_tool_use") { try { b.input = JSON.parse(toolJson[e.index] || "{}"); } catch { b.input = {}; } }
    } else if (e.type === "message_delta") {
      if (e.delta?.stop_reason) stopReason = e.delta.stop_reason;
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try { handle(JSON.parse(payload)); } catch { /* ignore partial frames */ }
    }
  }
  // An empty text block is rejected if replayed, so drop those.
  return { content: blocks.filter(b => b && !(b.type === "text" && !b.text)), stopReason };
}

export async function runCleoAgentStreaming(params: {
  uid: string; system: string; messages: AgentMessage[]; model?: string; onToken: (t: string) => void; runId?: string; onStep?: OnStep;
}): Promise<AgentResult> {
  const idToken = await getIdToken();
  if (!idToken) throw new Error("not authenticated");
  return agentLoop(params, (convo) => streamClaude({
    idToken, system: params.system, model: params.model || AI.SONNET, messages: convo, onToken: params.onToken, onStep: params.onStep,
  }));
}
