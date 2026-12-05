// ─── Things to ask Cleo, picked for right now ───────────────────────
// The opening chips follow the time of day and what's coming up at home: a
// bill due soon, a birthday, a trip, a free evening. With nothing known
// yet, the time of day and a few steady defaults are shown.
import { daysUntilDue, autopayCovers, billIsFor, type Bill } from "../../core/bills";
import { daysUntilBirthday } from "../../core/dateAwareness";

export type StarterIcon = "today" | "tomorrow" | "bill" | "birthday" | "trip" | "evening" | "week" | "heart" | "vent" | "money";
export interface Starter { id: string; text: string; icon: StarterIcon }

export interface StarterContext {
  hour: number;                                   // 0-23, local
  bills?: { name: string; days: number }[];       // soonest first; negative days = overdue
  birthdays?: { name: string; days: number }[];   // soonest first
  trip?: { name: string; daysUntil: number };
  // Today's events when known. Left out while still loading, so "free
  // evening" is never a guess.
  eventsToday?: { time?: string }[];
  stress?: "low" | "moderate" | "high";
}

const DEFAULTS: Starter[] = [
  { id: "week",   text: "Help me plan my week",      icon: "week" },
  { id: "heart",  text: "I'm feeling overwhelmed",   icon: "heart" },
  { id: "money",  text: "Are our bills on track?",   icon: "money" },
  { id: "vent",   text: "I need to vent",            icon: "vent" },
];

function timeStarter(hour: number): Starter {
  if (hour < 12) return { id: "time", text: "What's on today?", icon: "today" };
  if (hour < 17) return { id: "time", text: "What's left for today?", icon: "today" };
  return { id: "time", text: "Get tomorrow sorted", icon: "tomorrow" };
}

function billStarter(b: { name: string; days: number }): Starter {
  const text = b.days < 0 ? `Help me sort out the ${b.name} bill`
    : b.days === 0 ? `Remind me to pay ${b.name} today`
    : b.days === 1 ? `Remind me to pay ${b.name} tomorrow`
    : `Remind me to pay ${b.name} before it's due`;
  return { id: "bill", text, icon: "bill" };
}

// From noon until early evening, with nothing timed from 5pm on.
function eveningIsFree(ctx: StarterContext): boolean {
  if (!ctx.eventsToday || ctx.hour < 12 || ctx.hour >= 19) return false;
  return !ctx.eventsToday.some(e => !!e.time && e.time >= "17:00");
}

export function pickStarters(ctx: StarterContext, max = 5): Starter[] {
  const out: Starter[] = [timeStarter(ctx.hour)];

  if (ctx.stress === "high") out.push(DEFAULTS[1]);

  const bill = ctx.bills?.[0];
  if (bill) out.push(billStarter(bill));

  const bday = ctx.birthdays?.[0];
  if (bday) {
    out.push({
      id: "birthday", icon: "birthday",
      text: bday.days === 0 ? `Ideas for ${bday.name}'s birthday today` : `Help me plan ${bday.name}'s birthday`,
    });
  }

  if (ctx.trip && ctx.trip.daysUntil >= 0 && ctx.trip.daysUntil <= 14) {
    out.push({ id: "trip", text: `What's left to sort before ${ctx.trip.name}?`, icon: "trip" });
  }

  if (eveningIsFree(ctx)) out.push({ id: "evening", text: "My evening is free. Any ideas?", icon: "evening" });
  else if (ctx.eventsToday && ctx.eventsToday.length >= 5 && ctx.hour < 17) {
    out.push({ id: "busy", text: "Help me get through today", icon: "today" });
  }

  for (const d of DEFAULTS) out.push(d);

  const seen = new Set<string>();
  return out.filter(s => (seen.has(s.id) ? false : (seen.add(s.id), true))).slice(0, Math.max(1, max));
}

// ── Reading the household for the chips ────────────────────────────

// Her bills due in the next few days or recently missed; ones autopay
// already covers are left out.
export function billsToMention(bills: Bill[], uid: string | undefined, now: Date = new Date(), withinDays = 3): { name: string; days: number }[] {
  return bills
    .filter(b => b && b.name && billIsFor(b, uid) && !autopayCovers(b, now))
    .map(b => ({ name: b.name.trim(), days: daysUntilDue(b, now) }))
    .filter((r): r is { name: string; days: number } => r.days != null && r.days <= withinDays && r.days >= -14)
    .sort((a, z) => a.days - z.days);
}

export function birthdaysToMention(people: { name?: string; birthDate?: string }[], now: Date = new Date(), withinDays = 14): { name: string; days: number }[] {
  return people
    .map(p => ({ name: String(p?.name || "").trim().split(/\s+/)[0], days: daysUntilBirthday(p?.birthDate, now) }))
    .filter((r): r is { name: string; days: number } => !!r.name && r.days != null && r.days >= 0 && r.days <= withinDays)
    .sort((a, z) => a.days - z.days);
}
