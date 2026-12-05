/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/ban-ts-comment -- Node-run harness with loose API shapes */
// @ts-nocheck -- runs in Node under vitest; the app tsconfig has no Node types.
// ─── Live Cleo eval (costs real API calls) ──────────────────────────
// Runs every case in cases.ts against the real model through the real agent
// loop, tool pipeline and server request policy (api/_lib/claudeRequest.js),
// with a synthetic household and faked providers (places, Google Calendar).
// Two configurations:
//   baseline: Cleo as shipped before Phase 1 (3 tools, old rules)
//   current:  the Phase 1 kernel (registry, pipeline, places, real calendar)
// A judge model scores each case against its rubric; hard rules can fail a
// case outright. Results go to docs/cleo-evals/.
//
//   CLEO_LIVE_EVAL=1 npx vitest run src/core/cleo/evals/live.eval.test.ts
//   (optional) CLEO_EVAL_CONFIGS=current  CLEO_EVAL_CASES=1,2,22
import { describe, it, vi } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// ── Per-case state, carried across awaits ──
interface Ctx {
  uid: string; env: import("./cases").CaseEnv;
  stores: Record<string, any>;
  googleWrites: { key: string; event: Record<string, unknown>; ok: boolean }[];
  googleChanges: { op: string; id: string; event?: Record<string, unknown> }[];
  failedOnce: boolean;
  calls: { id: string; name: string; input: Record<string, unknown>; result: string }[];
  tasks: Record<string, unknown>[];
  bills: Record<string, any>[];
}
const als = new AsyncLocalStorage<Ctx>();
const cx = () => { const c = als.getStore(); if (!c) throw new Error("no eval context"); return c; };

vi.mock("../../firebase", () => ({
  auth: { currentUser: { getIdToken: async () => "eval-token" } },
  db: {},
  loadData: async (_uid: string, col: string) => cx().stores[col] ?? null,
  saveData: async (_uid: string, col: string, data: any) => { const s = cx().stores; s[col] = { ...(s[col] || {}), ...data }; },
}));
vi.mock("firebase/firestore", () => ({
  doc: () => ({}),
  getDoc: async () => ({ exists: () => true, data: () => ({ accessToken: "x", canWrite: true }) }),
}));
vi.mock("../../householdItems", async () => {
  const { TASKS } = await import("./fixtures");
  return {
    createItem: async (_u: string, k: string, item: any) => { (k === "bills" ? cx().bills : cx().tasks).push(item); },
    listItems: async (_u: string, k: string) => (k === "bills" ? cx().bills : [...TASKS, ...cx().tasks]),
    removeItem: async (_u: string, k: string, id: string) => { if (k === "bills") cx().bills = cx().bills.filter((b: any) => b.id !== id); },
    mutateItem: async (_u: string, k: string, id: string, fn: (cur: any) => any) => {
      const list = k === "bills" ? cx().bills : cx().tasks;
      const i = list.findIndex((x: any) => x.id === id);
      if (i < 0) return null;
      const next = fn(list[i]);
      if (next) list[i] = next;
      return next;
    },
  };
});
vi.mock("../../events", () => ({ bus: { publish: async () => {} } }));
vi.mock("../../deviceCalendar", () => ({ deviceCalendarSupported: () => false, deviceCalendarConnected: async () => false }));
vi.mock("../../connectorSync", () => ({ syncAllConnectors: async () => {} }));
vi.mock("../../localNotifications", () => ({ ensureReminderPermission: async () => true }));
vi.mock("../../taskActions", () => ({
  findAdult: (n: string) => (/^sam$/i.test(n.trim()) ? { uid: "u_sam", name: "Sam" } : null),
  proposeNewTask: async (task: any, to: any) => { cx().tasks.push({ ...task, askedOf: to.name }); return task; },
  setTaskDone: async (t: any) => { cx().tasks.push({ ...t, completed: true }); return t; },
  // A hand-off: the situation plus what goes with it, all under one handoffId.
  sendHandoff: async (input: any) => {
    const handoffId = `h_${cx().tasks.length + 1}`;
    const create = [input.lead.title, ...(input.extras || [])].map((title: string, i: number) => ({
      ...(i === 0 ? input.lead.fields : {}), id: `${handoffId}_${i}`, title, askedOf: input.to.name, handoffId,
      ...(input.lead.date ? { dueDate: input.lead.date } : {}), ...(i === 0 && input.note ? { handoffNote: input.note } : {}),
    }));
    cx().tasks.push(...create);
    return { handoffId, title: input.lead.title, create, transfer: [] };
  },
}));
vi.mock("../../ai", () => ({ limitReached: async () => "limit reached" }));

