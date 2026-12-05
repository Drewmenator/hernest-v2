// ─── Share > HerNest (iPhone share sheet) ────────────────────────────
// In Photos, Mail, Safari, Messages or Files she taps Share, then HerNest.
// A small native extension leaves what she shared in a folder on the phone;
// this picks it up when the app opens or comes back to the front.
//   photos and PDFs  go on the Fridge Door, where Cleo reads them
//                    (a PDF arrives as a picture of its first page)
//   text and links   go to Cleo, ready in her message box to send
// Native side: ios/App/HerNestShare and ios/App/App/SharedInboxPlugin.swift.
import { Capacitor, registerPlugin } from "@capacitor/core";
import toast from "react-hot-toast";
import { openCleo } from "../../shared/utils/openCleo";
import { openFridge } from "./openFridge";

export const MAX_SHARED_PHOTOS = 5;
export const MAX_SHARED_TEXT = 6000;

interface SharedInboxPlugin { takePending(): Promise<{ items?: unknown }> }
const SharedInbox = registerPlugin<SharedInboxPlugin>("SharedInbox");

export interface SharedPlan {
  photos: string[];      // data URLs, in the order she picked them
  text?: string;         // what goes in Cleo's message box
  firstPageOnly: boolean; // a PDF had more pages than the one Cleo will read
  unreadable: number;    // things HerNest couldn't open (a locked PDF)
}

const isPhoto = (v: unknown): v is string => typeof v === "string" && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(v);

// What to do with what was shared. Anything that isn't a photo or text in
// the expected form is left out, never passed on.
export function planShared(items: unknown): SharedPlan {
  const plan: SharedPlan = { photos: [], firstPageOnly: false, unreadable: 0 };
  if (!Array.isArray(items)) return plan;
  const texts: string[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as { kind?: unknown; dataUrl?: unknown; text?: unknown; from?: unknown; pages?: unknown };
    if (it.kind === "image" && isPhoto(it.dataUrl)) {
      if (plan.photos.length >= MAX_SHARED_PHOTOS) continue;
      plan.photos.push(it.dataUrl);
      if (it.from === "pdf" && typeof it.pages === "number" && it.pages > 1) plan.firstPageOnly = true;
    } else if (it.kind === "text" && typeof it.text === "string") {
      const t = it.text.trim();
      if (t && !texts.includes(t)) texts.push(t);
    } else if (it.kind === "unreadable") {
      plan.unreadable += 1;
    }
  }
  // A photo shared with a caption or a link: the photo is what she meant.
  if (plan.photos.length === 0 && texts.length > 0) plan.text = cleoMessage(texts.join("\n\n"));
  return plan;
}

const LINK_ONLY = /^https?:\/\/\S+$/i;

// The message waiting in Cleo's box. She can change it before sending.
export function cleoMessage(shared: string): string {
  const body = shared.trim();
  const cut = body.length > MAX_SHARED_TEXT ? `${body.slice(0, MAX_SHARED_TEXT).trimEnd()}…` : body;
  if (LINK_ONLY.test(cut)) return `Take a look at this link and tell me anything I should add to our calendar or my list:\n${cut}`;
  return `I shared this with you. Tell me anything I should add to our calendar or my list.\n\n${cut}`;
}

// Carry the plan out. Returns where she was taken, for tests.
export function actOnShared(plan: SharedPlan): "fridge" | "cleo" | null {
  if (plan.unreadable > 0) toast.error("HerNest couldn't open that file. A photo of it works well.");
  if (plan.photos.length > 0) {
    if (plan.firstPageOnly) toast("Cleo is reading the first page of that PDF.");
    openFridge({ photos: plan.photos, source: "share" });
    return "fridge";
  }
  if (plan.text) { openCleo(plan.text); return "cleo"; }
  return null;
}

const isIos = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";

let busy = false;
export async function pickUpShared(): Promise<void> {
  if (busy || !isIos()) return;
  busy = true;
  try {
    const { items } = await SharedInbox.takePending();
    actOnShared(planShared(items));
  } catch { /* an older app build without the plugin: nothing to pick up */ }
  finally { busy = false; }
}

// Looks once now (the app was opened by the share sheet, or something was
// left waiting), then each time the phone says something new was shared.
const SHARED_EVENT = "hernest:shared";
export function listenForShared(): () => void {
  const look = () => { void pickUpShared(); };
  look();
  window.addEventListener(SHARED_EVENT, look);
  return () => window.removeEventListener(SHARED_EVENT, look);
}
