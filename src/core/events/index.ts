// ─── HerNest Event Bus ────────────────────────────────────────────
// Every module communicates through events.
// No module imports from another module directly.

import { getHouseholdId } from "../identity";
import { appendEvent } from "../eventLog";
import type { LoggedEvent } from "../db";

export type EventType =
  // Auth
  | "auth.user.signed_in"
  | "auth.user.signed_out"
  // Profile
  | "profile.updated"
  | "profile.goal.added"
  // Plan
  | "family.updated"
  | "plan.task.created"
  | "plan.task.completed"
  | "plan.task.deleted"
  | "plan.task.proposed"
  | "plan.task.accepted"
  | "plan.task.declined"
  | "plan.handoff.sent"
  | "plan.handoff.accepted"
  | "plan.handoff.declined"
  | "plan.handoff.completed"
  | "plan.calendar.event.added"
  | "plan.school.newsletter.parsed"
  | "plan.meal.generated"
  // Thrive
  | "thrive.sleep.logged"
  | "thrive.water.logged"
  | "thrive.mood.logged"
  | "thrive.habit.completed"
  | "thrive.score.generated"
  // Style
  | "style.outfit.generated"
  | "style.outfit.saved"
  | "style.preference.updated"
  // Trips
  | "trips.trip.created"
  | "partner.invite.sent"
  | "partner.invite.accepted"
  | "intelligence.insight.requested"
  | "account.deleted"
  | "settings.updated"
  | "briefing.invalidate"
  | "calendar.connected"
  | "calendar.synced"
  | "budget.receipts.found"
  | "trips.trip.approaching"
  | "trips.trip.completed"
  // Circle
  | "circle.checkin.due"
  | "circle.birthday.approaching"
  | "circle.contact.added"
  // Briefing
  | "briefing.generated"
  | "briefing.viewed"
  | "briefing.section.stale"
  // Cleo
  | "cleo.conversation.ended"
  | "cleo.task.extracted"
  | "cleo.crisis.detected"
  | "cleo.memory.updated"
  // System
  | "system.ai.limit.reached"
  | "system.sync.completed"
  | "system.offline"
  | "system.online";

export type EventVisibility = "private" | "partners" | "household" | "cleo_only";

export interface HerNestEvent<T = unknown> {
  id: string;
  type: EventType;
  timestamp: number;
  userId: string;
  payload: T;
  source: string; // which module fired it
  // ── migration Step 2: durable, household-scoped envelope (optional = back-compat) ──
  householdId?: string;
  actorUserId?: string;
  subjectMemberId?: string;
  occurredAt?: number;
  recordedAt?: number;
  visibility?: EventVisibility;
  confidence?: number;
  schemaVersion?: number;
}

// Privacy: only events about shared household things may be visible to the
// household or copied to the shared log (households/{id}/events), which every
// member can read. Everything else (Cleo chats, crisis alerts, mood, sleep,
// wellness, style, profile, memories, receipts) is private: it stays in this
// device's local log only. An allowlist, so a new event type is private until
// someone decides otherwise. Keep in sync with sharedEventType() in firestore.rules.
const SHARED_EVENT_PREFIXES = ["plan.", "trips.", "family.", "calendar.", "circle."];
const SHARED_EVENT_TYPES = new Set<string>(["partner.invite.accepted"]);

export function isSharedEventType(type: string): boolean {
  return SHARED_EVENT_TYPES.has(type) || SHARED_EVENT_PREFIXES.some(p => type.startsWith(p));
}

// The visibility an event actually gets: private types can never be widened.
export function effectiveVisibility(type: string, requested?: EventVisibility): EventVisibility {
  if (!isSharedEventType(type)) return requested === "cleo_only" ? "cleo_only" : "private";
  return requested ?? "household";
}

export function isHouseholdVisible(v: EventVisibility | undefined): boolean {
  return v === "household" || v === "partners";
}

// High-frequency / transient events we don't persist to the durable log.
const EPHEMERAL_EVENTS = new Set<EventType>([
  "system.online",
  "system.offline",
  "system.sync.completed",
  "briefing.viewed",
  "briefing.section.stale",
  "briefing.invalidate",
  "intelligence.insight.requested",
]);

