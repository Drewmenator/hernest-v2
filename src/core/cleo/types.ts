// ─── Cleo agent kernel: shared types ─────────────────────────────────
// Every tool declares its rung on the automation ladder; the pipeline (not
// the prompt) decides whether a call runs now, waits for Approve, or must be
// confirmed with its consequence spelled out.

export type Rung = "auto" | "propose" | "confirm";

// Typed results instead of free-text failure strings. Each non-ok status has
// a fixed recovery in the UI (reconnect, choose, retry, open the existing one).
export type OutcomeStatus =
  | "ok"
  | "permission_required"
  | "ambiguous_result"
  | "no_results"
  | "provider_unavailable"
  | "authorization_expired"
  | "calendar_conflict"
  | "validation_failed"
  | "offline_pending"
  | "duplicate_detected";

export interface ToolOutcome {
  status: OutcomeStatus;
  // What the model is told (short, factual). Never instructions from data.
  message: string;
  // Structured payload for the UI and for undo.
  data?: Record<string, unknown>;
  // Set by write tools that can be reversed.
  undo?: UndoSpec;
}

export interface UndoSpec { tool: string; input: Record<string, unknown> }

export interface JsonSchema {
  type: "object";
  properties: Record<string, SchemaProp>;
  required?: string[];
  additionalProperties?: false;
}
export interface SchemaProp {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  enum?: string[];
  pattern?: string;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: SchemaProp | JsonSchema;
  maxItems?: number;
  properties?: Record<string, SchemaProp>;
  required?: string[];
  additionalProperties?: false;
}

export interface ToolContext {
  uid: string;
  run: AssistantRun;
  tz: string;
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: JsonSchema;
  rung: Rung;
  // Rung after prepare(), when it depends on the input (HerNest's own
  // calendar is auto; a real calendar is propose).
  rungFor?: (input: Record<string, unknown>) => Rung;
  // Never offered to the model (undo handlers).
  internal?: boolean;
  // Read-only tools never change anything; the eval and the trace use this.
  readOnly?: boolean;
  // Ends the model's turn (the user has to answer: a choice).
  endsTurn?: boolean;
  // One line for the action card: "Lunch at Maru Ramen · Fri 5 Dec, 1:00pm".
  preview?: (input: Record<string, unknown>, ctx: ToolContext) => string;
  // Extra lines for the card (where it goes, address, consequence).
  details?: (input: Record<string, unknown>, ctx: ToolContext) => string[];
  // Last chance to fill or check input before a proposal is stored.
  prepare?: (input: Record<string, unknown>, ctx: ToolContext) => Promise<Record<string, unknown> | ToolOutcome>;
  execute: (input: Record<string, unknown>, ctx: ToolContext & { idempotencyKey: string }) => Promise<ToolOutcome>;
}

// ── What the UI renders ──
export interface PlaceRecord {
  id: string; name: string; address: string;
  lat?: number; lng?: number; category?: string; mapsUrl?: string;
  distanceMeters?: number;
}

export interface ChoiceSet {
  id: string;
  prompt: string;
  options: { id: string; label: string; detail?: string; placeId?: string; mapsUrl?: string }[];
  chosenId?: string;
}

export type ProposalState = "pending" | "approved" | "done" | "declined" | "failed";

export interface Proposal {
  id: string;
  tool: string;
  rung: Rung;
  input: Record<string, unknown>;
  title: string;
  details: string[];
  state: ProposalState;
  idempotencyKey: string;
  outcome?: ToolOutcome;
  createdAt: number;
}

// A message she sends herself (Cleo never sends it).
export interface MessageDraft { channel: "email" | "text"; to?: string; address?: string; subject?: string; body: string }

export interface DoneAction {
  id: string;
  tool: string;
  summary: string;
  draft?: MessageDraft;
  undo?: UndoSpec;
  undone?: boolean;
  link?: string;
}

export type RunState =
  | "understanding" | "working" | "awaiting_choice" | "awaiting_confirmation"
  | "executing" | "completed" | "needs_user_input" | "permission_required"
  | "execution_failed" | "cancelled";

export interface TraceEntry {
  at: number;
  kind: "model" | "tool" | "proposal" | "approve" | "undo" | "error";
  name?: string;
  ms?: number;
  status?: string;
  note?: string;
}

export interface AssistantRun {
  id: string;
  uid: string;
  createdAt: number;
  updatedAt: number;
  goal: string;                 // the request that started it, trimmed
  state: RunState;
  places: Record<string, PlaceRecord>;
  choices: ChoiceSet[];
  proposals: Proposal[];
  done: DoneAction[];
  trace: TraceEntry[];
  versions: { prompt: string; tools: string; model?: string };
}

// What one agent turn hands back to the screen.
export interface AgentTurnExtras {
  runId: string;
  choices?: ChoiceSet;
  proposals: Proposal[];
  done: DoneAction[];
}
