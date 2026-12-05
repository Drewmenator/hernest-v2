// ─── The Fridge Door: from a photo to cards she approves ─────────────
// 1. The photo is saved (a record, plus the image in Storage).
// 2. Cleo reads it once (captureReader) and the rules pick where each
//    thing goes (captureRouting).
// 3. Events and tasks become proposals in a Cleo run, through the same
//    pipeline as chat, marked as coming from a photo: every one waits for
//    her tap. A bill opens the Bills form, filled in, for her to check.
// 4. Whatever she approves is linked back to the photo.
import { todayLocal } from "../../core/dateAwareness";
import { newRun, saveRun, getRun } from "../../core/cleo/runs";
import { runToolCall } from "../../core/cleo/pipeline";
import { TOOLS_VERSION } from "../../core/cleo/tools";
import type { AgentTurnExtras, AssistantRun } from "../../core/cleo/types";
import { trackEvent } from "../../core/analytics";
import type { Capture, CaptureSource, Destination, Reading, CaptureResult } from "./captureTypes";
import type { ShrunkPhoto } from "./captureImage";
import { readCapture } from "./captureReader";
import { planDestinations, resultsFromRun, mergeResults, sameResults } from "./captureRouting";
import { saveCapture, patchCapture, uploadPhoto, linkItems } from "./captureStore";

export interface Filing {
  capture: Capture;
  destinations: Destination[];
  extras: AgentTurnExtras | null;   // the event and task cards
  needsReconnect: boolean;          // a calendar needs reconnecting first
  error?: string;                   // Cleo couldn't read it (AI error code)
}

const newId = () => `cap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

// Save the photo straight away, so it is on the Fridge Door even if the
// reading fails or she closes the app. The upload carries on by itself.
export function beginCapture(uid: string, photo: ShrunkPhoto, source: CaptureSource): Capture {
  const capture: Capture = {
    id: newId(), createdAt: Date.now(), createdBy: uid, source,
    status: "reading", kind: "other", title: "Photo", summary: "",
    thumb: photo.thumb, offered: 0, results: [],
  };
  saveCapture(uid, capture);
  void uploadPhoto(uid, capture.id, photo.image.data).then(path => {
    if (path) patchCapture(uid, capture.id, { photoPath: path });
  });
  trackEvent("fridge_capture_started", { source });
  return capture;
}

export const extrasOf = (run: AssistantRun): AgentTurnExtras => ({ runId: run.id, proposals: run.proposals, done: run.done });

export async function readAndFile(uid: string, capture: Capture, photo: ShrunkPhoto): Promise<Filing> {
  const today = todayLocal();
  const { reading, error } = await readCapture(photo.image, today);
  if (error) {
    const next: Capture = { ...capture, status: "unread" };
    patchCapture(uid, capture.id, { status: "unread" });
    trackEvent("fridge_capture_unread", { code: error });
    return { capture: next, destinations: [], extras: null, needsReconnect: false, error };
  }
  return fileReading(uid, capture, reading, today);
}

// Split out so the rules can be exercised without the model.
export async function fileReading(uid: string, capture: Capture, reading: Reading, today: string): Promise<Filing> {
  const destinations = planDestinations(reading, today);
  const viaCleo = destinations.filter((d): d is Exclude<Destination, { kind: "bill" }> => d.kind !== "bill");
  let extras: AgentTurnExtras | null = null;
  let needsReconnect = false;
  let runId: string | undefined;

  if (viaCleo.length) {
    const run = newRun(uid, `Fridge Door: ${reading.title}`, TOOLS_VERSION);
    for (const d of viaCleo) {
      const before = run.proposals.length;
      // "photo": whatever the tool's usual rung, this waits for her tap.
      const r = await runToolCall(run, uid, d.tool, d.input, { untrusted: "photo" });
      if (r.outcome.status === "permission_required" || r.outcome.status === "authorization_expired") needsReconnect = true;
      const p = run.proposals[before];
      if (p && d.kind === "task" && d.optional) p.details = ["Optional. Only if you'd like the reminder.", ...p.details];
    }
    if (run.proposals.length) {
      await saveRun(run);
      runId = run.id;
      extras = extrasOf(run);
    }
  }

  const bill = destinations.find(d => d.kind === "bill");
  const offered = (extras?.proposals.length || 0) + (bill ? 1 : 0);
  const next: Capture = {
    ...capture, status: "ready", kind: reading.kind, title: reading.title, summary: reading.summary,
    offered, ...(runId ? { runId } : {}), ...(bill && bill.kind === "bill" ? { bill: bill.draft } : {}),
  };
  patchCapture(uid, capture.id, {
    status: next.status, kind: next.kind, title: next.title, summary: next.summary, offered,
    ...(runId ? { runId } : {}), ...(next.bill ? { bill: next.bill } : {}),
  });
  trackEvent("fridge_capture_read", { kind: reading.kind, offered });
  return { capture: next, destinations, extras, needsReconnect };
}

// After a card changes (Add, Undo): bring the capture's links up to date.
// Returns the new results, or null when nothing changed.
export function syncResults(uid: string, capture: Capture, extras: AgentTurnExtras): CaptureResult[] | null {
  const fresh = resultsFromRun(extras.proposals, extras.done);
  const next = mergeResults(capture.results, fresh, ["event", "task"]);
  if (sameResults(next, capture.results)) return null;
  patchCapture(uid, capture.id, { results: next });
  const added = next.filter(r => !capture.results.some(e => e.kind === r.kind && e.id === r.id));
  if (added.length) {
    void linkItems(uid, capture.id, added);
    trackEvent("fridge_capture_filed", { kinds: added.map(r => r.kind).join(",") });
  }
  return next;
}

// The cards for a capture opened later from the Fridge Door. Runs are kept
// per person, so only whoever took the photo gets its cards back.
export async function cardsFor(uid: string, capture: Capture): Promise<AgentTurnExtras | null> {
  if (!capture.runId || capture.createdBy !== uid) return null;
  const run = await getRun(uid, capture.runId);
  return run && run.proposals.length ? extrasOf(run) : null;
}
