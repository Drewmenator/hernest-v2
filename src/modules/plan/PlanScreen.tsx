import React, { useState, useEffect, useMemo, useRef } from "react";
import { trackEvent } from "../../core/analytics";
import { T, F, S, TYPE, ATMOS, ATMOS_TEXT2, alpha, rem } from "../../config/theme";
import { useStore } from "../../core/store";
import { Card, PageTitle, Pill, Button, Input, AIBadge, Emoji, GlowCard, Headline, ProgressRing, EmptyState, Segmented, CheckBox, StatusChip, SectionHeader, ListRow, TextButton } from "../../shared/components";
import { PlusIcon, SparkleIcon } from "../../shared/components/Icons";
import { todayLocal } from "../../core/dateAwareness";
import { saveData, loadData } from "../../core/firebase";
import { subscribeItems, createItem, updateItem, removeItem } from "../../core/householdItems";
import { ownershipView, type OwnedTask } from "../../core/taskOwnership";
import { otherAdults, currentWho, proposeNewTask, answerTask, setTaskDone, takeBack, askAgainTask, answerHandoff, takeBackHandoff, askAgainHandoff } from "../../core/taskActions";
import { askedOfMe, askedByMe, partnerLine, askerLine, askerStatus, loopDetail, type LoopItem, type HandoffLead } from "../../core/partnerLoop";
import { AskActions } from "./AskActions";
import { HandoffSheet } from "./HandoffSheet";
import { normalizeName } from "../../core/familyPeople";
import { formatRemindAt, parseRemindAt, remindAtDate, toRemindAt } from "../../core/taskReminders";
import { ai } from "../../core/ai";
import { s } from "../../core/aiSchema";
import { bus } from "../../core/events";
import { buildMemoryContextV2 } from "../../core/memoryServiceV2";
import toast from "react-hot-toast";
import { onEnterSpace } from "../../shared/utils/a11y";
import { WeekView } from "./WeekView";
import { SchoolCalendarUpload } from "./SchoolCalendarUpload";
import { DAYS_OF_WEEK, PLAN_TAB_KEY, weekDates, choresToTasks, choreIdOf, familyDinnersToPlan, doneTodayCount, planProgress, type Chore, type FamilyDinner } from "./planHelpers";
import type { Person } from "../../core/familyPeople";
import { ensurePeopleMerged } from "../../core/familyPeopleSync";
import type { CalEvent } from "./useCalendarEvents";
import { FromPhoto } from "../capture/FromPhoto";

// ── Types per blueprint ────────────────────────────────────────────
interface Task extends OwnedTask {
  id: string; title: string;
  category: "family"|"work"|"home"|"travel"|"personal"|"School";
  priority: "must"|"nice"|"critical"|"high"|"medium"|"low";
  status: "pending"|"completed";
  source: "manual"|"cleo"|"school"|"trip"|"chore";
  energyRequired: "high"|"medium"|"low";
  userConfirmed: boolean;
  dueDate?: string; estimatedMinutes?: number;
  remindAt?: string;    // local "YYYY-MM-DDTHH:mm": alerts the person the task belongs to
  createdAt: number;
  who?: string;         // chores: who does it
  isChore?: boolean;    // a chore record (users/{owner}/chores), not a task
  captureId?: string;   // the Fridge Door photo this task was read from
}

interface SchoolEvent {
  id: string; title: string; date: string; child?: string;
  type: "academic"|"sport"|"social"|"parent-evening"|"trip"|"deadline";
  requiresAction: boolean;
  actionType?: "permission-slip"|"payment"|"rsvp"|"supply-list"|"costume";
  actionDeadline?: string; notes?: string;
}

interface ShoppingItem { item: string; quantity: string; category: "produce"|"protein"|"pantry"|"dairy"|"frozen"|"other"; checked: boolean; }
interface DayMeal { date: string; dayName: string; breakfast?: string; lunch?: string; dinner: string; snack?: string; prepNotes?: string; prepTime?: number; }
interface MealPlan { days: DayMeal[]; shoppingList: ShoppingItem[]; generatedAt: number; fromFamily?: boolean; }

const CATS = ["family","work","home","travel","personal"] as const;

// Re-read shared docs when the app comes back to the front, at most this often.
const RESUME_GAP_MS = 5 * 60 * 1000;

// Time stamp for completions (outside the component so it reads as an event-time value).
const stamp = () => Date.now();

// Friendly short date (e.g. "Jul 3") from an ISO yyyy-mm-dd string.
const fmtDate = (d: string) => { try { return new Date(d+"T00:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric"}); } catch { return d; } };

// ── Priority scoring per blueprint ─────────────────────────────────
function scoreTask(t: Task, energyPattern: string): number {
  let score = 0;
  const priorityScore: Record<string,number> = { must:80, nice:30, critical:100, high:75, medium:50, low:25 };
  score += priorityScore[t.priority] || 50;
  if (t.dueDate && t.dueDate < todayLocal()) score += 50; // overdue
  if (t.source === "school") score += 20;
  const h = new Date().getHours();
  const isMorning = h < 12;
  const isHighEnergy = energyPattern === "morning" && isMorning;
  if (t.energyRequired === "high" && isHighEnergy) score += 30;
  if (t.energyRequired === "low" && !isHighEnergy) score += 20;
  return score;
}

// Ownership labels as status chips (the words carry the meaning).
const R_CARD = 18;
const OWNERSHIP_STATUS: Record<string, "dueSoon" | "neutral" | "overdue" | "handled"> = { ask: "dueSoon", waiting: "neutral", warn: "overdue", ok: "handled", done: "handled" };

const ASK_CHIP = { waiting: "neutral", warn: "overdue", ok: "handled", done: "handled" } as const;
const INVITE_HINT_KEY = "hn_handoff_invite_hint";

const REMIND_INPUT: React.CSSProperties = { minHeight:36, padding:"6px 12px", borderRadius:99, border:`1px solid ${T.divider}`, background:T.surface, fontFamily:F.sans, fontSize:rem(16), color:T.text, outline:"none" };

