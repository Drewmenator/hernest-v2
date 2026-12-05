// ─── HerNest Connectivity Layer ───────────────────────────────────
// Subscribes to events from all modules and triggers cross-module actions.
// This is the "magic" — one change ripples everywhere.

// Dev-only logging: these logs carry household PII (moods, contacts,
// budget categories) and must not print in production/tester builds.
// Fired after the saved briefing is cleared; detail.reason says why
// ("calendar_changed", "sleep_logged", ...).
export const BRIEFING_CLEARED = "hn-briefing-cleared";

const dlog = import.meta.env.DEV ? console.log.bind(console) : () => {};

import { bus, type HerNestEvent } from "./events";
import { db } from "./db";
import { saveData, loadData } from "./firebase";
import { useStore } from "./store";

// Loose shapes for the stored docs and event payloads read here. Fields are
// optional because they come from Firestore / other modules unchecked.
type CalEvent = { id?: string; source?: string; [key: string]: unknown };
type Alert = { id?: string; [key: string]: unknown };
type SchoolEvent = { id?: string; title?: string; date?: string; type?: string };
type TermDate = { term?: string; start?: string; end?: string };
type FamilyMember = {
  id?: string; name?: string; role?: string; color?: string;
  schoolInfo?: { termDates?: TermDate[] };
};
type TripPayload = { id?: string; destination?: string; departureDate?: string; returnDate?: string };