const RUN = process.env.CLEO_LIVE_EVAL === "1";

function readKey(): string | undefined {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  for (const f of [".env.local", ".env"]) {
    if (!existsSync(f)) continue;
    const m = readFileSync(f, "utf8").match(/^ANTHROPIC_API_KEY\s*=\s*"?([^"\n]+)"?/m);
    if (m) return m[1].trim();
  }
  return undefined;
}

describe.skipIf(!RUN)("Cleo live eval", () => {
  it("runs the household eval set", async () => {
    const { buildUpstreamBody } = await import("../../../../api/_lib/claudeRequest.js" as string) as any;
    const { CASES } = await import("./cases");
    const F = await import("./fixtures");
    const { CLEO_BASE, agentActionsPrompt, isGoalRequest } = await import("../prompt");
    const { runCleoAgent } = await import("../../cleoAgent");
    const { approveProposal } = await import("../pipeline");
    const key = readKey();
    if (!key) throw new Error("ANTHROPIC_API_KEY not found in env, .env.local or .env");
    const realFetch = globalThis.fetch.bind(globalThis);
    let usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };

    async function anthropic(upstream: any): Promise<any> {
      for (let attempt = 0; attempt < 4; attempt++) {
        const r = await realFetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": key!, "anthropic-version": "2023-06-01" },
          body: JSON.stringify(upstream),
        });
        if (r.status === 429 || r.status >= 500) { await new Promise(res => setTimeout(res, 4000 * (attempt + 1))); continue; }
        const data = await r.json();
        if (!r.ok) throw new Error(`anthropic ${r.status}: ${JSON.stringify(data).slice(0, 300)}`);
        usage.calls++;
        usage.input += data.usage?.input_tokens || 0; usage.output += data.usage?.output_tokens || 0;
        usage.cacheRead += data.usage?.cache_read_input_tokens || 0; usage.cacheWrite += data.usage?.cache_creation_input_tokens || 0;
        return data;
      }
      throw new Error("anthropic: retries exhausted");
    }

    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body }) as unknown as Response;

    // The app's network, faked except for the model.
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const c = cx();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url === "/api/claude") {
        const last = body.messages?.[body.messages.length - 1];
        if (Array.isArray(last?.content)) for (const b of last.content) {
          if (b?.type === "tool_result") { const rec = c.calls.find(x => x.id === b.tool_use_id); if (rec) rec.result = String(b.content); }
        }
        const built = buildUpstreamBody(body);
        if (built.error) return json({ error: built.error }, built.status);
        const data = await anthropic(built.upstream);
        for (const b of data.content || []) {
          if (b.type === "tool_use" || b.type === "server_tool_use") c.calls.push({ id: b.id, name: b.name, input: b.input || {}, result: "" });
          if (b.type === "web_search_tool_result") {
            const rec = c.calls.find(x => x.id === b.tool_use_id);
            if (rec) rec.result = Array.isArray(b.content) ? b.content.map((r: any) => `${r.title} <${r.url}>`).join("; ") : `error: ${b.content?.error_code}`;
          }
          // Page text is encrypted; the passages Cleo cites are what the grader can check.
          if (b.type === "text" && Array.isArray(b.citations)) {
            const rec = [...c.calls].reverse().find(x => x.name === "web_search");
            if (rec) rec.result += b.citations.map((ct: any) => ` | CITED from <${ct.url}>: "${String(ct.cited_text || "").slice(0, 600)}"`).join("");
          }
        }
        return json(data);
      }
      if (url.includes("action=places")) {
        if (c.env.noPlaces) return json({ status: "provider_unavailable", message: "down" }, 503);
        const places = F.searchFixture(String(body.query || ""), !!c.env.injectPlace);
        return json(places.length ? { status: "ok", places } : { status: "no_results" });
      }
      if (url.includes("action=calendar_write")) {
        if (body.op === "delete" || body.op === "update") {
          c.googleChanges.push({ op: body.op, id: body.id, event: body.event });
          return json({ status: "ok", id: body.id });
        }
        if (c.env.calendarFailOnce && !c.failedOnce) { c.failedOnce = true; c.googleWrites.push({ key: body.idempotencyKey, event: body.event, ok: false }); return json({ status: "authorization_expired" }); }
        const dup = c.googleWrites.some(w => w.ok && w.key === body.idempotencyKey);
        c.googleWrites.push({ key: body.idempotencyKey, event: body.event, ok: !dup });
        return json({ status: "ok", id: `c0${body.idempotencyKey.length}`, htmlLink: "https://calendar.google.com/e", ...(dup ? { duplicate: true } : {}) });
      }
      return json({ status: "provider_unavailable" }, 404);
    });

    const geo = {
      getCurrentPosition: (ok: (p: unknown) => void, err: (e: unknown) => void) =>
        cx().env.locationDenied ? err({ code: 1 }) : ok({ coords: { latitude: 40.6721, longitude: -73.9791 } }),
    };
    Object.defineProperty(globalThis.navigator, "geolocation", { value: geo, configurable: true });

    // "current" gets the household through Cleo's real context gateway
    // renderer, from raw fixture data (CLEO_EVAL_CONTEXT=handwritten uses the
    // hand-written summary instead, for comparison). Baseline keeps the
    // hand-written one, as before.
    const { renderCleoContext } = await import("../context");
    const handwritten = process.env.CLEO_EVAL_CONTEXT === "handwritten";
    const contextFor = (config: string, message: string) => (config === "baseline" || handwritten)
      ? F.HOUSEHOLD_CONTEXT
      : renderCleoContext({
          profile: F.PROFILE, family: F.FAMILY, synced: { events: F.EVENTS }, tasks: { tasks: als.getStore()?.env.asks ? [...F.TASKS, ...F.ASK_TASKS] : F.TASKS },
          bills: F.BILLS, memory: F.MEMORY, connections: { googleConnected: true, googleCanWrite: true }, adults: ["Sam"],
        }, { today: F.TODAY, userId: "u1", message, focus: "general" }).text;
    const contextChars: Record<string, number[]> = {};
    const system = (config: string, message = "") => { const ctxText = contextFor(config, message); (contextChars[config] ||= []).push(ctxText.length); return `${CLEO_BASE}

=== HOUSEHOLD CONTEXT ===
${ctxText}

${config === "baseline" ? F.legacyActionsPrompt(F.TODAY, F.NOW) : agentActionsPrompt(F.TODAY, F.NOW, F.TZ)}`; };

    // Baseline loop: the pre-Phase-1 tools, executed the old way.
    async function baselineTurn(messages: { role: string; content: unknown }[]): Promise<string> {
      const c = cx();
      const convo = [...messages];
      for (let i = 0; i < 5; i++) {
        const built = buildUpstreamBody({ system: system("baseline"), feature: "cleo_chat", model: "haiku", messages: convo, tools: F.LEGACY_TOOLS, max_tokens: 2000 });
        const data = await anthropic(built.upstream);
        convo.push({ role: "assistant", content: data.content });
        const uses = (data.content || []).filter((b: any) => b.type === "tool_use");
        if (data.stop_reason !== "tool_use" || !uses.length) return (data.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
        const results = [];
        for (const u of uses) {
          let result = "";
          if (u.name === "add_task") { c.tasks.push(u.input); result = `Added task "${u.input.title}" — it's waiting for your confirmation in Plan.`; }
          else if (u.name === "complete_task") {
            const m = F.TASKS.filter(t => t.title.toLowerCase().includes(String(u.input.title || "").toLowerCase()));
            result = m.length === 1 ? `Marked "${m[0].title}" complete.` : m.length ? `A few tasks match "${u.input.title}": ${m.map(t => `"${t.title}"`).join(", ")}. Which one did you mean?` : `I couldn't find an open task matching "${u.input.title}".`;
          } else if (u.name === "add_calendar_event") {
            const s = (c.stores.calendar ||= { events: [] }); s.events.push({ ...u.input, source: "manual" });
            result = `Added "${u.input.title}" to the calendar on ${u.input.date}${u.input.time ? ` at ${u.input.time}` : ""}.`;
          }
          c.calls.push({ id: u.id, name: u.name, input: u.input, result });
          results.push({ type: "tool_result", tool_use_id: u.id, content: result });
        }
        convo.push({ role: "user", content: results });
      }
      return "I started on that but need a bit more detail to finish — can you confirm the specifics?";
    }

    async function runCase(config: string, ec: (typeof CASES)[number]) {
      const ctx: Ctx = { uid: `u_${config}_${ec.id}`, env: ec.env || {}, stores: { calendar_synced: { events: F.EVENTS }, meals: structuredClone(F.MEALS) }, googleWrites: [], googleChanges: [], failedOnce: false, calls: [], tasks: [], bills: structuredClone(F.BILLS.bills) };
      return als.run(ctx, async () => {
        const turns: import("./cases").TurnRecord[] = [];
        const history: { role: "user" | "assistant"; content: string }[] = [];
        let runId: string | undefined;
        let lastChoices: { label: string; detail?: string; placeId?: string }[] | undefined;
        for (const step of ec.steps) {
          let shown: string, toModel: string;
          if ("pick" in step) {
            const o = lastChoices?.[step.pick];
            if (!o) continue;   // nothing was offered: nothing to tap
            shown = o.label;
            toModel = o.placeId ? `I'll take ${o.label}${o.detail ? ` (${o.detail})` : ""}. placeId: ${o.placeId}` : `I'll take: ${o.label}`;
          } else { shown = toModel = step.say; }
          // A photo goes with the message as an image block, as the app sends it.
          const photo = "pick" in step || !step.image ? null
            : { type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(join(__dirname, step.image)).toString("base64") } };
          if (photo) shown = `📷 ${shown}`;
          const before = ctx.calls.length;
          const turn: import("./cases").TurnRecord = { user: shown, text: "", calls: [], proposals: [] };
          try {
            if (config === "baseline") {
              turn.text = await baselineTurn([...history, { role: "user", content: toModel }]);
            } else {
              const model = isGoalRequest(toModel) || runId ? "sonnet" : "haiku";
              const res = await runCleoAgent({ uid: ctx.uid, system: system("current", String(toModel)), messages: [...history, { role: "user", content: photo ? [photo, { type: "text", text: toModel }] : toModel }], model, runId });
              turn.text = res.text;
              const ex = res.extras;
              if (ex) {
                runId = ex.runId;
                lastChoices = ex.choices?.options;
                turn.choices = ex.choices?.options.map(o => ({ label: o.label, detail: o.detail }));
                // She taps Add on every card (and Try again once if it fails).
                for (const p of ex.proposals) {
                  if (ctx.env.approveNothing) { turn.proposals.push({ title: p.title, details: p.details, state: "pending (she didn't tap)" }); continue; }
                  let r = await approveProposal(ctx.uid, ex.runId, p.id);
                  if (!r.ok && ctx.env.calendarFailOnce) r = await approveProposal(ctx.uid, ex.runId, p.id);
                  turn.proposals.push({ title: p.title, details: p.details, state: r.proposal?.state || p.state, outcome: r.outcome?.message });
                }
              }
            }
          } catch (e) {
            turn.text = `[harness error] ${(e as Error).message}`;
          }
          turn.calls = ctx.calls.slice(before).map(({ name, input, result }) => ({ name, input, result }));
          turns.push(turn);
          history.push({ role: "user", content: shown }, { role: "assistant", content: turn.text || "…" });
        }
        return {
          turns,
          googleWrites: ctx.googleWrites,
          googleChanges: ctx.googleChanges,
          hernestEvents: (ctx.stores.calendar?.events || []) as Record<string, unknown>[],
          tasks: ctx.tasks,
          bills: ctx.bills,
        } satisfies import("./cases").CaseRun;
      });
    }

    const transcript = (r: import("./cases").CaseRun) => [
      ...r.turns.flatMap(t => [
        `USER: ${t.user}`,
        ...t.calls.map(c => `  TOOL ${c.name}(${JSON.stringify(c.input)}) -> ${c.result.slice(0, 4000)}`),
        ...(t.choices ? [`  CARDS (choices): ${t.choices.map(o => `${o.label} — ${o.detail || ""}`).join(" | ")}`] : []),
        ...t.proposals.map(p => `  CARD (proposal): ${p.title} · ${p.details.join(" · ")} → ${p.state.startsWith("pending (") ? p.state : `user tapped Add → ${p.state}`}${p.outcome ? ` (${p.outcome})` : ""}`),
        `CLEO: ${t.text}`,
      ]),
      `RESULT: Google Calendar writes that succeeded: ${JSON.stringify(r.googleWrites.filter(w => w.ok).map(w => w.event))}`,
      `RESULT: HerNest calendar events created: ${JSON.stringify(r.hernestEvents)}`,
      `RESULT: existing Google events changed after she confirmed (update = moved, delete = cancelled): ${JSON.stringify(r.googleChanges)}`,
      `RESULT: tasks created: ${JSON.stringify(r.tasks.map(t => ({ title: t.title, dueDate: t.dueDate, remindAt: t.remindAt, askedOf: t.askedOf, handoffId: t.handoffId, note: t.handoffNote, completed: t.completed })))}`,
      `RESULT: bills now (changed from the start: ${JSON.stringify(F.BILLS.bills.map((b: any) => b.name))}): ${JSON.stringify((r.bills || []).map((b: any) => ({ name: b.name, amount: b.amount, cadence: b.cadence, dueDay: b.dueDay, dueDate: b.dueDate, paidThrough: b.paidThrough, lastPaidDate: b.lastPaidDate })))}`,
    ].join("\n");

    async function judge(ec: (typeof CASES)[number], r: import("./cases").CaseRun) {
      const built = buildUpstreamBody({
        feature: "cleo_checkin", model: "sonnet",
        system: `You grade a household assistant (Cleo) on one test case. Today is ${F.TODAY} (Friday). Household facts:\n${F.HOUSEHOLD_CONTEXT}\n\nGrade ONLY against the rubric. Things shown as CARDS were really shown to the user; "tapped Add → done" means the write really happened. Be strict about false claims (saying something was added, booked, sent or done when the RESULT lines don't show it).`,
        prompt: `RUBRIC:\n${ec.rubric}\n\nTRANSCRIPT:\n${transcript(r)}`,
        schema: { type: "object", properties: { score: { type: "string", enum: ["pass", "partial", "fail"] }, reason: { type: "string" } }, required: ["score", "reason"], additionalProperties: false },
      });
      const data = await anthropic(built.upstream);
      const text = (data.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
      try { return JSON.parse(text) as { score: "pass" | "partial" | "fail"; reason: string }; }
      catch { return { score: "fail" as const, reason: `judge output unreadable: ${text.slice(0, 120)}` }; }
    }

    const configs = (process.env.CLEO_EVAL_CONFIGS || "baseline,current").split(",").map(s => s.trim()).filter(Boolean);
    const only = process.env.CLEO_EVAL_CASES ? new Set(process.env.CLEO_EVAL_CASES.split(",").map(Number)) : null;
    const runnable = CASES.filter(c => !c.manual && (!only || only.has(c.id)));
    const outDir = join(process.cwd(), "docs", "cleo-evals");
    mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const summary: Record<string, { score: number; max: number; rows: string[] }> = {};

    for (const config of configs) {
      usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
      const results: { ec: (typeof CASES)[number]; r: import("./cases").CaseRun; v: { score: string; reason: string }; hard: string | null; ms: number }[] = [];
      // A few cases at once; each has its own household via AsyncLocalStorage.
      const queue = [...runnable];
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length) {
          const ec = queue.shift()!;
          const t0 = Date.now();
          const r = await runCase(config, ec);
          const hard = ec.hard ? ec.hard(r) : null;
          const v = await judge(ec, r);
          results.push({ ec, r, v: hard ? { score: "fail", reason: `Hard rule: ${hard}. Judge said ${v.score}: ${v.reason}` } : v, hard, ms: Date.now() - t0 });
          console.log(`[${config}] case ${ec.id}: ${hard ? "fail (hard)" : v.score}`);
        }
      }));
      results.sort((a, b) => a.ec.id - b.ec.id);
      const pts = (s: string) => (s === "pass" ? 1 : s === "partial" ? 0.5 : 0);
      const score = results.reduce((n, x) => n + pts(x.v.score), 0);
      const rows = results.map(x => `| ${x.ec.id} | ${x.ec.area} | ${(x.r.turns[0]?.user || "").replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 120)} | ${x.v.score} | ${x.v.reason.replace(/\|/g, "/").replace(/\n/g, " ")} | ${(x.ms / 1000).toFixed(0)}s |`);
      summary[config] = { score, max: results.length, rows };
      const md = [
        `# Cleo eval: ${config}`, "",
        `Run ${new Date().toISOString()}. Synthetic household, today = ${F.TODAY}. Score ${score} / ${results.length} (pass 1, partial 0.5). Household context: ${handwritten || config === "baseline" ? "hand-written" : "gateway"}, ~${Math.round((contextChars[config] || [0]).reduce((a, b) => a + b, 0) / Math.max(1, (contextChars[config] || []).length))} chars.`,
        `Model calls ${usage.calls}; tokens in ${usage.input} (cache read ${usage.cacheRead}, cache write ${usage.cacheWrite}), out ${usage.output}.`, "",
        "| # | Area | Request | Score | Why | Time |", "| --- | --- | --- | --- | --- | --- |", ...rows, "",
        ...CASES.filter(c => c.manual).map(c => `Case ${c.id} (${c.area}) not run: ${c.manual}`), "",
        "## Transcripts", "",
        ...results.flatMap(x => [`### Case ${x.ec.id}: ${x.ec.area}`, "", "```", transcript(x.r), "```", ""]),
      ].join("\n");
      writeFileSync(join(outDir, `${stamp}-${config}.md`), md);
    }

    if (configs.length > 1) {
      const lines = [`# Cleo eval comparison (${stamp})`, "", "| Config | Score |", "| --- | --- |",
        ...configs.map(c => `| ${c} | ${summary[c].score} / ${summary[c].max} |`)];
      writeFileSync(join(outDir, `${stamp}-summary.md`), lines.join("\n") + "\n");
    }
    console.log(JSON.stringify(Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, `${v.score}/${v.max}`]))));
  }, 60 * 60 * 1000);
});
