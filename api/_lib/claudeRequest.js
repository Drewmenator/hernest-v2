// ─── /api/claude request policy ────────────────────────────────────
// The server, not the client, decides which model runs, how many tokens it
// may produce, which tools it may call and how big a request may be. Before
// this, any signed-in user could pick any model (including the most expensive)
// and send arbitrary tools — an open proxy on our Anthropic bill.

// Current model IDs. Change here only; the client sends a tier, never an ID.
export const MODELS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
};

// Every feature the app uses, with its default tier and answer-length cap.
// effort: how much the model thinks first (Haiku/Sonnet 5.5 think by default).
// "low" keeps chat and extraction fast; "medium" for real reasoning.
export const FEATURES = {
  // attachments: she can show Cleo a photo (a school flyer, a letter).
  cleo_chat:         { tier: "sonnet", maxTokens: 2000, effort: "medium", attachments: true, webSearch: true },
  morning_briefing:  { tier: "sonnet", maxTokens: 2000, effort: "medium" },
  style_stylist:     { tier: "sonnet", maxTokens: 2000 },
  trip_planner:      { tier: "sonnet", maxTokens: 2000, effort: "medium" },
  household_cfo:     { tier: "sonnet", maxTokens: 2000, effort: "medium" },
  school_calendar:   { tier: "sonnet", maxTokens: 2000, attachments: true },
  meal_plan:         { tier: "haiku",  maxTokens: 2000 },
  wellness_coach:    { tier: "haiku",  maxTokens: 2000 },
  gift_advisor:      { tier: "haiku",  maxTokens: 1000 },
  gmail_extract:     { tier: "haiku",  maxTokens: 3000 },
  cleo_checkin:      { tier: "haiku",  maxTokens: 1000 },
  // Bills: read bills off screenshots (vision needs the stronger tier), and
  // turn a typed line like "daycare every other Friday" into bills.
  bill_scan:         { tier: "sonnet", maxTokens: 2000, attachments: true },
  bill_parse:        { tier: "haiku",  maxTokens: 1000 },
  // The Fridge Door: read one photo of family paper (a flyer, a slip, an
  // invite, a bill) into a fixed shape. The app files it; she approves.
  capture_read:      { tier: "sonnet", maxTokens: 2000, attachments: true },
};

// Tools the Cleo agent may call: the model-facing tools in the registry
// (src/core/cleo/tools/index.ts; src/core/cleo/registry.test.ts keeps the two
// in step). add_calendar_event stays allowed for one release so an app still
// running the old bundle keeps working. Only cleo_chat may send tools at all.
export const ALLOWED_TOOLS = [
  "add_task", "complete_task",
  "get_events", "create_calendar_event", "change_calendar_event",
  "search_places", "present_choices",
  "get_meal_plan", "plan_meals", "add_to_grocery_list",
  "update_bill", "draft_message",
  "add_calendar_event",
];

// Thinking counts against max_tokens, so the answer cap gets this headroom on
// top; otherwise a long think could cut the answer off mid-sentence.
export const THINKING_HEADROOM = 3000;
const EFFORTS = ["low", "medium", "high"];

// A JSON schema for a fixed answer shape (structured outputs). Root must be an
// object; kept small so it can't be used to smuggle a large prompt.
export const MAX_SCHEMA_CHARS = 20000;
function validSchema(schema) {
  return !!schema && typeof schema === "object" && !Array.isArray(schema)
    && schema.type === "object" && JSON.stringify(schema).length <= MAX_SCHEMA_CHARS;
}

// Text budget for system + messages, in characters (~15k tokens).
export const MAX_TEXT_CHARS = 60000;
// Base64 attachment budget (Vercel caps request bodies at 4.5 MB).
export const MAX_ATTACHMENT_CHARS = 4_000_000;
// Web search results come back encrypted and are replayed on later turns;
// they're large, so they get their own budget instead of the text one.
export const MAX_WEB_RESULT_CHARS = 800_000;
// Anthropic's hosted web search: a couple of searches per message at most
// ($10 per 1,000 searches, plus the result tokens).
export const WEB_SEARCH_MAX_USES = 2;
const WEB_BLOCK_TYPES = ["server_tool_use", "web_search_tool_result"];
const ATTACHMENT_TYPES = ["image", "document"];

// The client may ask for the cheaper or the stronger tier (the orchestrator
// routes light chat to haiku). Anything else, including a raw model ID such as
// an Opus one, falls back to the feature default.
export function resolveModel(feature, requested) {
  const r = String(requested || "").toLowerCase();
  const tier = r.includes("haiku") ? "haiku" : r.includes("sonnet") ? "sonnet" : FEATURES[feature].tier;
  return MODELS[tier];
}