// Household push: which shared actions are worth interrupting a partner for,
// and how to phrase them. Deliberately excludes high-frequency/low-signal
// events (e.g. every logged expense). Title is the actor's name (server-set).
type HouseholdPushPayload = {
  title?: string; text?: string; assigneeName?: string; destination?: string; name?: string;
  // Asks between adults: who it goes to, and the task's ownership fields.
  toUid?: string; note?: string; count?: number; handoffId?: string;
  createdBy?: string; completedBy?: string; assigneeUid?: string; state?: string;
} | null | undefined;
// summary returns null for "not worth a push". `to` sends it to one person
// (the asker or the person asked) instead of everyone else in the household.
// An entry with `to` is between two people: if the recipient isn't known,
// nothing is sent (it never falls back to telling the whole household).
export const HOUSEHOLD_PUSH: Partial<Record<EventType, { screen: string; summary: (p: HouseholdPushPayload) => string | null; to?: (p: HouseholdPushPayload) => string | undefined }>> = {
  "plan.task.created":          { screen: "plan",     summary: (p) => `added a task${p?.title || p?.text ? `: ${p.title || p.text}` : ""}` },
  // Task ownership: the person asked hears about it once (no repeat nudges),
  // and the asker hears the answer. Each goes to that one person only, not
  // to every adult in the household. Title is the actor's name.
  "plan.task.proposed":         { screen: "plan",     to: (p) => p?.toUid || p?.assigneeUid,
    summary: (p) => `asked you to: ${p?.title || "a task"}. Accept or decline in Plan.` },
  "plan.task.accepted":         { screen: "plan",     to: (p) => p?.toUid || p?.createdBy, summary: (p) => `said yes to: ${p?.title || "a task"}` },
  "plan.task.declined":         { screen: "plan",     to: (p) => p?.toUid || p?.createdBy,
    summary: (p) => `can't do: ${p?.title || "a task"}${p?.note ? ` ("${p.note}")` : ""}. It's back on your list.` },
  // The loop closes: the asker hears once, quietly, that it's done. Only for
  // something they asked another adult to do (never for anyone's own tasks);
  // parts of a hand-off stay quiet until the whole thing is finished.
  "plan.task.completed":        { screen: "plan",     to: (p) => p?.createdBy,
    summary: (p) => (p?.assigneeUid && p.state === "done" && p.createdBy && p.completedBy && p.createdBy !== p.completedBy && !p.handoffId
      ? `finished: ${p.title || "what you asked"}` : null) },
  "plan.handoff.sent":          { screen: "plan",     to: (p) => p?.toUid,
    summary: (p) => `handed you: ${p?.title || "something"}${(p?.count || 0) > 1 ? ` (${p!.count} things)` : ""}. Take it or pass in Plan.` },
  "plan.handoff.accepted":      { screen: "plan",     to: (p) => p?.toUid, summary: (p) => `has got it: ${p?.title || "what you handed over"}` },
  "plan.handoff.declined":      { screen: "plan",     to: (p) => p?.toUid, summary: (p) => `can't take: ${p?.title || "what you handed over"}${p?.note ? ` ("${p.note}")` : ""}. It's back with you.` },
  "plan.handoff.completed":     { screen: "plan",     to: (p) => p?.toUid, summary: (p) => `finished all of: ${p?.title || "what you handed over"}` },
  "plan.calendar.event.added":  { screen: "calendar", summary: (p) => `added to the calendar${p?.title ? `: ${p.title}` : ""}` },
  "trips.trip.created":         { screen: "trips",    summary: (p) => `started planning a trip${p?.destination || p?.name ? ` to ${p.destination || p.name}` : ""}` },
  "plan.school.newsletter.parsed": { screen: "plan",  summary: () => `added school events to the calendar` },
};

function toLoggedEvent(e: HerNestEvent): LoggedEvent {
  return {
    id: e.id,
    householdId: e.householdId ?? e.userId,
    type: e.type,
    source: e.source,
    actorUserId: e.actorUserId ?? e.userId,
    subjectMemberId: e.subjectMemberId,
    payload: (e.payload ?? {}) as Record<string, unknown>,
    visibility: effectiveVisibility(e.type, e.visibility),
    confidence: e.confidence ?? 1,
    occurredAt: e.occurredAt ?? e.timestamp,
    recordedAt: e.recordedAt ?? e.timestamp,
    schemaVersion: e.schemaVersion ?? 1,
  };
}

type Handler<T = unknown> = (event: HerNestEvent<T>) => void | Promise<void>;

class EventBus {
  private handlers = new Map<string, Set<Handler>>();

  subscribe<T = unknown>(type: EventType | "*", handler: Handler<T>): () => void {
    const key = type;
    if (!this.handlers.has(key)) this.handlers.set(key, new Set());
    this.handlers.get(key)!.add(handler as Handler);

    // Return unsubscribe function
    return () => this.handlers.get(key)?.delete(handler as Handler);
  }

  async publish<T = unknown>(
    type: EventType,
    payload: T,
    meta: {
      userId: string;
      source: string;
      subjectMemberId?: string;
      visibility?: EventVisibility;
      occurredAt?: number;
      confidence?: number;
    }
  ): Promise<void> {
    const now = Date.now();
    const event: HerNestEvent<T> = {
      id: crypto.randomUUID(),
      type,
      timestamp: now,
      userId: meta.userId,
      source: meta.source,
      payload,
      householdId: getHouseholdId() ?? meta.userId,
      actorUserId: meta.userId,
      subjectMemberId: meta.subjectMemberId,
      occurredAt: meta.occurredAt ?? now,
      recordedAt: now,
      visibility: effectiveVisibility(type, meta.visibility),
      confidence: meta.confidence ?? 1,
      schemaVersion: 1,
    };

    // ── Durable write-through (migration Step 2) — non-fatal, skips noise ──
    if (!EPHEMERAL_EVENTS.has(type)) {
      try {
        await appendEvent(toLoggedEvent(event as HerNestEvent));
      } catch (e) {
        console.error(`[EventBus] persist failed for ${type}:`, e);
      }
    }

    // ── Household push (best-effort) — tell partners about shared actions ──
    const hp = HOUSEHOLD_PUSH[type];
    if (hp && isHouseholdVisible(event.visibility)) {
      const summary = hp.summary(payload as HouseholdPushPayload);
      const to = hp.to?.(payload as HouseholdPushPayload);
      if (summary && to !== meta.userId && (to || !hp.to)) {
        import("../pushNotifications")
          .then((m) => m.notifyHousehold(summary, hp.screen, to))
          .catch(() => {});
      }
    }

    // Specific handlers
    const specific = this.handlers.get(type);
    if (specific) {
      for (const handler of specific) {
        try { await handler(event as HerNestEvent); } catch (e) {
          console.error(`[EventBus] Handler error for ${type}:`, e);
        }
      }
    }

    // Wildcard handlers
    const wildcard = this.handlers.get("*");
    if (wildcard) {
      for (const handler of wildcard) {
        try { await handler(event as HerNestEvent); } catch (e) {
          console.error(`[EventBus] Wildcard handler error:`, e);
        }
      }
    }
  }
}

// Singleton
export const bus = new EventBus();
