// ─── Where Cleo writes calendar events ──────────────────────────────
// Per person, saved in data/calendar_choice as cleoTarget. Until they pick,
// the default is the calendar they actually look at: Google when it is
// connected with write permission, else the iPhone's calendars, else
// HerNest's own calendar (which always works).
import { db, loadData, saveData } from "../firebase";
import { doc, getDoc } from "firebase/firestore";
import { deviceCalendarConnected, deviceCalendarSupported } from "../deviceCalendar";

export type CalendarTarget = "hernest" | "google" | "apple";

export const TARGET_LABEL: Record<CalendarTarget, string> = {
  hernest: "HerNest calendar",
  google: "Google Calendar",
  apple: "iPhone calendar",
};

export interface GoogleWriteState { connected: boolean; canWrite: boolean }

export async function googleWriteState(uid: string): Promise<GoogleWriteState> {
  try {
    const snap = await getDoc(doc(db, "users", uid, "integrations", "google_calendar"));
    const d = snap.exists() ? snap.data() : null;
    return { connected: !!d?.accessToken, canWrite: !!d?.accessToken && d?.canWrite === true };
  } catch { return { connected: false, canWrite: false }; }
}

export async function savedTarget(uid: string): Promise<CalendarTarget | null> {
  try {
    const c = (await loadData(uid, "calendar_choice")) as { cleoTarget?: string } | null;
    const t = c?.cleoTarget;
    return t === "hernest" || t === "google" || t === "apple" ? t : null;
  } catch { return null; }
}

export async function setCleoTarget(uid: string, target: CalendarTarget): Promise<void> {
  await saveData(uid, "calendar_choice", { cleoTarget: target });
}

export async function resolveTarget(uid: string): Promise<CalendarTarget> {
  const saved = await savedTarget(uid);
  if (saved) return saved;
  if ((await googleWriteState(uid)).canWrite) return "google";
  if (deviceCalendarSupported() && (await deviceCalendarConnected())) return "apple";
  return "hernest";
}