function contentSize(content, allowAttachments) {
  if (typeof content === "string") return { text: content.length, attach: 0, web: 0 };
  if (!Array.isArray(content)) throw new Error("bad_content");
  let text = 0, attach = 0, web = 0;
  for (const b of content) {
    if (!b || typeof b !== "object") throw new Error("bad_content");
    if (ATTACHMENT_TYPES.includes(b.type)) {
      if (!allowAttachments) throw new Error("attachments_not_allowed");
      attach += String(b.source?.data || "").length;
    } else if (WEB_BLOCK_TYPES.includes(b.type)) {
      web += JSON.stringify(b).length;
    } else {
      // text, tool_use, tool_result: count their serialised size as text
      text += JSON.stringify(b).length;
    }
  }
  return { text, attach, web };
}

// Anthropic's server-side web search. Location is the time zone only (no
// city or coordinates leave the app this way).
export function webSearchTool(tz) {
  const zone = typeof tz === "string" && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(tz) ? tz : null;
  return {
    type: "web_search_20260209", name: "web_search", max_uses: WEB_SEARCH_MAX_USES,
    ...(zone ? { user_location: { type: "approximate", timezone: zone } } : {}),
  };
}

// Validates the client body and returns the upstream Anthropic body, or
// { error, status } for a client-safe rejection.
export function buildUpstreamBody(body) {
  const { prompt, system, feature, model, messages, tools, stream, max_tokens, schema, web, tz } = body || {};

  const spec = FEATURES[feature];
  if (!spec) return { error: "invalid_feature", status: 400 };
  if (!prompt && !messages) return { error: "missing_prompt", status: 400 };
  if (system !== undefined && typeof system !== "string") return { error: "bad_request", status: 400 };
  if (prompt !== undefined && typeof prompt !== "string") return { error: "bad_request", status: 400 };

  const msgs = messages ?? [{ role: "user", content: prompt }];
  if (!Array.isArray(msgs) || msgs.length === 0 || msgs.length > 60) return { error: "bad_request", status: 400 };

  let text = (system || "").length, attach = 0, webChars = 0;
  try {
    for (const m of msgs) {
      if (!m || (m.role !== "user" && m.role !== "assistant")) throw new Error("bad_role");
      const s = contentSize(m.content, !!spec.attachments);
      text += s.text; attach += s.attach; webChars += s.web;
    }
  } catch (e) {
    return { error: e.message === "attachments_not_allowed" ? "attachments_not_allowed" : "bad_request", status: 400 };
  }
  if (text > MAX_TEXT_CHARS || attach > MAX_ATTACHMENT_CHARS || webChars > MAX_WEB_RESULT_CHARS) return { error: "request_too_large", status: 413 };

  let safeTools;
  if (Array.isArray(tools) && tools.length) {
    if (feature !== "cleo_chat") return { error: "tools_not_allowed", status: 400 };
    if (!tools.every(t => t && ALLOWED_TOOLS.includes(t.name))) return { error: "tools_not_allowed", status: 400 };
    // Rebuild each tool so nothing beyond the expected fields is forwarded.
    safeTools = tools.map(t => ({ name: t.name, description: String(t.description || ""), input_schema: t.input_schema }));
    // Only clients that handle its blocks (and pause_turn) ask for web search.
    if (web === true && spec.webSearch) safeTools.push(webSearchTool(tz));
  }

  if (schema !== undefined && !validSchema(schema)) return { error: "bad_schema", status: 400 };
  if (schema && (safeTools || stream)) return { error: "bad_request", status: 400 };

  const requestedMax = Number(max_tokens) || spec.maxTokens;
  const effort = EFFORTS.includes(spec.effort) ? spec.effort : "low";
  return {
    upstream: {
      model: resolveModel(feature, model),
      max_tokens: Math.min(Math.max(requestedMax, 1), spec.maxTokens) + THINKING_HEADROOM,
      output_config: {
        effort,
        ...(schema ? { format: { type: "json_schema", schema } } : {}),
      },
      // Prompt-cache the system prompt: it carries the large household context
      // and is re-sent every turn (and every agent-loop iteration).
      system: system ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : undefined,
      messages: msgs,
      ...(safeTools ? { tools: safeTools } : {}),
      ...(stream ? { stream: true } : {}),
    },
  };
}
