// ─── When a reply doesn't arrive ────────────────────────────────────
// Cleo says so in her own voice, inside the chat, and offers to try again
// when trying again can help.
export type ErrorKind = "offline" | "timeout" | "busy" | "daily_limit" | "signed_out" | "partial" | "unknown";

// `code` comes from the request ("timeout", "network_error", "http_502",
// "daily_limit_reached", ...). `changed` means the turn already did something
// before it broke, so sending it again could do it twice.
export function errorKind(code: string | undefined, opts: { online: boolean; changed?: boolean }): ErrorKind {
  if (opts.changed) return "partial";
  if (code === "daily_limit_reached") return "daily_limit";
  if (code === "burst_limit_reached") return "busy";
  if (code === "unauthenticated") return "signed_out";
  if (!opts.online || code === "network_error") return "offline";
  if (code === "timeout") return "timeout";
  return "unknown";
}

const LINES: Record<ErrorKind, { text: string; canRetry: boolean }> = {
  offline:     { text: "I can't get online right now. Your message is safe here, so try again once you're connected.", canRetry: true },
  timeout:     { text: "That took longer than it should have. Shall I try again?", canRetry: true },
  busy:        { text: "I need a moment to catch up. Give me a minute, then try again.", canRetry: true },
  daily_limit: { text: "We've reached today's limit for chats. I'll be ready again tomorrow.", canRetry: false },
  signed_out:  { text: "I lost track of who's signed in. Try again, and if that doesn't help, sign out and back in.", canRetry: true },
  partial:     { text: "I got part of the way, then something got in my way. What's listed above went through. Tell me what's left and I'll pick it up.", canRetry: false },
  unknown:     { text: "Something got in my way just then. Nothing was lost. Shall I try again?", canRetry: true },
};

export const errorLine = (kind: ErrorKind) => LINES[kind];
