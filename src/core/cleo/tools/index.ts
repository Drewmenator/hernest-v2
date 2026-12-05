// ─── The one tool registry ──────────────────────────────────────────
// Every tool Cleo can call lives here, with its rung. The server allowlist
// (api/_lib/claudeRequest.js ALLOWED_TOOLS) must contain exactly the
// model-facing names; registry.test.ts fails if they drift.
import type { ToolDef } from "../types";
import { addTask, completeTask, removeTask, reopenTask } from "./tasks";
import { getEvents, createCalendarEvent, deleteCalendarEvent } from "./calendar";
import { searchPlaces, presentChoices } from "./places";

export const REGISTRY: ToolDef[] = [
  addTask, completeTask,
  getEvents, createCalendarEvent,
  searchPlaces, presentChoices,
  // undo handlers
  removeTask, reopenTask, deleteCalendarEvent,
];

const BY_NAME = new Map(REGISTRY.map(t => [t.name, t]));
export const getTool = (name: string) => BY_NAME.get(name);

export const MODEL_TOOLS = REGISTRY.filter(t => !t.internal);

// What goes to the API: name, description, schema only.
export function toolsForModel(): { name: string; description: string; input_schema: unknown }[] {
  return MODEL_TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
}

export const TOOLS_VERSION = MODEL_TOOLS.map(t => t.name).join(",");
