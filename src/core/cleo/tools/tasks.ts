// ─── Task tools (ported from cleoAgent.ts, now with undo) ────────────
import { bus } from "../../events";
import { createItem, listItems, removeItem } from "../../householdItems";
import { reminderFromToolInput, formatRemindAt } from "../../taskReminders";
import type { ToolDef, ToolOutcome } from "../types";
import type { OwnedTask } from "../../taskOwnership";
import { DATE_PATTERN } from "../validate";

const ok = (message: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({ status: "ok", message, ...extra });

export const addTask: ToolDef = {
  name: "add_task",
  description:
    "Add a to-do item to the household Plan list. Use ONLY when the user explicitly asks to add, create, note down, or be reminded of a task/chore/errand. Do not use for questions or hypotheticals.",
  rung: "auto",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 200, description: "The task, phrased as a clear action (e.g. 'Call the dentist')" },
      dueDate: { type: "string", pattern: DATE_PATTERN, description: "Due date as YYYY-MM-DD if a date is given or implied (resolve relative dates like 'tomorrow' using today's date from the system prompt)" },
      priority: { type: "string", enum: ["critical", "high", "medium", "low"], description: "Priority; default medium" },
      category: { type: "string", enum: ["family", "work", "home", "travel", "personal", "School"], description: "Category; default personal" },
      remindAt: { type: "string", description: "Only when the user asks to be reminded at a time: the local date and time as YYYY-MM-DDTHH:mm (24-hour). Resolve relative times from the current date and time in the system prompt. 'Morning' = 09:00, 'afternoon' = 14:00, 'evening' = 18:00, 'tonight' = 20:00. If they give a day but no time, use 09:00." },
      askPerson: { type: "string", maxLength: 60, description: "First name of another adult in the household to ASK to take this task (e.g. 'Sam'). Only when the user explicitly says to give it to, ask, or assign it to that person. This only sends them a request; they accept or decline themselves. Omit for the user's own tasks and for kids." },
      alsoNeeded: { type: "array", maxItems: 5, items: { type: "string", maxLength: 200 }, description: "Only with askPerson, when she is handing over a whole situation (e.g. 'can Sam handle the dentist on Thursday'): the other small to-dos that belong to it and that she mentioned or clearly implied, each as a short action (e.g. 'Bring the insurance forms', 'Pick Leo up from school at 2'). They go to that person together with the task as ONE hand-off they take with one tap. Don't invent steps; omit for a single task." },
      note: { type: "string", maxLength: 280, description: "Only with askPerson: a short note she wants passed on with it (e.g. 'the forms are in the blue folder'). Omit otherwise." },
    },
    required: ["title"],
  },
  // Asking another adult reaches another person, so it's a card she
  // approves first; her own tasks are added straight away with Undo.
  rungFor: (i) => (i.askPerson ? "propose" : "auto"),
  async prepare(input) {
    const askName = String(input.askPerson || "").trim();
    if (!askName) return input;
    const { findAdult } = await import("../../taskActions");
    const adult = findAdult(askName);
    if (!adult) {
      return { status: "validation_failed", message: `${askName} isn't in her HerNest household, so Cleo can't send them a request. Offer to add it to her own list, or suggest she invites ${askName} from Your family.` };
    }
    return { ...input, askPerson: adult.name, askUid: adult.uid };
  },
  preview: (i) => (i.askPerson ? `Ask ${i.askPerson}: ${i.title}` : `Task: ${i.title}`),
  details: (i) => [
    ...(i.askPerson ? [`Sends ${i.askPerson} a request in HerNest. ${i.askPerson} accepts or declines.`] : []),
    ...(i.askPerson ? extrasOf(i).map(x => `With it: ${x}`) : []),
    ...(i.askPerson && i.note ? [`Note: ${i.note}`] : []),
    ...(i.dueDate ? [`Due ${i.dueDate}`] : []),
  ],
  async execute(input, { uid }) {
    const title = String(input.title || "").trim();
    if (!title) return { status: "validation_failed", message: "No task description was given." };
    const reminder = reminderFromToolInput(input);
    const task = {
      id: crypto.randomUUID(),
      title,
      createdBy: uid,
      category: (input.category as string) || "personal",
      priority: (input.priority as string) || "medium",
      status: "pending",
      source: "cleo",
      // AI-created tasks await user confirmation in Plan; "remind me at 3" is
      // her explicit ask, so it is saved confirmed.
      userConfirmed: !!reminder.remindAt,
      ...(input.dueDate ? { dueDate: String(input.dueDate) } : {}),
      ...(reminder.remindAt ? { remindAt: reminder.remindAt } : {}),
      createdAt: Date.now(),
    };
    const undo = { tool: "remove_task", input: { id: task.id } };
    // Cleo can ask another adult to take it, never accept on their behalf.
    if (input.askPerson && input.askUid) {
      const actions = await import("../../taskActions");
      const adult = { uid: String(input.askUid), name: String(input.askPerson) };
      // A whole situation (the task plus what goes with it): one hand-off
      // they take with one tap, tracked as "2 of 3 done" until it's finished.
      const extras = extrasOf(input);
      if (extras.length || input.note) {
        const { id: _id, createdAt: _at, ...fields } = task;
        void _id; void _at;
        const plan = await actions.sendHandoff({
          lead: { kind: "new", title, ...(input.dueDate ? { date: String(input.dueDate) } : {}), fields: { ...fields, userConfirmed: true } },
          extras, note: input.note ? String(input.note) : undefined, to: adult,
        });
        if (!plan) return { status: "permission_required", message: "Not signed in, so the hand-off couldn't be sent." };
        const n = plan.create.length;
        return ok(`Handed "${title}" to ${adult.name}${n > 1 ? ` with ${n - 1} more thing${n > 2 ? "s" : ""} that go with it` : ""}. It shows as "Waiting for ${adult.name}" until ${adult.name} takes it or passes; she'll see when each part is done. Never say ${adult.name} agreed.`,
          { undo: { tool: "remove_tasks", input: { ids: plan.create.map(t => t.id) } }, data: { taskId: plan.create[0]?.id, handoffId: plan.handoffId } });
      }
      const sent = await actions.proposeNewTask({ ...task, userConfirmed: true }, adult);
      if (!sent) return { status: "permission_required", message: "Not signed in, so the request couldn't be sent." };
      return ok(`Asked ${adult.name} to take "${title}"${input.dueDate ? ` (due ${input.dueDate})` : ""}. It shows as "Waiting for ${adult.name}" in Plan until ${adult.name} accepts or declines.${reminder.remindAt ? ` If they accept, their phone reminds them ${formatRemindAt(reminder.remindAt)}.` : ""}`, { undo, data: { taskId: task.id } });
    }
    await createItem(uid, "tasks", task);
    await bus.publish("plan.task.created", task, { userId: uid, source: "cleo" }).catch(() => {});
    if (reminder.remindAt) {
      const on = await import("../../localNotifications").then(m => m.ensureReminderPermission(uid)).catch(() => null);
      return ok(`Added task "${title}" and set a reminder for ${formatRemindAt(reminder.remindAt)}. Tell the user exactly when you'll remind them.${on !== false ? "" : " (Phone notifications are off on this device, so mention they can turn them on in Settings to get the alert.)"}`, { undo, data: { taskId: task.id } });
    }
    const note = reminder.problem ? ` No reminder was set: ${reminder.problem}. Ask the user for the time.` : "";
    return ok(`Added task "${title}"${input.dueDate ? ` (due ${input.dueDate})` : ""} — it's waiting for your confirmation in Plan.${note}`, { undo, data: { taskId: task.id } });
  },
};

