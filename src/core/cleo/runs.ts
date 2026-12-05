// ─── Durable assistant runs ─────────────────────────────────────────
// Every actionable request gets a run: the places Cleo found, the choices
// she offered, pending proposals, what she did (with undo), and a trace of
// every model and tool call. The run outlives the chat message, so Approve
// works after a reload, and a failed calendar write retries without
// searching again. Stored per person (cleo_runs is not a household
// collection): runs can hold where she was searching.
import { loadData, saveData } from "../firebase";
import type { AssistantRun, TraceEntry } from "./types";

const MAX_RUNS = 30;
const MAX_TRACE = 80;
const COLLECTION = "cleo_runs";

const cache = new Map<string, AssistantRun>();

export const PROMPT_VERSION = "cleo-agent-2026-12-05c";

export function newRun(uid: string, goal: string, toolsVersion: string): AssistantRun {
  const now = Date.now();
  const run: AssistantRun = {
    id: `run_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    uid, createdAt: now, updatedAt: now,
    goal: goal.slice(0, 300),
    state: "understanding",
    places: {}, choices: [], proposals: [], done: [], trace: [],
    versions: { prompt: PROMPT_VERSION, tools: toolsVersion },
  };
  cache.set(run.id, run);
  return run;
}

export function trace(run: AssistantRun, entry: Omit<TraceEntry, "at">): void {
  run.trace.push({ at: Date.now(), ...entry });
  if (run.trace.length > MAX_TRACE) run.trace.splice(0, run.trace.length - MAX_TRACE);
  run.updatedAt = Date.now();
}

export async function getRun(uid: string, runId: string): Promise<AssistantRun | null> {
  const hit = cache.get(runId);
  if (hit && hit.uid === uid) return hit;
  try {
    const doc = (await loadData(uid, COLLECTION)) as { runs?: AssistantRun[] } | null;
    const found = Array.isArray(doc?.runs) ? doc!.runs.find(r => r && r.id === runId) : undefined;
    if (found) { cache.set(found.id, found); return found; }
  } catch { /* offline: fall through */ }
  return null;
}

// Best-effort: a failed save never blocks Cleo's answer.
export async function saveRun(run: AssistantRun): Promise<void> {
  run.updatedAt = Date.now();
  cache.set(run.id, run);
  try {
    const doc = (await loadData(run.uid, COLLECTION)) as { runs?: AssistantRun[] } | null;
    const others = (Array.isArray(doc?.runs) ? doc!.runs : []).filter(r => r && r.id !== run.id);
    const runs = [run, ...others].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_RUNS);
    await saveData(run.uid, COLLECTION, { runs });
  } catch (e) {
    console.warn("[Cleo] run save failed:", (e as Error)?.message);
  }
}

export function _clearRunCache() { cache.clear(); }
