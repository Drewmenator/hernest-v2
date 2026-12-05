// ─── Open the Fridge Door from anywhere ──────────────────────────────
// Cleo's photo button, a "From a photo" link, the iPhone quick action and
// the share sheet (sharedInbox.ts) all come through here. The intent waits until
// the Fridge Door screen is on screen, then is taken once.
import { useStore } from "../../core/store";
import type { CaptureSource, BillDraft } from "./captureTypes";

export interface FridgeIntent {
  // A photo already chosen (a data URL): Cleo starts on it straight away.
  photo?: string;
  // Several photos at once (the share sheet): each becomes its own capture.
  photos?: string[];
  source?: CaptureSource;
  // Open one capture (the "From a photo" link).
  captureId?: string;
}

export const FRIDGE_TAB = "fridge";
const EVENT = "hn_fridge_intent";
let pending: FridgeIntent | null = null;

export function openFridge(intent: FridgeIntent = {}): void {
  pending = intent;
  useStore.getState().setActiveTab(FRIDGE_TAB);
  window.dispatchEvent(new Event(EVENT));
}

export function takeFridgeIntent(): FridgeIntent | null {
  const i = pending;
  pending = null;
  return i;
}

export function onFridgeIntent(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

// ── A bill read off a photo, on its way to the Bills form ──
export const BILL_PREFILL_KEY = "hn_bill_prefill";
export interface BillPrefill { draft: BillDraft; captureId: string }

export function openBillDraft(draft: BillDraft, captureId: string): void {
  try { sessionStorage.setItem(BILL_PREFILL_KEY, JSON.stringify({ draft, captureId })); } catch { /* private mode */ }
  useStore.getState().setActiveTab("budget");
}

export function takeBillPrefill(): BillPrefill | null {
  try {
    const raw = sessionStorage.getItem(BILL_PREFILL_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(BILL_PREFILL_KEY);
    const p = JSON.parse(raw) as BillPrefill;
    return p && p.draft && typeof p.draft.name === "string" && typeof p.captureId === "string" ? p : null;
  } catch { return null; }
}

// ── From the iPhone: the home-screen quick action and hernest://capture ──
// AppDelegate leaves a note on window (it survives until the app has
// loaded) and fires an event (for when the app is already open).
const NATIVE_EVENT = "hernest:quickaction";
const NATIVE_MAX_AGE_MS = 2 * 60 * 1000;
type NativeNote = { type?: string; at?: number };

// What a native note asks for, or null when it is stale or unknown.
export function nativeIntent(note: unknown, now = Date.now()): FridgeIntent | null {
  const n = note as NativeNote | null | undefined;
  if (!n || typeof n !== "object") return null;
  if (n.type !== "capture") return null;
  if (typeof n.at === "number" && now - n.at > NATIVE_MAX_AGE_MS) return null;
  return { source: "quick-action" };
}

export function listenForNativeCapture(): () => void {
  const w = window as unknown as { __hnQuickAction?: unknown };
  const take = () => {
    const note = w.__hnQuickAction;
    if (!note) return;
    w.__hnQuickAction = undefined;
    const intent = nativeIntent(note);
    if (intent) openFridge(intent);
  };
  take();
  window.addEventListener(NATIVE_EVENT, take);
  return () => window.removeEventListener(NATIVE_EVENT, take);
}

// The photos an intent carries, whichever way it carries them.
export function intentPhotos(i: FridgeIntent): string[] {
  if (i.photos && i.photos.length > 0) return i.photos;
  return i.photo ? [i.photo] : [];
}
