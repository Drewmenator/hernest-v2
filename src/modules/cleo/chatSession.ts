// ─── Today's chat, kept on this device ──────────────────────────────
// The conversation stays through the day, across tab switches and app
// restarts, and starts fresh on a new day. Stored per person in
// localStorage (cleared on sign-out, see core/signOut). Photos are never
// stored: only the text of each message and its cards.
import type { AgentTurnExtras } from "../../core/cleo/types";
import { todayLocal } from "../../core/dateAwareness";
import { settleSteps, type ChatStep } from "./steps";

export interface ExtractedTask { id: string; title: string; category: string; dueDate?: string; confidence: number; }

// A reply that didn't arrive. `retry` holds what to send again.
export interface ChatError {
  code: string;
  retry?: { text: string; modelText?: string; runId?: string; hadPhoto?: boolean };
}

export interface Msg {
  role: "user" | "assistant";
  content: string;
  type?: "text" | "task-suggestion" | "crisis";
  tasks?: ExtractedTask[];
  agent?: AgentTurnExtras;
  steps?: ChatStep[];   // what Cleo did to get to this reply
  saved?: string[];     // things she said yes to remembering, right after this reply
  error?: ChatError;
}

export const sessionKey = (uid: string) => `cleo_chat_${uid}`;
// Where the chat lived before it was kept across visits (sessionStorage).
export const legacySessionKey = (uid: string) => `cleo_session_${uid}`;

const MAX_SAVED = 80;

interface SavedSession { date: string; msgs: Msg[] }

const hasCards = (m: Msg) => !!m.agent && (!!m.agent.choices || m.agent.proposals.length > 0 || m.agent.done.length > 0);

// A message with nothing to show is never drawn (and never saved).
export function isBlank(m: Msg): boolean {
  return !String(m.content || "").trim() && !hasCards(m) && !(m.steps && m.steps.length);
}

export function serializeSession(msgs: Msg[], today: string = todayLocal()): string {
  const kept = msgs.filter(m => !isBlank(m)).slice(-MAX_SAVED);
  return JSON.stringify({ date: today, msgs: kept } satisfies SavedSession);
}

// Only today's chat comes back. Anything older, unreadable, or in the old
// shape (a plain list with no day) counts as nothing saved.
export function readSavedSession(raw: string | null, today: string = todayLocal()): Msg[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SavedSession | Msg[] | null;
    if (!parsed || Array.isArray(parsed)) return null;
    if (parsed.date !== today || !Array.isArray(parsed.msgs)) return null;
    const msgs = parsed.msgs
      .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .filter(m => !isBlank(m))
      .map(m => (m.steps ? { ...m, steps: settleSteps(m.steps) } : m));
    return msgs.length ? msgs : null;
  } catch { return null; }
}

// What Cleo is sent as the conversation so far: real turns only. A line that
// says a reply failed is ours, not hers, and an empty turn would be refused.
export function historyFor(msgs: Msg[], limit = 16): { role: "user" | "assistant"; content: string }[] {
  return msgs
    .filter(m => !m.error && String(m.content || "").trim())
    .slice(-limit)
    .map(m => ({ role: m.role, content: m.content }));
}
