// ─── The action pipeline ────────────────────────────────────────────
// The model asks for a tool; this decides what happens. Input is validated
// against the tool's schema, then by rung: auto runs now (with Undo when it
// changed something), propose and confirm become a pending proposal the
// person approves on a card. Approve runs the stored, validated input with
// the proposal's idempotency key, so a retry never acts twice.
import type { AssistantRun, ToolContext, ToolOutcome, Proposal, DoneAction, Rung } from "./types";
import { getTool } from "./tools";
import { validateInput } from "./validate";
import { getRun, saveRun, trace } from "./runs";

export function isOutcome(x: unknown): x is ToolOutcome {
  return !!x && typeof x === "object" && typeof (x as ToolOutcome).status === "string" && typeof (x as ToolOutcome).message === "string";
}

const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; } };

// Text the model reads back. Non-ok outcomes carry their status so the model
// can follow the recovery the message describes.
export function forModel(o: ToolOutcome): string {
  return o.status === "ok" ? o.message : `[${o.status}] ${o.message}`;
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export interface CallResult { text: string; endsTurn: boolean; outcome: ToolOutcome }

// Where untrusted content entered the conversation. Web pages and photos can
// carry text written to steer Cleo, so once either is in play every change
// waits for her tap, whatever the tool's usual rung.
export type Untrusted = "web" | "photo";

export async function runToolCall(run: AssistantRun, uid: string, name: string, rawInput: unknown, opts: { untrusted?: Untrusted } = {}): Promise<CallResult> {
  const t0 = Date.now();
  const def = getTool(name);
  const finish = (outcome: ToolOutcome, endsTurn = false): CallResult => {
    trace(run, { kind: "tool", name, ms: Date.now() - t0, status: outcome.status });
    return { text: forModel(outcome), endsTurn, outcome };
  };
  if (!def || def.internal) return finish({ status: "validation_failed", message: `Unknown action "${name}".` });

  const v = validateInput(def.input_schema, rawInput ?? {});
  if (!v.ok) return finish({ status: "validation_failed", message: `Input problem: ${v.error}. Fix it or ask her.` });

  const ctx: ToolContext = { uid, run, tz: tz() };
  let input = v.value;
  if (def.prepare) {
    try {
      const prepared = await def.prepare(input, ctx);
      if (isOutcome(prepared)) return finish(prepared);
      input = prepared;
    } catch (e) {
      return finish({ status: "provider_unavailable", message: `Couldn't prepare that: ${(e as Error)?.message || "error"}.` });
    }
  }

  let rung: Rung = def.rungFor ? def.rungFor(input) : def.rung;
  const tainted = !!opts.untrusted && !def.readOnly && rung === "auto";
  if (tainted) rung = "propose";
  if (rung === "auto") {
    const idempotencyKey = `${run.id}:${name}:${hash(JSON.stringify(input))}`;
    let outcome: ToolOutcome;
    try { outcome = await def.execute(input, { ...ctx, idempotencyKey }); }
    catch (e) { outcome = { status: "provider_unavailable", message: `That action failed: ${(e as Error)?.message || "unknown error"}.` }; }
    const draft = outcome.data?.draft as DoneAction["draft"] | undefined;
    if (outcome.status === "ok" && (!def.readOnly || draft)) {
      if (!run.done.some(d => d.id === idempotencyKey)) {
        run.done.push({ id: idempotencyKey, tool: name, summary: outcome.message.split(" — ")[0].slice(0, 160), undo: outcome.undo, link: outcome.data?.link as string | undefined, ...(draft ? { draft } : {}) });
      }
    }
    return finish(outcome, !!def.endsTurn && outcome.status === "ok");
  }

  const proposal: Proposal = {
    id: `pr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    tool: name, rung, input,
    title: def.preview ? def.preview(input, ctx) : name,
    details: [
      ...(def.details ? def.details(input, ctx) : []),
      ...(tainted ? [`Suggested after reading ${opts.untrusted === "web" ? "a web page" : "a photo"}. Check it before you add it.`] : []),
    ],
    state: "pending",
    idempotencyKey: "",
    createdAt: Date.now(),
  };
  proposal.idempotencyKey = `${run.id}:${proposal.id}`;
  run.proposals.push(proposal);
  run.state = "awaiting_confirmation";
  trace(run, { kind: "proposal", name, status: "pending" });
  return finish({
    status: "ok",
    message: `Prepared, NOT done yet: she sees a card ("${proposal.title}") with ${rung === "confirm" ? "Confirm" : "Add"}${name === "create_calendar_event" ? " / Edit" : ""} / Not now. Tell her in one short sentence what you prepared and that it's waiting for her tap. Never say it's added.${tainted ? ` (This conversation includes ${opts.untrusted === "web" ? "web results" : "a photo"}, so every change waits for her approval.)` : ""}${(() => { const o = proposal.details.find(d => d.startsWith("Overlaps:")); return o ? ` It clashes with something (${o}): say so plainly and offer another time.` : ""; })()}${(() => { const r = proposal.details.find(d => d.startsWith("Repeats ")); return r ? ` It repeats (${r}): say that in your sentence.` : ""; })()}`,
    data: { proposalId: proposal.id },
  });
}

// ── Card actions ──

export interface CardResult { ok: boolean; proposal?: Proposal; done?: DoneAction; outcome?: ToolOutcome; run?: AssistantRun }

export async function approveProposal(uid: string, runId: string, proposalId: string, edits?: Record<string, unknown>): Promise<CardResult> {
  const run = await getRun(uid, runId);
  const p = run?.proposals.find(x => x.id === proposalId);
  if (!run || !p) return { ok: false, outcome: { status: "validation_failed", message: "That suggestion has expired." } };
  if (p.state === "done") return { ok: true, proposal: p, run, done: run.done.find(d => d.id === p.idempotencyKey) };
  const def = getTool(p.tool);
  if (!def) return { ok: false, outcome: { status: "validation_failed", message: "Unknown action." } };
  const ctx: ToolContext = { uid, run, tz: tz() };

  let input = p.input;
  if (edits && Object.keys(edits).length) {
    const merged = { ...p.input, ...edits };
    // Re-check the edited fields against the schema, then prepare again
    // (new time → new end and conflicts).
    const base: Record<string, unknown> = {};
    for (const k of Object.keys(def.input_schema.properties)) if (merged[k] !== undefined && merged[k] !== "") base[k] = merged[k];
    if (edits.start && !edits.end) delete base.end;
    const v = validateInput(def.input_schema, base);
    if (!v.ok) return { ok: false, proposal: p, run, outcome: { status: "validation_failed", message: v.error } };
    input = { ...v.value, target: merged.target };
    if (def.prepare) {
      const prepared = await def.prepare(input, ctx);
      if (isOutcome(prepared)) { p.outcome = prepared; await saveRun(run); return { ok: false, proposal: p, run, outcome: prepared }; }
      input = prepared;
    }
    p.input = input;
    p.title = def.preview ? def.preview(input, ctx) : p.title;
    p.details = def.details ? def.details(input, ctx) : p.details;
  }

  p.state = "approved";
  run.state = "executing";
  trace(run, { kind: "approve", name: p.tool });
  let outcome: ToolOutcome;
  try { outcome = await def.execute(input, { ...ctx, idempotencyKey: p.idempotencyKey }); }
  catch (e) { outcome = { status: "provider_unavailable", message: (e as Error)?.message || "That didn't work." }; }
  p.outcome = outcome;
  trace(run, { kind: "tool", name: p.tool, status: outcome.status });

  if (outcome.status === "ok" || outcome.status === "duplicate_detected") {
    p.state = "done";
    run.state = "completed";
    let done = run.done.find(d => d.id === p.idempotencyKey);
    if (!done) {
      done = { id: p.idempotencyKey, tool: p.tool, summary: outcome.message, undo: outcome.undo, link: outcome.data?.link as string | undefined };
      run.done.push(done);
    }
    await saveRun(run);
    return { ok: true, proposal: p, done, outcome, run };
  }
  // Kept pending so Retry reuses the same key; the card shows the recovery.
  p.state = "failed";
  run.state = outcome.status === "permission_required" || outcome.status === "authorization_expired" ? "permission_required" : "execution_failed";
  await saveRun(run);
  return { ok: false, proposal: p, outcome, run };
}

export async function declineProposal(uid: string, runId: string, proposalId: string): Promise<void> {
  const run = await getRun(uid, runId);
  const p = run?.proposals.find(x => x.id === proposalId);
  if (!run || !p || p.state === "done") return;
  p.state = "declined";
  run.state = "cancelled";
  trace(run, { kind: "approve", name: p.tool, status: "declined" });
  await saveRun(run);
}

// Switch a failed or pending calendar proposal to another target (e.g.
// Google needs reconnecting → HerNest calendar instead).
export async function retargetProposal(uid: string, runId: string, proposalId: string, target: string): Promise<CardResult> {
  const run = await getRun(uid, runId);
  const p = run?.proposals.find(x => x.id === proposalId);
  if (!run || !p) return { ok: false };
  p.state = "pending";
  p.input = { ...p.input, target };
  // New target = new write, so a fresh key.
  p.idempotencyKey = `${run.id}:${p.id}:${target}`;
  return approveProposal(uid, runId, proposalId);
}

export async function undoAction(uid: string, runId: string, actionId: string): Promise<CardResult> {
  const run = await getRun(uid, runId);
  const d = run?.done.find(x => x.id === actionId);
  if (!run || !d || !d.undo || d.undone) return { ok: false, outcome: { status: "validation_failed", message: "Nothing to undo." } };
  const def = getTool(d.undo.tool);
  if (!def) return { ok: false };
  let outcome: ToolOutcome;
  try { outcome = await def.execute(d.undo.input, { uid, run, tz: tz(), idempotencyKey: `${d.id}:undo` }); }
  catch (e) { outcome = { status: "provider_unavailable", message: (e as Error)?.message || "Undo failed." }; }
  trace(run, { kind: "undo", name: d.tool, status: outcome.status });
  if (outcome.status === "ok") d.undone = true;
  await saveRun(run);
  return { ok: outcome.status === "ok", done: d, outcome, run };
}
