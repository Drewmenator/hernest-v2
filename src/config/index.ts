// ─── HerNest V2 Config ───────────────────────────────────────────

export const APP = {
  NAME: "HerNest",
  VERSION: "2.0.0",
  URL: "https://gethernest.com",
};

export const EMAILS = {
  PRIVACY: "support@gethernest.com",
  HELLO: "support@gethernest.com",
};

export const AI = {
  // Tier names, not model IDs: the server (api/_lib/claudeRequest.js) maps
  // each tier to the current model and ignores anything else.
  HAIKU: "haiku",
  SONNET: "sonnet",
  // Display-only mirror of the server's per-household daily limits
  // (api/_lib/aiUsage.js AI_HOUSEHOLD_DAILY_LIMIT / AI_PRO_HOUSEHOLD_DAILY_LIMIT).
  // The server enforces; keep these in sync.
  FREE_LIMIT: 60,
  PRO_LIMIT: 200,
};

export const FLAGS = {
  // ── Multi-login households (migration Step 1) ──
  // When true, household-scoped collections resolve to the shared household namespace
  // so partners read/write the same data. Safe for solo users (householdId === uid).
  HOUSEHOLD_IDENTITY: true,

  // ── Cleo v2 agent (Phase 2) ──
  // When true, Cleo chat runs a tool-use loop so she can take real actions
  // (add tasks, schedule events, complete tasks), not just answer. Falls back
  // to single-shot chat on any error. Disable via VITE_CLEO_AGENT="off".
  CLEO_AGENT:
    (((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CLEO_AGENT) as
      | string
      | undefined) !== "off",

  // ── Cleo streaming (perf / perceived speed) ──
  // When true, Cleo's reply streams token-by-token instead of arriving all at
  // once. Falls back to a normal call on any error. Disable via
  // VITE_CLEO_STREAMING="off".
  CLEO_STREAMING:
    (((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CLEO_STREAMING) as
      | string
      | undefined) !== "off",
} as const;

export const ROUTES = {
  HOME: "/",
  NORA: "/cleo",
  PLAN: "/plan",
  BUDGET: "/budget",
  THRIVE: "/thrive",
  STYLE: "/style",
  TRIPS: "/trips",
  CIRCLE: "/circle",
  PROFILE: "/profile",
  BRIEFING: "/briefing",
  ONBOARDING: "/onboarding",
  LOGIN: "/login",
};