export function PlanScreen() {
  const { user, profile } = useStore();
  const householdMembers = useStore(s => s.householdMembers);
  // Other adults with HerNest: giving them a task asks them first.
  const adults = useMemo(() => otherAdults(), [householdMembers, user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState(() => {
    try {
      const t = sessionStorage.getItem(PLAN_TAB_KEY);
      if (t) { sessionStorage.removeItem(PLAN_TAB_KEY); return t; }
    } catch { /* private mode */ }
    return "week";   // Plan opens on the Calendar
  });

  // Family doc: people (for "who"), chores, and the old Family dinner plan
  const [people, setPeople] = useState<Person[]>([]);
  const [chores, setChores] = useState<Chore[]>([]);
  const [familyDinners, setFamilyDinners] = useState<FamilyDinner[]>([]);
  const [who, setWho] = useState("");

  // Tasks
  const [tasks, setTasks]     = useState<Task[]>([]);
  const [nowMs, setNowMs]     = useState(stamp); // clock for "Not accepted yet", re-read on each update
  const [input, setInput]     = useState("");
  const [cat, setCat]         = useState<Task["category"]>("family");
  const [priority, setPriority] = useState<Task["priority"]>("must");
  const [energy]             = useState<Task["energyRequired"]>("medium");
  const [dueDate, setDueDate] = useState("");
  const [showAllOk, setShowAllOk] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [remindAt, setRemindAt] = useState("");     // "" = no reminder
  const [remindEdit, setRemindEdit] = useState<{ id: string; value: string } | null>(null);
  // Hand off: the event or task being passed to another adult (null = closed).
  const [handoffLead, setHandoffLead] = useState<HandoffLead | null>(null);
  const [loopBusy, setLoopBusy] = useState<string | null>(null);
  const [inviteHint, setInviteHint] = useState(() => { try { return localStorage.getItem(INVITE_HINT_KEY) !== "off"; } catch { return true; } });

  // School
  const [schoolEvents, setSchoolEvents] = useState<SchoolEvent[]>([]);
  const [newsletterText, setNewsletterText] = useState("");
  const [extracting, setExtracting] = useState(false);

  // Meals
  const [mealPlan, setMealPlan] = useState<MealPlan|null>(null);
  const [generatingMeals, setGeneratingMeals] = useState(false);
  const [showShopping, setShowShopping] = useState(false);
  const shoppingSave = useRef<Promise<void>>(Promise.resolve());

  const today = todayLocal();
  // Chores show alongside tasks, with who does them.
  const allTasks = useMemo(() => [...tasks, ...(choresToTasks(chores) as Task[])], [tasks, chores]);
  const pending = allTasks.filter(t=>t.status==="pending");
  // Who can do it: me, other adults with HerNest (asked first), everyone, then
  // family people (kids etc.) who aren't one of those adults.
  const whoOptions = useMemo(() => {
    const adultNames = new Set(adults.map(a => normalizeName(a.name)));
    return [
      { value: "", label: "Me" },
      ...adults.map(a => ({ value: `uid:${a.uid}`, label: a.name })),
      ...(people.length ? [{ value: "Everyone", label: "Everyone" }] : []),
      ...people.filter(m => !adultNames.has(normalizeName(m.name)) && !adultNames.has(normalizeName(m.name.split(" ")[0])))
        .map(m => ({ value: m.name, label: m.name })),
    ];
  }, [adults, people]);
  // Everyone's names, so "Leo" in two titles isn't taken to mean they belong together.
  const familyNames = useMemo(() => [...people.map(p => p.name), ...householdMembers.map(m => m.displayName), ...((profile?.kids as { name?: string }[] | undefined) || []).map(k => k?.name || "")].filter(Boolean), [people, householdMembers, profile?.kids]);
  const energyPattern = profile?.energyPattern || "morning";

  // Tasks and chores are live: an add, tick or delete on either phone shows on both.
  useEffect(() => {
    if (!user?.uid) return;
    const offTasks = subscribeItems<Task>(user.uid, "tasks", items => {
      setTasks([...items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));
      setNowMs(stamp());
    });
    const offChores = subscribeItems<Chore>(user.uid, "chores", items => setChores(items));
    return () => { offTasks(); offChores(); };
  }, [user?.uid]);

  // School, meals and family are read on open and again when the app comes
  // back to the front (at most every 5 minutes), so a partner's changes show.
  const [resumeTick, setResumeTick] = useState(0);
  useEffect(() => {
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < RESUME_GAP_MS) return;
      last = Date.now();
      setResumeTick(t => t + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    if (!user?.uid) return;
    let alive = true;
    loadData(user.uid, "school").then(d => { if(alive && d?.events) setSchoolEvents(d.events as SchoolEvent[]); });
    loadData(user.uid, "meals").then(d => { if(alive && d?.mealPlan) setMealPlan(d.mealPlan as MealPlan); });
    ensurePeopleMerged(user.uid).then(() => loadData(user.uid, "family")).then(d => {
      if (!alive) return;
      setPeople((d?.members as Person[]) || []);
      setFamilyDinners((d?.meals as FamilyDinner[]) || []);
    });
    return () => { alive = false; };
  }, [user?.uid, resumeTick]);

  // Each write touches one record only, so two people editing at once both keep their change.
  const uid = user?.uid;
  const saveFailed = (e: unknown) => { console.error("[Plan] save failed:", e); toast.error("Couldn't save. Try again."); };

  // ── Reminders ──────────────────────────────────────────────────────
  // A sensible first pick: the due date at 9:00 AM, or an hour from now.
  const defaultRemindAt = () => {
    const due = dueDate && dueDate >= today ? new Date(`${dueDate}T09:00`) : null;
    if (due && due.getTime() > Date.now()) return toRemindAt(due);
    const d = new Date(Date.now() + 3600000);
    d.setMinutes(0, 0, 0);
    return toRemindAt(d);
  };
  // null = fine; otherwise why the time can't be used.
  const remindProblem = (v: string) => {
    const d = remindAtDate(v);
    if (!d) return "Pick a date and time for the reminder.";
    if (d.getTime() <= Date.now()) return "Pick a time later than now.";
    return null;
  };
  // Notification permission is asked here, the first time she sets one.
  const afterReminderSet = async (v: string) => {
    toast.success(`Reminder set for ${formatRemindAt(v)}`);
    if (!uid) return;
    const { ensureReminderPermission } = await import("../../core/localNotifications");
    if (await ensureReminderPermission(uid) === false) {
      toast("Notifications are off, so this reminder can't alert you. You can turn them on in Settings.", { duration: 6000 });
    }
  };
  const saveReminder = async (t: Task, value: string) => {
    if (!uid) return;
    const v = value ? parseRemindAt(value) : null;
    if (value) {
      const problem = remindProblem(value);
      if (problem || !v) { toast.error(problem || "Pick a date and time for the reminder."); return; }
    }
    setRemindEdit(null);
    await updateItem(uid, "tasks", t.id, { remindAt: v || undefined }).catch(saveFailed);
    if (v) await afterReminderSet(v);
    else toast.success("Reminder removed");
  };

  // ── Add task with energy level per blueprint ───────────────────────
  const addTask = async () => {
    if (!input.trim()) return;
    const reminder = remindAt ? parseRemindAt(remindAt) : null;
    if (remindAt) {
      const problem = remindProblem(remindAt);
      if (problem || !reminder) { toast.error(problem || "Pick a date and time for the reminder."); return; }
    }
    const adult = who.startsWith("uid:") ? adults.find(a => `uid:${a.uid}` === who) : undefined;
    if (who && !adult) {
      const chore: Chore = { id: crypto.randomUUID(), title: input.trim(), assignedTo: who, done: false, ...(dueDate ? { dueDate } : {}), ...(uid ? { createdBy: uid } : {}) };
      setInput(""); setDueDate(""); setWho(""); setRemindAt("");
      if (uid) await createItem(uid, "chores", chore).catch(saveFailed);
      return;
    }
    const task: Task = {
      id: crypto.randomUUID(), title: input.trim(), category: cat,
      priority, status: "pending", source: "manual",
      energyRequired: energy, userConfirmed: true,
      ...(dueDate ? { dueDate } : {}),
      ...(reminder ? { remindAt: reminder } : {}),
      createdAt: Date.now(),
      ...(uid ? { createdBy: uid, createdByName: currentWho()?.name } : {}),
    };
    setInput(""); setDueDate(""); setWho(""); setRemindAt("");
    if (!uid) return;
    if (adult) {
      // Asked, not assigned: it counts as handled only once they say yes.
      // The reminder goes to their phone once they accept.
      const ok = await proposeNewTask(task, adult).catch(saveFailed);
      if (ok) toast.success(`Asked ${adult.name}. We'll show when they answer.`);
      return;
    }
    await createItem(uid, "tasks", task).catch(saveFailed);
    await bus.publish("plan.task.created", task, { userId: user!.uid, source: "plan" });
    if (reminder) await afterReminderSet(reminder);
  };

  // ── Confirm AI-extracted task per blueprint ────────────────────────
  const confirmTask = async (id: string) => {
    if (!uid) return;
    await updateItem(uid, "tasks", id, { userConfirmed: true }).catch(saveFailed);
    trackEvent("task_confirmed");
    toast.success("Task confirmed");
  };

  const toggleTask = async (id: string) => {
    if (!uid) return;
    const choreId = choreIdOf(id);
    if (choreId) {
      const c = chores.find(c => c.id===choreId);
      if (!c) return;
      await updateItem(uid, "chores", choreId, { done: !c.done }).catch(saveFailed);
      if (!c.done) toast.success("Chore done");
      return;
    }
    const t = tasks.find(t => t.id===id);
    if (!t) return;
    const completing = t.status !== "completed";
    const r = await setTaskDone(t, completing).catch(saveFailed);
    // Something another adult asked for: they hear that it's done.
    const asker = t.assigneeUid === uid && t.createdBy && t.createdBy !== uid ? (t.createdByName || "").split(" ")[0] : "";
    if (r && completing) toast.success(asker ? `Done. ${asker} will see it.` : "Task complete");
  };

  // ── Task ownership: answer, or follow up on an unanswered ask ──────
  // One ask or a whole hand-off: finish it, take it, or pass with a note.
  const respond = async (it: LoopItem, what: "done" | "yes" | "no", note = "") => {
    if (loopBusy) return;
    setLoopBusy(it.key);
    try {
      if (what === "done") {
        if (await setTaskDone(it.tasks[0], true)) toast.success(`Done. ${it.fromName} will see it.`);
      } else {
        const ok = it.handoffId
          ? (await answerHandoff(it.tasks, what === "yes", note)).length > 0
          : !!(await answerTask(it.tasks[0], what === "yes", note));
        if (ok) toast.success(what === "yes" ? `It's yours now. ${it.fromName} will see you've got it.` : `Passed back. ${it.fromName} will see it's with them.`);
      }
    } catch (e) { saveFailed(e); }
    finally { setLoopBusy(null); }
  };
  // The asker, after a no or a long silence: take it back, or ask again.
  const doItMyself = async (it: LoopItem) => {
    const ok = it.handoffId ? (await takeBackHandoff(it.tasks).catch(saveFailed))?.length : await takeBack(it.tasks[0]).catch(saveFailed);
    if (ok) toast.success(it.total > 1 ? "They're back on your list" : "It's on your list now");
  };
  const askAgain = async (it: LoopItem) => {
    const ok = it.handoffId ? (await askAgainHandoff(it.tasks).catch(saveFailed))?.length : await askAgainTask(it.tasks[0]).catch(saveFailed);
    if (ok) toast.success(`Asked ${it.toName} again`);
  };

  const deleteTask = async (id: string) => {
    if (!uid) return;
    const choreId = choreIdOf(id);
    if (choreId) { await removeItem(uid, "chores", choreId).catch(saveFailed); return; }
    await removeItem(uid, "tasks", id).catch(saveFailed);
  };

  // ── School newsletter extraction per blueprint ──────────────────────
  const extractFromNewsletter = async () => {
    if (!newsletterText.trim() || !user?.uid) return;
    setExtracting(true);

    try {
      const { extractSchoolEvents } = await import("../../core/schoolNewsletterService");
      const { events, allEvents, error } = await extractSchoolEvents(user.uid, newsletterText);
      // crisis_detected: the crisis sheet is already showing, no error toast.
      if (error) { if (error !== "crisis_detected") toast.error("Couldn't extract events"); setExtracting(false); return; }
      setSchoolEvents(allEvents as SchoolEvent[]);
      setNewsletterText("");

      // Auto-create tasks for action items per blueprint
      const actionTasks: Task[] = events.filter(e=>e.requiresAction).map(e => ({
        id: crypto.randomUUID(),
        title: `${e.actionType==="permission-slip"?"Sign permission slip":e.actionType||"Action needed"}: ${e.title}`,
        category: "family" as const,
        status: "pending" as const,
        priority: "high" as const,
        source: "school" as const,
        energyRequired: "medium" as const,
        userConfirmed: false, // needs confirmation per blueprint
        dueDate: e.actionDeadline || e.date,
        createdAt: Date.now(),
      }));

      if (actionTasks.length) await Promise.all(actionTasks.map(t => createItem(user.uid, "tasks", t)));

      toast.success(`Found ${events.length} events · ${events.filter(e=>e.requiresAction).length} need action`);
    } catch(e) { console.error('[Plan] newsletter parse:', e); toast.error("Couldn't read the newsletter. Try pasting plain text only."); }
    setExtracting(false);
  };

  // ── Meal plan per blueprint with structured format ─────────────────
  const generateMeals = async () => {
    setGeneratingMeals(true);
    const p = profile;
    // Only what she told us: no made-up defaults, and only food preferences from memory.
    const diet = p?.diet || "";
    const kidList = people.filter(m => m.role === "child");
    const kids = kidList.length
      ? kidList.map(k => k.name + (k.notes ? ` (${k.notes})` : "")).join(", ")
      : (p?.kids?.length ? String(p.kids.length) : "");
    const memCtx = user?.uid ? await buildMemoryContextV2(user.uid, { maxResults: 10, memoryTypes: ["preference"] }).catch(() => "") : "";

    const sys = `You are Cleo, a meal planner.
7 days Mon-Sun. Keep meal names under 6 words. prepTime is minutes. Shopping list max 25 items, categorized, all unchecked.
Consider: easier meals on busy weekdays, more elaborate on weekends.
Never include an ingredient named as an allergy or dislike anywhere in the notes below.`;
    const schema = s.object({
      days: s.array(s.object({
        dayName: s.enum(DAYS_OF_WEEK),
        breakfast: s.string(), lunch: s.string(), dinner: s.string(), snack: s.string(),
        prepNotes: s.string(), prepTime: s.integer("minutes"),
      })),
      shoppingList: s.array(s.object({
        item: s.string(), quantity: s.string(),
        category: s.enum(["produce","protein","pantry","dairy","frozen","other"]),
        checked: s.boolean(),
      })),
    });

    const prompt = [diet && `Diet: ${diet}.`, kids && `Kids: ${kids}.`, "Budget-conscious.", memCtx && `Food preferences: ${memCtx}`].filter(Boolean).join(" ");
    const result = await ai(sys, prompt, "meal_plan", [], { schema });

    if (!result.error) {
      try {
        const raw = JSON.parse(result.text);
        // Dates for this week, Monday to Sunday, in local time. (This used to
        // jump to next week when generated on a Sunday, and use UTC dates.)
        const week = weekDates();
        const days: DayMeal[] = (raw.days||[]).slice(0, 7).map((d: Omit<DayMeal, "date" | "dayName">, i: number) => ({ ...d, date: week[i], dayName: DAYS_OF_WEEK[i] }));

        const plan: MealPlan = { days, shoppingList: raw.shoppingList||[], generatedAt:Date.now() };
        setMealPlan(plan);
        if (user?.uid) {
          await saveData(user.uid, "meals", { mealPlan:plan });
          await bus.publish("plan.meal.generated", { days:7 }, { userId:user.uid, source:"plan" });
        }
        toast.success("Meal plan ready");
      } catch(e) { console.error('[Plan] meal plan parse:', e); toast.error("Meal plan didn't work. Tap try again."); }
    }
    setGeneratingMeals(false);
  };

  // Ticks one item. The saved plan is read again right before writing, so a
  // partner's ticks (or a newer plan) made since this screen loaded are kept.
  const toggleShoppingItem = async (index: number) => {
    if (!mealPlan) return;
    const target = mealPlan.shoppingList[index];
    if (!target) return;
    const checked = !target.checked;
    const sameItem = (i: ShoppingItem) => i.item === target.item && i.category === target.category;
    const tick = (plan: MealPlan): MealPlan => ({ ...plan, shoppingList: plan.shoppingList.map(i => sameItem(i) ? { ...i, checked } : i) });
    setMealPlan(p => p ? tick(p) : p);
    const owner = user?.uid;
    if (!owner) return;
    // One save at a time, so two quick taps can't undo each other.
    shoppingSave.current = shoppingSave.current.then(async () => {
      try {
        const saved = (await loadData(owner, "meals"))?.mealPlan as MealPlan | undefined;
        const updated = tick(saved?.shoppingList ? saved : mealPlan);
        setMealPlan(updated);
        await saveData(owner, "meals", { mealPlan:updated });
      } catch (e) { console.error("[Plan] shopping list save failed:", e); toast.error("Couldn't save. Try again."); }
    });
    await shoppingSave.current;
  };

  // Sort pending tasks by priority score per blueprint
  const sortedPending = [...pending].sort((a,b) => scoreTask(b,energyPattern) - scoreTask(a,energyPattern));

  // The loop between adults: what was asked of me (one line per ask or
  // hand-off), and what I asked with where it stands.
  const forMe = useMemo(() => askedOfMe(tasks, uid, nowMs), [tasks, uid, nowMs]);
  const iAsked = useMemo(() => askedByMe(tasks, uid, nowMs), [tasks, uid, nowMs]);
  const asksWaiting = forMe.filter(i => i.status === "waiting");
  const followUps = iAsked.filter(i => i.status === "declined" || i.stale);

  // Plan at a glance: what needs her OK first, then her own tasks by when.
  // Not on her own lists: asks she hasn't answered, things she asked someone
  // else to do (they have their own section), and asks she said no to.
  const viewOf = (t: Task) => (uid && !t.isChore ? ownershipView(t, uid, nowMs) : null);
  const elsewhere = new Set([...asksWaiting, ...iAsked].flatMap(i => i.tasks.map(t => t.id)));
  const needsOk = sortedPending.filter(t => !t.userConfirmed && !t.assigneeUid);
  const okIds = new Set(needsOk.map(t => t.id));
  const mine = sortedPending.filter(t => !okIds.has(t.id) && !elsewhere.has(t.id) && !(t.assigneeUid === uid && t.state === "declined"));
  const dueNow = mine.filter(t => t.dueDate && t.dueDate <= today);
  const comingUp = mine.filter(t => t.dueDate && t.dueDate > today).sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""));
  const anytime = mine.filter(t => !t.dueDate);
  const doneList = allTasks.filter(t => t.status === "completed");
  // The ring is today only, so it agrees with the "Today" list under Tasks.
  const ring = planProgress(dueNow.length, doneTodayCount(allTasks, today), mine.length - dueNow.length, needsOk.length + asksWaiting.length + followUps.length);
  const cleoSuggestions = needsOk;
  const OK_SHOWN = 3;

  // Meals: the saved plan, or Family's old dinner plan until a new one is made.
  const shownMealPlan: MealPlan | null = mealPlan || (familyDinnersToPlan(familyDinners) as MealPlan | null);
  const urgentSchool = schoolEvents.filter(e=>e.requiresAction).length;

  // One compact row per task: check it off, title, one line of detail.
  const taskRow = (t: Task, i: number) => {
    const own = viewOf(t);
    const doneNow = t.status === "completed";
    const late = !doneNow && !!t.dueDate && t.dueDate < today;
    const forWho = t.who || (t.assigneeUid && t.assigneeUid !== uid ? t.assigneeName : "");
    const bits = [
      forWho ? `For ${forWho}` : "",
      t.dueDate && !late ? (t.dueDate === today ? "Today" : `Due ${fmtDate(t.dueDate)}`) : "",
      t.category ? t.category.charAt(0).toUpperCase() + t.category.slice(1) : "",
    ].filter(Boolean).join(" · ");
    return (
      <ListRow key={t.id} divider={i > 0}
        leading={<CheckBox checked={doneNow} onToggle={()=>toggleTask(t.id)} label={doneNow ? `Mark ${t.title} not done` : `Mark ${t.title} done`} />}
        title={<span style={{ textDecoration:doneNow?"line-through":"none", color:doneNow?T.text2:T.text }}>{t.title}</span>}
        detail={<span style={{ display:"inline-flex", gap:6, alignItems:"center", flexWrap:"wrap" }}>
          {late && <StatusChip status="overdue">Was due {fmtDate(t.dueDate!)}</StatusChip>}
          {t.priority === "must" && !doneNow && <StatusChip status="neutral">Must do</StatusChip>}
          {own && own.tone !== "ok" && !doneNow && <StatusChip status={OWNERSHIP_STATUS[own.tone] || "neutral"}>{own.label}</StatusChip>}
          {own?.tone === "ok" && !doneNow && t.assigneeUid === uid && (
            <StatusChip status="neutral">{t.handoffTitle && !t.handoffLead ? `For ${t.handoffTitle}, from ${(t.createdByName || "them").split(" ")[0]}` : `${(t.createdByName || "Someone").split(" ")[0]} ${t.handoffId ? "handed you this" : "asked you"}`}</StatusChip>
          )}
          {doneNow && t.completedByName ? `Done by ${t.completedByName}` : bits}
          {!t.isChore && !doneNow && (
            <button onClick={()=>setRemindEdit(remindEdit?.id===t.id ? null : { id:t.id, value:t.remindAt || defaultRemindAt() })}
              aria-label={t.remindAt ? `Change reminder for ${t.title}` : `Add a reminder for ${t.title}`}
              style={{ background:"none", border:"none", padding:"2px 0", fontFamily:F.sans, fontSize:TYPE.support, fontWeight:600, color:t.remindAt?T.planInk:T.action, cursor:"pointer" }}>
              {t.remindAt ? `Reminder ${formatRemindAt(t.remindAt)}` : "Remind me"}
            </button>
          )}
          {/* Pass it (and what goes with it) to another adult. Only her own plain tasks. */}
          {!t.isChore && !doneNow && !t.assigneeUid && adults.length > 0 && (
            <button onClick={()=>setHandoffLead({ kind:"task", task:t })} aria-label={`Hand off ${t.title}`}
              style={{ background:"none", border:"none", padding:"2px 0", fontFamily:F.sans, fontSize:TYPE.support, fontWeight:600, color:T.action, cursor:"pointer" }}>
              Hand off
            </button>
          )}
          <FromPhoto captureId={t.captureId} />
        </span>}
        actions={remindEdit?.id===t.id ? <>
          <input type="datetime-local" aria-label="Reminder date and time" value={remindEdit.value} onChange={e=>setRemindEdit({ id:t.id, value:e.target.value })} style={REMIND_INPUT}/>
          <Button size="sm" onClick={()=>saveReminder(t, remindEdit.value)} style={{ width:"auto" }}>Save</Button>
          {t.remindAt && <Button size="sm" variant="secondary" onClick={()=>saveReminder(t, "")} style={{ width:"auto" }}>Remove</Button>}
          <Button size="sm" variant="secondary" onClick={()=>setRemindEdit(null)} style={{ width:"auto" }}>Cancel</Button>
        </> : undefined}
        trailing={<button onClick={()=>deleteTask(t.id)} aria-label={`Delete ${t.title}`} style={{ background:"none", border:"none", color:T.text2, cursor:"pointer", fontSize:20, width:36, height:36, flexShrink:0 }}>×</button>} />
    );
  };

  return (
    <div style={{ animation:"fadeUp .45s ease both" }}>
      <PageTitle collapse eyebrow={new Date().toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"})} title="Plan"/>

      {/* Plan's color is pale blue: today's progress as a ring */}
      <GlowCard tint="plan" reveal={false} style={{ padding:"16px 20px" }}>
        <div style={{ display:"flex", alignItems:"center", gap:S.lg }}>
          <ProgressRing value={ring.value} size={76} stroke={7} color={ATMOS.plan.chart} track={ATMOS.plan.chartSoft}>
            <span style={{ fontFamily:F.sans, fontSize:rem(18), fontWeight:800, color:T.text, fontVariantNumeric:"tabular-nums" }}>{ring.center}</span>
          </ProgressRing>
          <div style={{ minWidth:0 }}>
            <Headline size={21}>{ring.headline}</Headline>
            <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:ATMOS_TEXT2, margin:"4px 0 0" }}>{ring.detail}</p>
          </div>
        </div>
      </GlowCard>

      {/* School alert */}
      {urgentSchool > 0 && (
        <div role="status" style={{ background:T.warnBg, borderRadius:R_CARD, padding:"12px 16px", marginBottom:S.md, display:"flex", alignItems:"center", gap:S.sm }}>
          <StatusChip status="dueSoon">Needs you</StatusChip>
          <p style={{ fontFamily:F.sans, fontSize:rem(15), color:T.text, margin:0 }}>{urgentSchool} school item{urgentSchool>1?"s":""} need{urgentSchool>1?"":"s"} action</p>
        </div>
      )}

      <Segmented label="Plan views" value={tab as "tasks"|"week"|"school"|"meals"} onChange={v=>setTab(v)} options={[
        { id:"week", label:"Calendar" },
        { id:"tasks", label:"Tasks" },
        { id:"school", label:"School", badge: urgentSchool },
        { id:"meals", label:"Meals" },
      ]} />

      {/* ── TASKS TAB ──────────────────────────────────────────────── */}
      {tab==="tasks" && <>
        {/* Add task */}
        <Card>
          <div style={{ display:"flex", gap:8, marginBottom:(input.trim() || who !== "") ? 12 : 0 }}>
            <Input value={input} onChange={setInput} placeholder="Add a task" style={{ flex:1 }}/>
            <button onClick={addTask} disabled={!input.trim()} aria-label="Add task" style={{ width:48, height:48, borderRadius:12, background:input.trim()?T.action:T.divider, border:"none", color:T.onAction, cursor:input.trim()?"pointer":"not-allowed", flexShrink:0, display:"grid", placeItems:"center" }}><PlusIcon size={22} color={T.onAction} strokeWidth={2.4}/></button>
          </div>
          {/* The details appear once she starts typing, so the form stays one line until needed. */}
          {(input.trim() || who !== "") && <>
          {/* Priority — 2 levels */}
          <div style={{ display:"flex", gap:8, marginBottom:10 }}>
            {([{ id:"must", label:"Must do" }, { id:"nice", label:"Nice to do" }] as const).map(p=>(
              <button key={p.id} onClick={()=>setPriority(p.id)} aria-pressed={priority===p.id} style={{ flex:1, minHeight:44, padding:"10px", borderRadius:12, border:`1.5px solid ${priority===p.id?T.planInk:T.divider}`, background:priority===p.id?T.planBg:T.surface, color:priority===p.id?T.planInk:T.text, fontFamily:F.sans, fontSize:rem(14), fontWeight:priority===p.id?700:500, cursor:"pointer", touchAction:"manipulation" }}>
                {p.label}
              </button>
            ))}
          </div>
          {/* Category + date row */}
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", alignItems:"center" }}>
            {CATS.map(c=>(
              <Pill key={c} label={c.charAt(0).toUpperCase()+c.slice(1)} active={cat===c} onClick={()=>setCat(c)} color={T.planInk} />
            ))}
            <input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)} aria-label="Due date" style={{ minHeight:36, padding:"6px 12px", borderRadius:99, border:`1px solid ${T.divider}`, background:T.surface, fontFamily:F.sans, fontSize:rem(16), color:T.text, outline:"none" }}/>
          </div>
          {/* Reminder: an alert on her phone at this time (tasks only, not family chores) */}
          {(!who || who.startsWith("uid:")) && (
            <div style={{ display:"flex", gap:6, flexWrap:"wrap", alignItems:"center", marginTop:10 }}>
              {remindAt ? <>
                <span style={{ fontFamily:F.sans, fontSize:rem(14), fontWeight:600, color:T.text2 }}>Remind me:</span>
                <input type="datetime-local" aria-label="Reminder date and time" value={remindAt} onChange={e=>setRemindAt(e.target.value)} style={REMIND_INPUT}/>
                <Pill label="No reminder" onClick={()=>setRemindAt("")} color={T.planInk} />
              </> : (
                <Pill label="Remind me" onClick={()=>setRemindAt(defaultRemindAt())} color={T.planInk} />
              )}
            </div>
          )}
          {/* Who does it: another adult is asked first; kids and "Everyone" make a family chore */}
          {who.startsWith("uid:") && (
            <p style={{ fontFamily:F.sans, fontSize: rem(12), color:T.taupe, margin:"8px 0 0" }}>They'll be asked to accept or decline. It shows as waiting until they say yes.</p>
          )}
          {whoOptions.length > 1 && (
            <div style={{ display:"flex", gap:6, flexWrap:"wrap", alignItems:"center", marginTop:10 }}>
              <span style={{ fontFamily:F.sans, fontSize:rem(14), fontWeight:600, color:T.text2 }}>Who:</span>
              {whoOptions.map(o=>(
                <Pill key={o.value||"me"} label={o.label} active={who===o.value} onClick={()=>setWho(o.value)} color={T.planInk} />
              ))}
            </div>
          )}
          </>}
        </Card>

        {/* Asked of you: one line per ask or hand-off, answered in one tap */}
        {asksWaiting.length > 0 && (
          <section aria-label="Asked of you">
            <SectionHeader title={`Asked of you · ${asksWaiting.length}`} />
            <Card style={{ padding:`${S.xs}px ${S.lg}px` }}>
              {asksWaiting.map((it, i) => (
                <ListRow key={it.key} divider={i > 0}
                  leading={<span aria-hidden="true" style={{ width:36, height:36, borderRadius:11, background:T.planBg, display:"grid", placeItems:"center", flexShrink:0, fontFamily:F.sans, fontWeight:700, fontSize:15, color:T.planInk }}>{it.fromName.charAt(0).toUpperCase()}</span>}
                  title={partnerLine(it)}
                  detail={<>
                    {loopDetail(it, today)}
                    {it.total > 1 && <span style={{ display:"block", marginTop:2 }}>{it.tasks.map(t => t.title).join(" · ")}</span>}
                    {it.note && <span style={{ display:"block", marginTop:2, color:T.text }}>“{it.note}”</span>}
                  </>}
                  actions={<AskActions waiting handoff={!!it.handoffId} fromName={it.fromName} busy={loopBusy === it.key}
                    onDone={()=>respond(it, "done")} onAccept={()=>respond(it, "yes")} onDecline={note=>respond(it, "no", note)} />} />
              ))}
            </Card>
          </section>
        )}

        {/* Needs your OK: tasks Cleo pulled out for her to add or dismiss */}
        {needsOk.length > 0 && (
          <section aria-label="Needs your OK">
            <SectionHeader title={`Needs your OK · ${needsOk.length}`}
              action={cleoSuggestions.length > 1 ? "Add all from Cleo" : undefined}
              onAction={() => cleoSuggestions.forEach(t => confirmTask(t.id))} />
            <Card style={{ padding:`${S.xs}px ${S.lg}px` }}>
              {(showAllOk ? needsOk : needsOk.slice(0, OK_SHOWN)).map((t, i) => (
                <ListRow key={t.id} divider={i > 0}
                  leading={<span aria-hidden="true" style={{ width:36, height:36, borderRadius:11, background:T.cleoBg, display:"grid", placeItems:"center", flexShrink:0 }}>
                    <SparkleIcon size={18} color={T.action} filled/>
                  </span>}
                  title={t.title}
                  detail={`Cleo suggested this${t.dueDate ? ` · due ${fmtDate(t.dueDate)}` : ""}`}
                  trailing={
                    <div style={{ display:"flex", gap:4, flexShrink:0 }}>
                      <Button size="sm" variant="gentle" onClick={()=>confirmTask(t.id)} style={{ width:"auto" }} ariaLabel={`Add ${t.title} to your list`}>Add</Button>
                      <button onClick={()=>deleteTask(t.id)} aria-label={`Dismiss ${t.title}`} style={{ width:40, height:40, border:"none", background:"none", color:T.text2, fontSize:20, cursor:"pointer" }}>×</button>
                    </div>
                  } />
              ))}
              {needsOk.length > OK_SHOWN && (
                <div style={{ borderTop:`1px solid ${T.divider}` }}>
                  <TextButton onClick={()=>setShowAllOk(v=>!v)}>{showAllOk ? "Show fewer" : `Show ${needsOk.length - OK_SHOWN} more`}</TextButton>
                </div>
              )}
            </Card>
          </section>
        )}

        {/* You asked: what she asked another adult to do, and where it stands */}
        {iAsked.length > 0 && (
          <section aria-label="You asked">
            <SectionHeader title={`You asked · ${iAsked.length}`} />
            <Card style={{ padding:`${S.xs}px ${S.lg}px` }}>
              {iAsked.map((it, i) => {
                const st = askerStatus(it, nowMs);
                const follow = it.status === "declined" || it.stale;
                return (
                  <ListRow key={it.key} divider={i > 0}
                    leading={<span aria-hidden="true" style={{ width:36, height:36, borderRadius:"50%", background:T.householdBg, display:"grid", placeItems:"center", flexShrink:0, fontFamily:F.sans, fontWeight:700, fontSize:15, color:T.householdInk }}>{it.toName.charAt(0).toUpperCase()}</span>}
                    title={<span style={{ color:it.status === "done" ? T.text2 : T.text }}>{askerLine(it)}</span>}
                    detail={<>
                      <span style={{ display:"inline-flex", gap:6, alignItems:"center", flexWrap:"wrap" }}>
                        <StatusChip status={ASK_CHIP[st.tone]}>{st.label}</StatusChip>
                        {it.status !== "done" && loopDetail(it, today)}
                      </span>
                      {it.declineNote && <span style={{ display:"block", marginTop:4, color:T.text }}>“{it.declineNote}”</span>}
                    </>}
                    actions={follow ? <>
                      <Button size="sm" onClick={()=>doItMyself(it)} style={{ width:"auto" }}>{it.total > 1 ? "Take it back" : "I'll do it"}</Button>
                      <Button size="sm" variant="secondary" onClick={()=>askAgain(it)} style={{ width:"auto" }}>Ask again</Button>
                    </> : undefined} />
                );
              })}
            </Card>
          </section>
        )}

        {/* On her own: a gentle nudge that the load can be shared */}
        {adults.length === 0 && inviteHint && pending.length > 0 && (
          <Card style={{ padding:`${S.md}px ${S.lg}px` }}>
            <p style={{ fontFamily:F.sans, fontSize:TYPE.body, fontWeight:600, color:T.text, margin:0 }}>Doing this with someone?</p>
            <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:"4px 0 0", lineHeight:1.45 }}>Invite your partner and you can hand things over with one tap, and see when they're done.</p>
            <div style={{ display:"flex", gap:S.md }}>
              <TextButton onClick={()=>useStore.getState().setActiveTab("family")}>Invite your partner</TextButton>
              <TextButton color={T.text2} onClick={()=>{ setInviteHint(false); try { localStorage.setItem(INVITE_HINT_KEY, "off"); } catch { /* private mode */ } }}>Not now</TextButton>
            </div>
          </Card>
        )}

        {mine.length === 0 && needsOk.length === 0 && asksWaiting.length === 0 && iAsked.length === 0 && (
          <EmptyState tint="plan" title="Your list is clear" body="Add a task above, or ask Cleo to pull tasks out of a message." />
        )}

        {([["Today", dueNow], ["Coming up", comingUp], ["Anytime", anytime]] as const).map(([title, list]) => list.length > 0 && (
          <section key={title} aria-label={title}>
            <SectionHeader title={`${title} · ${list.length}`} />
            <Card style={{ padding:`${S.xs}px ${S.lg}px` }}>
              {list.map((t, i) => taskRow(t, i))}
            </Card>
          </section>
        ))}

        {doneList.length > 0 && (
          <section aria-label="Done">
            <SectionHeader title={`Done · ${doneList.length}`} action={showDone ? "Hide" : "Show"} onAction={()=>setShowDone(v=>!v)} />
            {showDone && <Card style={{ padding:`${S.xs}px ${S.lg}px` }}>{doneList.map((t, i) => taskRow(t, i))}</Card>}
          </section>
        )}
      </>}

      {/* ── WEEK TAB: calendar + school + chores, one list ─────────── */}
      {tab==="week" && (
        <WeekView
          people={people}
          chores={chores}
          schoolEvents={schoolEvents as unknown as CalEvent[]}
          tasks={tasks}
          onHandOff={adults.length > 0 ? setHandoffLead : undefined}
        />
      )}

      {handoffLead && <HandoffSheet lead={handoffLead} tasks={tasks} adults={adults} names={familyNames} onClose={()=>setHandoffLead(null)} />}

      {/* ── SCHOOL TAB ─────────────────────────────────────────────── */}
      {tab==="school" && <>
        <SchoolCalendarUpload people={people} />
        <Card>
          <p style={{ fontFamily:F.sans, fontSize: rem(14), fontWeight: 600, color:T.taupe, margin:"0 0 10px" }}>Paste newsletter text</p>
          <textarea value={newsletterText} onChange={e=>setNewsletterText(e.target.value)} placeholder="Paste your school newsletter here. Cleo will pull out the events, deadlines, permission slips, payments and things to do..." style={{ width:"100%", minHeight:120, background:T.sand, border:`1.5px solid ${T.linen}`, borderRadius:12, padding:"12px 14px", fontFamily:F.sans, fontSize:rem(16), color:T.esp, outline:"none", resize:"vertical", boxSizing:"border-box", marginBottom:12 }}/>
          <Button onClick={extractFromNewsletter} disabled={!newsletterText.trim()||extracting} variant="gold">
            <Emoji e="✦" size={14} /> {extracting?"Cleo is reading...":"Extract Events & Actions"}
          </Button>
        </Card>

        {schoolEvents.length>0 && (
          <Card>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
              <p style={{ fontFamily:F.sans, fontSize: rem(14), fontWeight: 600, color:T.taupe, margin:0 }}>SCHOOL EVENTS ({schoolEvents.length})</p>
              <AIBadge label="Extracted by Cleo"/>
            </div>
            {schoolEvents.map(e=>{
              const typeColors: Record<string,string> = { "parent-evening":T.blush, trip:T.gold, deadline:T.danger, sport:T.sage };
              return (
                <div key={e.id} style={{ padding:"12px 0", borderBottom:`1px solid ${T.linen}` }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
                    <div style={{ flex:1 }}>
                      <p style={{ fontFamily:F.sans, fontSize:rem(13), fontWeight:600, color:T.esp, margin:0 }}>{e.title}</p>
                      <p style={{ fontFamily:F.sans, fontSize: rem(12), color:T.taupe, margin:"2px 0 0" }}>
                        {new Date((e.date||"").includes("T")?e.date:(e.date||"")+"T00:00:00").toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"})}
                        {e.child?` · ${e.child}`:""}
                        {e.type && <span style={{ color:typeColors[e.type]||T.taupe }}> · {e.type}</span>}
                      </p>
                      {e.actionDeadline && e.actionDeadline!==e.date && (
                        <p style={{ fontFamily:F.sans, fontSize: rem(12), color:T.taupe, margin:"2px 0 0" }}>Needs action by {fmtDate(e.actionDeadline)}</p>
                      )}
                    </div>
                    {e.requiresAction && (
                      <span style={{ background:`${alpha(T.blush, 0.13)}`, color:T.blush, fontFamily:F.sans, fontSize: rem(14), fontWeight: 600, padding:"3px 8px", borderRadius:10, flexShrink:0 }}>
                        {e.actionType||"action"}
                      </span>
                    )}
                  </div>
                  {e.notes && <p style={{ fontFamily:F.sans, fontSize:rem(12), color:T.taupe, margin:"4px 0 0" }}>{e.notes}</p>}
                </div>
              );
            })}
          </Card>
        )}
      </>}

      {/* ── MEALS TAB per blueprint structured format ─────────────── */}
      {tab==="meals" && <>
        <Button onClick={generateMeals} disabled={generatingMeals} variant="gold" style={{ marginBottom:16 }}>
          <Emoji e="✦" size={14} /> {generatingMeals?"Planning your week...":"Plan This Week's Meals"}
        </Button>

        {shownMealPlan && <>
          {shownMealPlan.fromFamily && (
            <p style={{ fontFamily:F.sans, fontSize:rem(12), color:T.taupe, margin:"0 0 10px", lineHeight:1.5 }}>Your dinner plan from Family. Plan this week's meals to get a fresh plan with a shopping list.</p>
          )}
          {/* Day cards */}
          {shownMealPlan.days.map((day,i)=>{
            const isToday = day.date===today;
            return (
              <Card key={i}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
                  <p style={{ fontFamily:F.sans, fontSize: rem(14), fontWeight: 600, color:isToday?T.gold:T.taupe, margin:0 }}>{day.dayName}{isToday?" · TODAY":""}</p>
                  {day.prepTime && <span style={{ fontFamily:F.sans, fontSize: rem(12), color:T.taupe }}><Emoji e="⏱" size={13} /> {day.prepTime}min</span>}
                </div>
                {[
                  { label:"B", meal:day.breakfast, color:T.gold },
                  { label:"L", meal:day.lunch,     color:T.sage },
                  { label:"D", meal:day.dinner,    color:T.esp },
                  { label:"S", meal:day.snack,     color:T.taupe },
                ].filter(m=>m.meal).map(m=>(
                  <div key={m.label} style={{ display:"flex", gap:10, padding:"4px 0" }}>
                    <span style={{ fontFamily:F.sans, fontSize: rem(12), fontWeight:700, color:m.color, width:"0.875rem", flexShrink:0 }}>{m.label}</span>
                    <span style={{ fontFamily:F.sans, fontSize:rem(13), color:T.esp }}>{m.meal}</span>
                  </div>
                ))}
                {day.prepNotes && <p style={{ fontFamily:F.sans, fontSize: rem(12), color:T.taupe, margin:"8px 0 0", fontStyle:"italic" }}><Emoji e="💡" size={13} /> {day.prepNotes}</p>}
              </Card>
            );
          })}

          {/* Shopping list per blueprint with categories */}
          {mealPlan && mealPlan.shoppingList.length > 0 && <button onClick={()=>setShowShopping(!showShopping)} style={{ width:"100%", padding:"12px", background:T.esp, color:T.onAction, border:"none", borderRadius:14, fontFamily:F.sans, fontSize:rem(14), fontWeight:600, cursor:"pointer", marginBottom:showShopping?12:0, minHeight:48, touchAction:"manipulation" }}>
            <Emoji e="🛒" size={16} /> Shopping List ({mealPlan.shoppingList.length} items)
          </button>}

          {mealPlan && showShopping && (
            <Card>
              {(["produce","protein","pantry","dairy","frozen","other"] as const).map(cat=>{
                const items = mealPlan.shoppingList.filter(i=>i.category===cat);
                if (!items.length) return null;
                const catLabels = { produce:["🥦","Produce"], protein:["🥩","Protein"], pantry:["🥫","Pantry"], dairy:["🥛","Dairy"], frozen:["🧊","Frozen"], other:["📦","Other"] };
                return (
                  <div key={cat} style={{ marginBottom:12 }}>
                    <p style={{ fontFamily:F.sans, fontSize: rem(14), fontWeight: 600, color:T.taupe, margin:"0 0 6px", display:"flex", alignItems:"center", gap:6 }}><Emoji e={catLabels[cat][0]} size={15} /> {catLabels[cat][1]}</p>
                    {items.map((item,idx)=>{
                      const globalIdx = mealPlan.shoppingList.indexOf(item);
                      return (
                        <div key={idx} onClick={()=>toggleShoppingItem(globalIdx)} role="button" tabIndex={0} onKeyDown={onEnterSpace} aria-label={`Toggle bought: ${item.item}`} style={{ display:"flex", alignItems:"center", gap:10, padding:"6px 0", cursor:"pointer", touchAction:"manipulation" }}>
                          <div style={{ width:20, height:20, borderRadius:6, border:`2px solid ${item.checked?T.sage:T.linen}`, background:item.checked?T.sage:"transparent", flexShrink:0, display:"flex", alignItems:"center", justifyContent:"center", color:T.onAction, fontSize:12 }}>{item.checked?<Emoji e="✓" size={13} strokeWidth={2.4} />:""}</div>
                          <span style={{ fontFamily:F.sans, fontSize:rem(13), color:item.checked?T.taupe:T.esp, textDecoration:item.checked?"line-through":"none" }}>
                            {item.quantity} {item.item}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </Card>
          )}
        </>}

        {!shownMealPlan && !generatingMeals && (
          <Card>
            <p style={{ fontFamily:F.sans, fontSize:rem(14), color:T.taupe, textAlign:"center", padding:"20px 0", lineHeight:1.6 }}>
              Cleo will plan 7 days of meals based on your diet preferences, family size, and energy pattern, with a shopping list sorted by aisle.
            </p>
          </Card>
        )}
      </>}
    </div>
  );
}