export function initConnectivity(userId: string) {
  // Offline sync: replay queued writes on start / when back online (Step: real offline safety)
  import("./offlineSync").then(m => m.wireOfflineSync()).catch(() => {});


  // ── 1. MOOD LOGGED → Briefing tone changes ─────────────────────
  bus.subscribe("thrive.mood.logged", async (e: HerNestEvent<{ rating?: number; label?: string }>) => {
    const { rating, label } = e.payload;
    dlog("[Connectivity] mood logged:", label, rating);

    // Invalidate today's briefing so it regenerates with new tone
    await bus.publish("briefing.invalidate", { reason: "mood_changed", mood: label }, { userId, source: "connectivity" });

    // Update store so Cleo knows current mood
    const store = useStore.getState();
    if (store.profile) {
      store.updateProfile({ challenge: label === "overwhelmed" || label === "struggling" ? label : store.profile.challenge });
    }
  });

  // ── 2. NEWSLETTER PARSED → Calendar auto-updated ───────────────
  bus.subscribe("plan.school.newsletter.parsed", async (e: HerNestEvent<{ events?: unknown }>) => {
    const { events } = e.payload;
    dlog("[Connectivity] newsletter parsed, adding to calendar:", events);

    if (!events || events === 0) return;

    // Load school events and add to calendar
    const [schoolData, calendarData] = await Promise.all([
      loadData(userId, "school"),
      loadData(userId, "calendar"),
    ]);

    const schoolEvents = (schoolData?.events as SchoolEvent[]) || [];
    const calEvents = (calendarData?.events as CalEvent[]) || [];

    // Convert school events to calendar events
    const newCalEvents = schoolEvents
      .filter((e) => e.date)
      .map((e) => ({
        id: `school_${e.id}`,
        title: e.title,
        date: e.date,
        time: "",
        source: "school",
        type: e.type,
        color: "#E07B9A",
      }));

    // Merge avoiding duplicates
    const existingIds = new Set(calEvents.map((e) => e.id));
    const toAdd = newCalEvents.filter((e) => !existingIds.has(e.id));

    if (toAdd.length > 0) {
      const updated = [...calEvents, ...toAdd];
      await saveData(userId, "calendar", { events: updated });
      await bus.publish("calendar.synced", { added: toAdd.length, source: "school" }, { userId, source: "connectivity" });
      dlog(`[Connectivity] Added ${toAdd.length} school events to calendar`);
    }
  });

  // (3. Budget threshold alerts removed: the Budget screen was replaced by
  // Bills in Oct 2026 and its stored alerts could never update or clear.)

  // ── 4. TRIP CREATED → Calendar blocked ────────────────────────
  bus.subscribe("trips.trip.created", async (e: HerNestEvent<TripPayload>) => {
    const trip = e.payload;
    dlog("[Connectivity] trip created, blocking calendar:", trip.destination);

    if (!trip.departureDate || !trip.returnDate) return;

    const calendarData = await loadData(userId, "calendar");
    const calEvents = (calendarData?.events as CalEvent[]) || [];

    // Add trip to calendar as a multi-day event
    const tripEvent = {
      id: `trip_${trip.id}`,
      title: trip.destination,
      date: trip.departureDate,
      endDate: trip.returnDate,
      source: "trips",
      type: "trip",
      color: "#D4A574",
      allDay: true,
    };

    const existingIds = new Set(calEvents.map((e) => e.id));
    if (!existingIds.has(tripEvent.id)) {
      const updated = [...calEvents, tripEvent];
      await saveData(userId, "calendar", { events: updated });
      dlog(`[Connectivity] Trip ${trip.destination} added to calendar`);
    }
  });

  // ── 5. CIRCLE OVERDUE → Cleo context updated ──────────────────
  bus.subscribe("circle.checkin.due", async (e: HerNestEvent<{ contact?: string; daysSince: number }>) => {
    const { contact, daysSince } = e.payload;
    dlog("[Connectivity] circle checkin due:", contact, daysSince);

    // Store as alert for Home and Cleo
    const existing = await loadData(userId, "alerts") || {};
    const alerts = (existing.alerts as Alert[]) || [];
    const newAlert = {
      id: `circle_${contact}`,
      type: "circle",
      message: daysSince >= 999
        ? `Say hi to ${contact} when you have a moment`
        : `${contact} might love to hear from you — it's been ${daysSince} days`,
      severity: "low",
      createdAt: Date.now(),
      read: false,
    };
    // Replace existing circle alert for same contact
    const filtered = alerts.filter((a) => a.id !== `circle_${contact}`);
    await saveData(userId, "alerts", { alerts: [newAlert, ...filtered.slice(0, 9)] });
  });

  // ── 6. BRIEFING INVALIDATE → Clear cache ──────────────────────
  bus.subscribe("briefing.invalidate", async (e: HerNestEvent<{ reason?: string } | undefined>) => {
    dlog("[Connectivity] briefing invalidated:", e.payload);
    // Clear IndexedDB briefing cache so it regenerates
    try {
      await db.clearBriefing();
    } catch (e) { console.warn("[Connectivity] briefing cache clear failed:", e); }
    // Open screens decide whether to write a new one now (see BRIEFING_CLEARED).
    window.dispatchEvent(new CustomEvent(BRIEFING_CLEARED, { detail: { reason: e?.payload?.reason || "" } }));
  });

  // ── 7. TASK COMPLETED → Update Intelligence card ──────────────
  bus.subscribe("plan.task.completed", async (e) => {
    dlog("[Connectivity] task completed:", e.payload);
    // Trigger a subtle store update so Home re-renders
    window.dispatchEvent(new CustomEvent("hernest:data_updated", { detail: { module: "plan" } }));
  });

  // ── 9. PROFILE UPDATED → Clear briefing cache ─────────────────
  bus.subscribe("profile.updated", async () => {
    dlog("[Connectivity] profile updated — clearing briefing cache");
    try {
      await db.clearBriefing();
    } catch (e) { console.warn("[Connectivity] briefing cache clear failed:", e); }
  });

  // ── 10. NORA CRISIS DETECTED → Save care flag ─────────────────
  bus.subscribe("cleo.crisis.detected", async (e) => {
    dlog("[Connectivity] crisis detected — saving care flag");
    try {
      await saveData(userId, "alerts", {
        alerts: [{
          id: `crisis_${Date.now()}`,
          type: "crisis",
          message: "Cleo detected you may be struggling. Be gentle with yourself today.",
          severity: "high",
          createdAt: Date.now(),
          read: false,
        }]
      });
    } catch (e) { console.error("[Connectivity] CRISIS care-flag save failed:", e); }
  });

  // ── 11. STYLE PREFERENCE UPDATED → Invalidate briefing ────────
  bus.subscribe("style.preference.updated", async () => {
    try { await db.clearBriefing(); } catch (e) { console.warn("[Connectivity] briefing cache clear failed:", e); }
  });

  // ── 12. THRIVE SLEEP LOGGED → Update briefing context ─────────
  bus.subscribe("thrive.sleep.logged", async (e: HerNestEvent<{ hours: number }>) => {
    const { hours } = e.payload;
    if (hours < 6) {
      const existing = await loadData(userId, "alerts") || {};
      const alerts = (existing.alerts as Alert[]) || [];
      const alert = {
        id: "sleep_alert",
        type: "thrive",
        message: `Only ${hours}h sleep — Cleo will adjust your day accordingly`,
        severity: "low",
        createdAt: Date.now(),
        read: false,
      };
      await saveData(userId, "alerts", { alerts: [alert, ...alerts.filter((a) => a.id !== "sleep_alert").slice(0, 9)] });
    }
  });

  // ── 14. FAMILY UPDATED → Sync school calendars to main calendar ──
  bus.subscribe("family.updated", async () => {
    try {
      const familyData = await loadData(userId, "family");
      const members = (familyData?.members as FamilyMember[]) || [];
      const children = members.filter(m => m.role === "child" && m.schoolInfo);

      if (!children.length) return;

      const calendarData = await loadData(userId, "calendar");
      const existing = (calendarData?.events as CalEvent[]) || [];

      // Remove old school-term events
      const filtered = existing.filter((e) => e.source !== "school-term");

      // Add term dates from each child
      const newEvents: CalEvent[] = [];
      for (const child of children) {
        const si = child.schoolInfo;
        if (!si?.termDates?.length) continue;
        for (const td of si.termDates) {
          if (!td.start || !td.end) continue;
          newEvents.push({
            id: `term_${child.id}_${td.term}`,
            title: `${child.name} — ${td.term}`,
            date: td.start,
            endDate: td.end,
            source: "school-term",
            color: child.color || "#4CAF7D",
            child: child.name,
          });
          // Add term end as holiday
          newEvents.push({
            id: `holiday_${child.id}_${td.term}`,
            title: `${child.name} — ${td.term} ends`,
            date: td.end,
            source: "school-term",
            color: child.color || "#4CAF7D",
            child: child.name,
          });
        }
      }

      if (newEvents.length > 0) {
        await saveData(userId, "calendar", { events: [...filtered, ...newEvents] });
        dlog("[Connectivity] synced", newEvents.length, "school term events to calendar");
      }
    } catch(e) { console.error("[Connectivity] school calendar sync failed:", e); }
  });

  dlog("[Connectivity] Wired up for user:", userId);
}
