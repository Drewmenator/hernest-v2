// ─── What Cleo is doing, in plain words ─────────────────────────────
// The agent loop reports each tool call as it starts and ends. These pure
// helpers turn those into short, calm lines for the chat: "Checking your
// calendar…" while she works, "Added to Google Calendar: Dentist, Thu 3pm"
// once it's done.
import type { AgentStep } from "../../core/cleoAgent";

export type StepState = "running" | "done" | "waiting" | "failed";
export interface ChatStep {
  id: string; tool: string; label: string; state: StepState;
  // True when this step changed something (or left a card waiting), so a
  // failed turn is never blindly sent again on top of it.
  changed?: boolean;
}

interface ToolWords { doing: string; did: string; thing: string }

const WORDS: Record<string, ToolWords> = {
  get_events:            { doing: "Checking your calendar",       did: "Checked your calendar",       thing: "your calendar" },
  create_calendar_event: { doing: "Adding it to your calendar",   did: "Added to your calendar",      thing: "your calendar" },
  change_calendar_event: { doing: "Updating your calendar",       did: "Updated your calendar",       thing: "your calendar" },
  search_places:         { doing: "Looking for places",           did: "Found some places",           thing: "place search" },
  present_choices:       { doing: "Lining up your options",       did: "Options ready",               thing: "your options" },
  get_meal_plan:         { doing: "Checking your meal plan",      did: "Checked your meal plan",      thing: "your meal plan" },
  plan_meals:            { doing: "Planning your meals",          did: "Saved your meal plan",        thing: "your meal plan" },
  add_to_grocery_list:   { doing: "Adding to your grocery list",  did: "Added to your grocery list",  thing: "your grocery list" },
  update_bill:           { doing: "Updating your bills",          did: "Updated your bills",          thing: "your bills" },
  draft_message:         { doing: "Writing a draft",              did: "Draft ready",                 thing: "your draft" },
  add_task:              { doing: "Adding that to your plan",     did: "Added to your plan",          thing: "your plan" },
  complete_task:         { doing: "Ticking that off",             did: "Ticked it off",               thing: "your plan" },
  web_search:            { doing: "Searching the web",            did: "Searched the web",            thing: "the web" },
};
const FALLBACK: ToolWords = { doing: "Working on it", did: "Done", thing: "that" };

const wordsFor = (tool: string): ToolWords => WORDS[tool] || FALLBACK;

// Tools whose own result line is written for her eyes ("Added to Google
// Calendar: Dentist, Thu 10 Dec, 3:00pm"). The others get the fixed wording.
const SHOWS_RESULT = new Set(["create_calendar_event", "change_calendar_event", "add_task", "complete_task", "update_bill"]);

const MAX_LABEL = 90;

// The first sentence of a tool's result, without notes meant for the model.
export function resultLine(message: string): string {
  const first = message.split(" — ")[0].split(/(?<=[.!?])\s+/)[0] || "";
  return first.trim().replace(/[.!]+$/, "");
}

function startLabel(step: AgentStep): string {
  if (step.tool === "change_calendar_event") {
    return step.input?.action === "cancel" ? "Cancelling that event…" : "Moving that event…";
  }
  return `${wordsFor(step.tool).doing}…`;
}

function doneStep(step: AgentStep): { label: string; state: StepState; changed?: boolean } {
  const w = wordsFor(step.tool);
  if (step.proposedTitle) return { label: `Waiting for your OK: ${step.proposedTitle}`.slice(0, MAX_LABEL), state: "waiting", changed: true };
  switch (step.status) {
    case "ok": {
      const line = step.message && SHOWS_RESULT.has(step.tool) ? resultLine(step.message) : "";
      return { label: line && line.length <= MAX_LABEL ? line : w.did, state: "done", ...(step.message ? { changed: true } : {}) };
    }
    case "duplicate_detected":    return { label: "Already there, so nothing was added twice", state: "done" };
    case "no_results":            return { label: "Nothing found", state: "done" };
    case "ambiguous_result":      return { label: "Found more than one match", state: "done" };
    case "calendar_conflict":     return { label: "Spotted a clash", state: "done" };
    case "validation_failed":     return { label: "Needs a little more detail", state: "done" };
    case "offline_pending":       return { label: "Saved for when you're back online", state: "done" };
    case "permission_required":
    case "authorization_expired": return { label: `Couldn't get into ${w.thing}`, state: "failed" };
    case "provider_unavailable":  return { label: `Couldn't reach ${w.thing}`, state: "failed" };
    default:                      return { label: w.did, state: "done" };
  }
}

// Fold one event into the list: a start adds a line, its end rewrites it.
export function applyStep(steps: ChatStep[], step: AgentStep): ChatStep[] {
  if (step.phase === "start") {
    if (steps.some(s => s.id === step.id)) return steps;
    return [...steps, { id: step.id, tool: step.tool, label: startLabel(step), state: "running" }];
  }
  const done = { id: step.id, tool: step.tool, ...doneStep(step) };
  return steps.some(s => s.id === step.id) ? steps.map(s => (s.id === step.id ? done : s)) : [...steps, done];
}

// A turn that ended (or broke) leaves nothing spinning.
export function settleSteps(steps: ChatStep[]): ChatStep[] {
  return steps.map(s => (s.state === "running" ? { ...s, label: wordsFor(s.tool).did, state: "done" as StepState } : s));
}

// The one line shown when the steps are folded away.
export function stepsSummary(steps: ChatStep[]): string {
  if (!steps.length) return "";
  const lead = steps.find(s => s.state === "failed") || steps[steps.length - 1];
  const more = steps.length - 1;
  return more > 0 ? `${lead.label} and ${more} more step${more > 1 ? "s" : ""}` : lead.label;
}

// Did this turn already change something, or leave a card waiting?
export const changedSomething = (steps: ChatStep[]): boolean => steps.some(s => s.changed);