// The extra to-dos of a hand-off, tidied (see add_task alsoNeeded).
function extrasOf(input: Record<string, unknown>): string[] {
  return (Array.isArray(input.alsoNeeded) ? input.alsoNeeded : [])
    .map(x => String(x || "").trim()).filter(Boolean).slice(0, 5);
}

export const completeTask: ToolDef = {
  name: "complete_task",
  description: "Mark an existing open task as done. Use when the user says they finished/completed/did a task. Match by the task's wording.",
  rung: "auto",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: { title: { type: "string", maxLength: 200, description: "The title (or a close substring) of the open task to complete" } },
    required: ["title"],
  },
  preview: (i) => `Done: ${i.title}`,
  async execute(input, { uid }) {
    const q = String(input.title || "").trim().toLowerCase();
    if (!q) return { status: "validation_failed", message: "I couldn't tell which task to complete." };
    const existing = await listItems<OwnedTask>(uid, "tasks");
    // Only act on an unambiguous match; otherwise ask instead of guessing.
    const matches = existing.filter((t) => t.status !== "completed" && String(t.title || "").toLowerCase().includes(q));
    if (matches.length === 0) return { status: "no_results", message: `I couldn't find an open task matching "${input.title}".` };
    if (matches.length > 1) return { status: "ambiguous_result", message: `A few tasks match "${input.title}": ${matches.slice(0, 3).map((t) => `"${t.title}"`).join(", ")}. Which one did you mean?` };
    const match = matches[0];
    const { setTaskDone } = await import("../../taskActions");
    await setTaskDone(match, true);
    return ok(`Marked "${match.title}" complete.`, { undo: { tool: "reopen_task", input: { id: match.id } } });
  },
};

// ── Undo handlers (never offered to the model) ──
export const removeTask: ToolDef = {
  name: "remove_task", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  async execute(input, { uid }) {
    await removeItem(uid, "tasks", String(input.id));
    return ok("Removed the task.");
  },
};

// Undo for a hand-off Cleo just sent: withdraws every task in it.
export const removeTasks: ToolDef = {
  name: "remove_tasks", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { ids: { type: "array", maxItems: 10, items: { type: "string" } } }, required: ["ids"] },
  async execute(input, { uid }) {
    const ids = (Array.isArray(input.ids) ? input.ids : []).map(String).filter(Boolean);
    await Promise.all(ids.map(id => removeItem(uid, "tasks", id)));
    return ok("Withdrew the hand-off.");
  },
};

export const reopenTask: ToolDef = {
  name: "reopen_task", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  async execute(input, { uid }) {
    const t = (await listItems(uid, "tasks")).find(x => x.id === input.id) as (Parameters<typeof import("../../taskActions").setTaskDone>[0] & { title?: string }) | undefined;
    if (!t) return { status: "no_results", message: "That task is gone." };
    const { setTaskDone } = await import("../../taskActions");
    await setTaskDone(t, false);
    return ok(`Reopened "${t.title}".`);
  },
};
