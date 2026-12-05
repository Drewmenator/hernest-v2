// ─── The Fridge Door: where captures live ────────────────────────────
// One record per photo at users/{household}/captures/{id} (Firestore), with
// the photo itself in Firebase Storage at the same path + ".jpg". Both sit
// under the household's owner, like tasks and bills, so everyone in the
// household sees the same Fridge Door and nobody outside it can.
import { collection, doc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, query, orderBy, limit, onSnapshot } from "firebase/firestore";
import { db, ownerFor, loadData, saveData } from "../../core/firebase";
import { withTimeout, TIMED_OUT } from "../../core/timeout";
import type { Capture, CaptureResult } from "./captureTypes";
import { addResult } from "./captureRouting";

const COL = "captures";
export const RECENT = 40;
const UPLOAD_TIMEOUT_MS = 45_000;

// Captures follow the household's shared lists (tasks are the reference).
const owner = (uid: string) => ownerFor(uid, "tasks");
const ref = (uid: string, id: string) => doc(db, "users", owner(uid), COL, id);

export const photoPathFor = (uid: string, id: string) => `users/${owner(uid)}/${COL}/${id}.jpg`;

// Firestore rejects undefined; a JSON round trip drops it.
const clean = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

function asCapture(id: string, d: Record<string, unknown>): Capture {
  return {
    id,
    createdAt: Number(d.createdAt) || 0,
    createdBy: String(d.createdBy || ""),
    source: (d.source as Capture["source"]) || "library",
    status: (d.status as Capture["status"]) || "ready",
    kind: (d.kind as Capture["kind"]) || "other",
    title: String(d.title || "Photo"),
    summary: String(d.summary || ""),
    thumb: String(d.thumb || ""),
    ...(d.photoPath ? { photoPath: String(d.photoPath) } : {}),
    ...(d.runId ? { runId: String(d.runId) } : {}),
    ...(d.bill ? { bill: d.bill as Capture["bill"] } : {}),
    offered: Number(d.offered) || 0,
    results: Array.isArray(d.results) ? (d.results as CaptureResult[]).filter(r => r && r.id && r.kind) : [],
  };
}

// Writes land in the phone's own copy at once and reach the server when
// they can, so these never hold the screen up.
export function saveCapture(uid: string, c: Capture): void {
  void setDoc(ref(uid, c.id), clean(c)).catch(e => console.warn("[Fridge] save failed:", (e as Error)?.message));
}

export function patchCapture(uid: string, id: string, patch: Partial<Capture> | Record<string, unknown>): void {
  void updateDoc(ref(uid, id), clean(patch) as Record<string, unknown>).catch(e => console.warn("[Fridge] update failed:", (e as Error)?.message));
}

export async function getCapture(uid: string, id: string): Promise<Capture | null> {
  try {
    const snap = await withTimeout(getDoc(ref(uid, id)), 8000);
    if (snap === TIMED_OUT || !snap.exists()) return null;
    return asCapture(snap.id, snap.data());
  } catch { return null; }
}

const recent = (uid: string) => query(collection(db, "users", owner(uid), COL), orderBy("createdAt", "desc"), limit(RECENT));

export async function listCaptures(uid: string): Promise<Capture[]> {
  try {
    const snap = await withTimeout(getDocs(recent(uid)), 8000);
    if (snap === TIMED_OUT) return [];
    return snap.docs.map(d => asCapture(d.id, d.data()));
  } catch { return []; }
}

// Live list: a photo filed on one phone shows on the other.
export function subscribeCaptures(uid: string, cb: (list: Capture[]) => void, onError?: () => void): () => void {
  return onSnapshot(recent(uid),
    snap => cb(snap.docs.map(d => asCapture(d.id, d.data()))),
    e => { console.warn("[Fridge] live list stopped:", (e as { code?: string })?.code || e); onError?.(); });
}

// ── The photo itself (Firebase Storage) ──────────────────────────────
async function storage() {
  const [{ getApp }, s] = await Promise.all([import("firebase/app"), import("firebase/storage")]);
  return { s, st: s.getStorage(getApp()) };
}

// Returns the stored path, or null when the photo couldn't be kept (no
// connection, or Storage isn't set up). The capture still works: the list
// keeps its small copy.
export async function uploadPhoto(uid: string, id: string, base64Jpeg: string): Promise<string | null> {
  try {
    const { s, st } = await storage();
    const path = photoPathFor(uid, id);
    const r = await withTimeout(
      s.uploadString(s.ref(st, path), base64Jpeg, "base64", { contentType: "image/jpeg", cacheControl: "private, max-age=86400" }),
      UPLOAD_TIMEOUT_MS,
    );
    if (r === TIMED_OUT) return null;
    return path;
  } catch (e) {
    console.warn("[Fridge] photo upload failed:", (e as { code?: string })?.code || (e as Error)?.message);
    return null;
  }
}

export async function photoUrl(path: string): Promise<string | null> {
  try {
    const { s, st } = await storage();
    const url = await withTimeout(s.getDownloadURL(s.ref(st, path)), 15_000);
    return url === TIMED_OUT ? null : url;
  } catch { return null; }
}

// Take a photo off the Fridge Door. What it became (events, tasks, bills)
// stays where it is; only the photo and its record go.
export async function removeCapture(uid: string, c: Pick<Capture, "id" | "photoPath">): Promise<void> {
  if (c.photoPath) {
    try { const { s, st } = await storage(); await s.deleteObject(s.ref(st, c.photoPath)); }
    catch (e) { console.warn("[Fridge] photo delete failed:", (e as { code?: string })?.code); }
  }
  await deleteDoc(ref(uid, c.id));
}

// ── Linking back: the things a capture became point at their photo ──
// Tasks and bills get a captureId field; so does an event on the HerNest
// calendar. (Google and iPhone events are found through the capture's own
// results, see captureForItem.) A task she approved here is confirmed: she
// already said yes on the card, so Plan doesn't ask a second time.
export async function linkItems(uid: string, captureId: string, results: CaptureResult[]): Promise<void> {
  const { updateItem } = await import("../../core/householdItems");
  for (const r of results) {
    try {
      if (r.kind === "task") await updateItem(uid, "tasks", r.id, { captureId, userConfirmed: true });
      else if (r.kind === "bill") await updateItem(uid, "bills", r.id, { captureId });
      else if (r.kind === "event" && r.where === "HerNest calendar") {
        const cal = await loadData(uid, "calendar");
        const events = (Array.isArray(cal?.events) ? cal!.events : []) as { id?: string; captureId?: string }[];
        if (events.some(e => e.id === r.id && e.captureId !== captureId)) {
          await saveData(uid, "calendar", { events: events.map(e => (e.id === r.id ? { ...e, captureId } : e)) });
        }
      }
    } catch (e) { console.warn("[Fridge] link failed:", r.kind, (e as Error)?.message); }
  }
}

// A bill saved from the Bills form: note it on the capture and on the bill.
export async function linkBill(uid: string, captureId: string, bill: { id: string; name: string }): Promise<void> {
  const c = await getCapture(uid, captureId);
  if (!c) return;
  const result: CaptureResult = { kind: "bill", id: bill.id, title: bill.name, where: "Bills", at: Date.now() };
  await updateDoc(ref(uid, captureId), clean({ results: addResult(c.results, result), bill: null }));
}
