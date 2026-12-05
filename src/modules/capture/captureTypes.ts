// ─── The Fridge Door: shared types ───────────────────────────────────
// One place for the family's paper. She snaps a flyer, a permission slip,
// an invite, a bill or an appointment card; Cleo works out what it is and
// offers to file it. Nothing is added without her tap, and whatever is
// added keeps a link back to the photo it came from.
import type { Cadence } from "../../core/bills";

export type CaptureKind = "flyer" | "permission_slip" | "invite" | "bill" | "appointment" | "other";
export const CAPTURE_KINDS: CaptureKind[] = ["flyer", "permission_slip", "invite", "bill", "appointment", "other"];

export const KIND_LABEL: Record<CaptureKind, string> = {
  flyer: "Flyer",
  permission_slip: "Permission slip",
  invite: "Invitation",
  bill: "Bill",
  appointment: "Appointment",
  other: "Photo",
};

// ── What Cleo read off the photo (checked in captureReader) ──
export interface ReadEvent { title: string; date: string; start?: string; end?: string; location?: string; notes?: string }
export interface ReadTask { title: string; dueDate?: string }
export interface ReadBill { name: string; amount?: number; cadence: Cadence; dueDay?: number; dueDate?: string; autopay?: boolean }

export interface Reading {
  kind: CaptureKind;
  title: string;      // "Spring concert flyer"
  summary: string;    // one plain sentence
  events: ReadEvent[];
  tasks: ReadTask[];
  bill?: ReadBill;
  giftFor?: string;   // whose party it is, when it's an invite
}

// ── Where each thing goes ──
export type FiledKind = "event" | "task" | "bill";

export interface BillDraft { name: string; amount?: number; cadence: Cadence; dueDay?: number; dueDate?: string; autopay?: boolean }

export type Destination =
  | { key: string; kind: "event"; tool: "create_calendar_event"; input: Record<string, unknown>; label: string }
  | { key: string; kind: "task"; tool: "add_task"; input: Record<string, unknown>; label: string; optional?: boolean }
  | { key: string; kind: "bill"; draft: BillDraft; label: string };

// ── What a capture became (the provenance link, kept on the capture) ──
export interface CaptureResult {
  kind: FiledKind;
  id: string;          // task id, bill id or calendar event id
  title: string;
  where?: string;      // "Google Calendar", "Plan", "Bills"
  at: number;
}

export type CaptureSource = "camera" | "library" | "cleo" | "quick-action" | "share";

export interface Capture {
  id: string;
  createdAt: number;
  createdBy: string;
  source: CaptureSource;
  // reading: Cleo is still looking. ready: read (results may be empty).
  // unread: the photo is saved but Cleo couldn't read it.
  status: "reading" | "ready" | "unread";
  kind: CaptureKind;
  title: string;
  summary: string;
  thumb: string;            // small JPEG data URL for the list
  photoPath?: string;       // Firebase Storage path of the full photo
  runId?: string;           // the Cleo run holding the cards (per person)
  bill?: BillDraft;         // a bill waiting to be reviewed in Bills
  offered: number;          // how many things Cleo offered to file
  results: CaptureResult[];
}
