// ─── getCleoContext(): the one place Cleo's context is loaded ─────
// Loads the household's data once (through the 1-minute session cache),
// renders it with renderCleoContext (privacy rules applied there), and works
// out the household state once for both the tone addendum and the response
// validator. Before Phase 2 each message loaded the data three times.
import { loadModule } from "../contextRetrieval";
import { loadData } from "../firebase";
import { todayLocal } from "../dateAwareness";
import { currencySymbol } from "../../shared/utils/money";
import { renderCleoContext, focusFor, type CleoContextData, type ContextFocus } from "./context";
import type { HouseholdStateResult } from "../household/householdStateEngine";

export interface CleoContext {
  text: string;
  sections: string[];
  focus: ContextFocus;
  memoriesUsed: number;
  state: HouseholdStateResult | null;
  stateAddendum: string;
  assumptions: string[];
}

export async function getCleoContext(p: {
  userId: string;
  profile: Record<string, unknown>;
  message: string;
  intent: string;
  feature: string;
}): Promise<CleoContext> {
  const focus = focusFor(p.intent, p.feature);
  const safe = <T,>(x: Promise<T>) => x.catch(() => null);

  const [family, calendar, school, tasks, bills, memory, trips, google, iphone, wellness, stateBits] = await Promise.all([
    safe(loadModule(p.userId, "family")),
    safe(loadModule(p.userId, "calendar")),          // includes calendar_synced (contextRetrieval)
    safe(loadModule(p.userId, "school")),
    safe(loadModule(p.userId, "tasks")),
    safe(loadData(p.userId, "bills")),               // fresh: a bill just marked paid must show
    safe(loadModule(p.userId, "cleo_memory_v2")),
    focus === "planning" || focus === "money" ? safe(loadModule(p.userId, "trips")) : Promise.resolve(null),
    safe(import("./calendarTarget").then(m => m.googleWriteState(p.userId))),
    safe(import("../deviceCalendar").then(m => (m.deviceCalendarSupported() ? m.deviceCalendarConnected() : false))),
    // Body facts are health data: only loaded when she's asking about her wellbeing.
    focus === "wellbeing"
      ? safe(import("../contextBuilder").then(async m => m.bodyFactsFor(await (await import("../wellnessAutoTrack")).readWearable(p.userId))))
      : Promise.resolve(null),
    safe((async () => {
      const [{ buildAppContext }, se] = await Promise.all([import("../contextBuilder"), import("../household/householdStateEngine")]);
      const state = se.computeHouseholdState(await buildAppContext(p.userId, p.profile));
      return { state, addendum: se.buildStatePromptAddendum(state) };
    })()),
  ]);

  const adults = await import("../taskActions").then(m => m.otherAdults().map(a => a.name)).catch(() => undefined);
  const data: CleoContextData = {
    adults,
    profile: p.profile, family, calendar, school, tasks, bills, memory, trips,
    wellness: wellness || undefined,
    connections: { googleConnected: !!google?.connected, googleCanWrite: !!google?.canWrite, iphone: !!iphone },
  };
  const r = renderCleoContext(data, {
    today: todayLocal(), userId: p.userId, message: p.message, focus,
    currency: (() => { try { return currencySymbol(); } catch { return "$"; } })(),
  });

  const assumptions: string[] = [];
  if (!bills) assumptions.push("No bills set up yet");
  return {
    text: r.text, sections: r.sections, focus, memoriesUsed: r.memoriesUsed,
    state: stateBits?.state ?? null, stateAddendum: stateBits?.addendum ?? "", assumptions,
  };
}
