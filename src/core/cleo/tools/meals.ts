// ─── Meal plan and grocery list tools ────────────────────────────────
// Both live in the "meals" record ({ mealPlan: { days, shoppingList } }) that
// Plan → Meals shows. Each write reads the saved plan right before writing so
// a partner's ticks are kept, and every write can be undone.
import { loadData, saveData } from "../../firebase";
import type { ToolDef, ToolOutcome } from "../types";
import { DATE_PATTERN } from "../validate";

const CATEGORIES = ["produce", "protein", "pantry", "dairy", "frozen", "other"] as const;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface GroceryItem { item: string; quantity: string; category: string; checked: boolean; addedBy?: string }
export interface PlannedDay { date: string; dayName: string; breakfast?: string; lunch?: string; dinner: string; snack?: string; prepNotes?: string }
export interface MealPlanDoc { days: PlannedDay[]; shoppingList: GroceryItem[]; generatedAt: number; fromFamily?: boolean }

const ok = (message: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({ status: "ok", message, ...extra });
const norm = (s: unknown) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

async function readPlan(uid: string): Promise<MealPlanDoc> {
  const saved = (await loadData(uid, "meals"))?.mealPlan as MealPlanDoc | undefined;
  return {
    ...(saved || {}),
    days: Array.isArray(saved?.days) ? saved!.days : [],
    shoppingList: Array.isArray(saved?.shoppingList) ? saved!.shoppingList : [],
    generatedAt: saved?.generatedAt || Date.now(),
  };
}
const writePlan = (uid: string, plan: MealPlanDoc) => saveData(uid, "meals", { mealPlan: plan });

const dayNameOf = (date: string) => DAY_NAMES[new Date(`${date}T12:00:00`).getDay()];

// Pure: adds new items, skipping ones already on the list and not ticked off.
// A ticked item that's needed again is unticked rather than listed twice.
export function mergeGroceries(list: GroceryItem[], items: Array<{ item: string; quantity?: string; category?: string }>, uid?: string) {
  const out = list.map(i => ({ ...i }));
  const added: string[] = [], reopened: string[] = [], skipped: string[] = [];
  for (const raw of items) {
    const name = String(raw.item || "").trim();
    if (!name) continue;
    const existing = out.find(i => norm(i.item) === norm(name));
    if (existing && !existing.checked) { skipped.push(existing.item); continue; }
    if (existing) { existing.checked = false; reopened.push(existing.item); continue; }
    const category = CATEGORIES.includes(raw.category as typeof CATEGORIES[number]) ? String(raw.category) : "other";
    out.push({ item: name, quantity: String(raw.quantity || "").trim(), category, checked: false, ...(uid ? { addedBy: uid } : {}) });
    added.push(name);
  }
  return { list: out, added, reopened, skipped };
}

// Pure: sets meals on the given dates; other days stay as they were.
export function mergeDays(days: PlannedDay[], incoming: Array<Partial<PlannedDay> & { date: string }>) {
  const byDate = new Map(days.map(d => [d.date, { ...d }]));
  for (const d of incoming) {
    const prev = byDate.get(d.date);
    const next: PlannedDay = { ...(prev || { date: d.date, dayName: dayNameOf(d.date), dinner: "" }) };
    for (const k of ["breakfast", "lunch", "dinner", "snack", "prepNotes"] as const) {
      const v = String(d[k] ?? "").trim();
      if (v) next[k] = v;
    }
    byDate.set(d.date, next);
  }
  return [...byDate.values()].filter(d => d.dinner || d.breakfast || d.lunch).sort((a, b) => a.date.localeCompare(b.date));
}

export const getMealPlan: ToolDef = {
  name: "get_meal_plan",
  description: "Read the household's meal plan (meals by day) and the grocery list (items still to buy). Use before building a grocery list from the meal plan, or when she asks what's for dinner or what's on the list.",
  rung: "auto",
  readOnly: true,
  input_schema: { type: "object", additionalProperties: false, properties: {} },
  async execute(_input, { uid }) {
    const plan = await readPlan(uid);
    let days = plan.days;
    if (!days.length) {
      // Older dinner plans saved under Family still show in Plan → Meals.
      const fam = (await loadData(uid, "family").catch(() => null))?.meals;
      const { familyDinnersToPlan } = await import("../../../modules/plan/planHelpers");
      days = (familyDinnersToPlan(fam as never) as { days: PlannedDay[] } | null)?.days || [];
    }
    const meals = days.map(d => `${d.date} ${d.dayName}: ${[d.breakfast && `breakfast ${d.breakfast}`, d.lunch && `lunch ${d.lunch}`, d.dinner && `dinner ${d.dinner}`].filter(Boolean).join(", ")}`);
    const toBuy = plan.shoppingList.filter(i => !i.checked).map(i => `${i.item}${i.quantity ? ` (${i.quantity})` : ""}`);
    const bought = plan.shoppingList.filter(i => i.checked).map(i => i.item);
    return ok([
      meals.length ? `MEAL PLAN:\n${meals.join("\n")}` : "No meal plan saved.",
      toBuy.length ? `GROCERY LIST (to buy):\n${toBuy.join("\n")}` : "Grocery list is empty.",
      ...(bought.length ? [`ALREADY BOUGHT (ticked off, don't add again unless she asks): ${bought.join(", ")}`] : []),
    ].join("\n\n"));
  },
};

export const planMeals: ToolDef = {
  name: "plan_meals",
  description: "Save meals to the household meal plan (Plan → Meals) for specific dates. Use when she tells you what's for dinner on certain days or asks you to plan meals and agrees to your suggestions. Only the given dates change.",
  rung: "auto",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      days: {
        type: "array", maxItems: 14,
        items: {
          type: "object", additionalProperties: false,
          properties: {
            date: { type: "string", pattern: DATE_PATTERN, description: "YYYY-MM-DD" },
            dinner: { type: "string", maxLength: 80 },
            breakfast: { type: "string", maxLength: 80 },
            lunch: { type: "string", maxLength: 80 },
          },
          required: ["date"],
        },
      },
    },
    required: ["days"],
  },
  preview: (i) => `Meal plan: ${(i.days as unknown[] || []).length} day(s)`,
  async execute(input, { uid }) {
    const incoming = (Array.isArray(input.days) ? input.days : []) as Array<PlannedDay>;
    if (!incoming.length || !incoming.every(d => d && typeof d.date === "string")) return { status: "validation_failed", message: "No dated meals were given." };
    const plan = await readPlan(uid);
    const before = plan.days;
    const days = mergeDays(before, incoming);
    await writePlan(uid, { ...plan, days });
    const dates = incoming.map(d => d.date);
    return ok(`Saved meals for ${dates.join(", ")} in Plan → Meals.`, {
      undo: { tool: "restore_meal_days", input: { dates, previous: before.filter(d => dates.includes(d.date)) } },
    });
  },
};

export const addToGroceryList: ToolDef = {
  name: "add_to_grocery_list",
  description: "Add items to the household grocery list (Plan → Meals → Shopping List). Use when she asks to add groceries, or to turn the meal plan into a list (call get_meal_plan first, then add the ingredients, merged and with quantities). Items already on the list are skipped.",
  rung: "auto",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      items: {
        type: "array", maxItems: 40,
        items: {
          type: "object", additionalProperties: false,
          properties: {
            item: { type: "string", maxLength: 60, description: "The grocery, e.g. 'Chicken thighs'" },
            quantity: { type: "string", maxLength: 30, description: "e.g. '2 lb', '1 dozen'" },
            category: { type: "string", maxLength: 20, description: "One of produce, protein, pantry, dairy, frozen, other" },
          },
          required: ["item"],
        },
      },
    },
    required: ["items"],
  },
  preview: (i) => `Grocery list: ${((i.items as Array<{ item: string }>) || []).map(x => x.item).slice(0, 4).join(", ")}`,
  async execute(input, { uid }) {
    const items = (Array.isArray(input.items) ? input.items : []) as Array<{ item: string; quantity?: string; category?: string }>;
    if (!items.length) return { status: "validation_failed", message: "No grocery items were given." };
    const plan = await readPlan(uid);
    const r = mergeGroceries(plan.shoppingList, items, uid);
    if (!r.added.length && !r.reopened.length) return ok(`Everything is already on the grocery list (${r.skipped.join(", ")}).`);
    await writePlan(uid, { ...plan, shoppingList: r.list });
    const parts = [
      r.added.length ? `Added ${r.added.length} to the grocery list: ${r.added.join(", ")}.` : "",
      r.reopened.length ? `Put back on the list (was ticked off): ${r.reopened.join(", ")}.` : "",
      r.skipped.length ? `Already on it: ${r.skipped.join(", ")}.` : "",
    ].filter(Boolean);
    return ok(`${parts.join(" ")} It's in Plan → Meals → Shopping List.`, {
      undo: { tool: "remove_grocery_items", input: { added: r.added, reopened: r.reopened } },
      data: { added: r.added },
    });
  },
};

// ── Undo handlers (never offered to the model) ──
export const removeGroceryItems: ToolDef = {
  name: "remove_grocery_items", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { added: { type: "array" }, reopened: { type: "array" } } },
  async execute(input, { uid }) {
    const added = new Set(((input.added as string[]) || []).map(norm));
    const reopened = new Set(((input.reopened as string[]) || []).map(norm));
    const plan = await readPlan(uid);
    const shoppingList = plan.shoppingList
      .filter(i => !(added.has(norm(i.item)) && !i.checked))
      .map(i => (reopened.has(norm(i.item)) ? { ...i, checked: true } : i));
    await writePlan(uid, { ...plan, shoppingList });
    return ok("Took those items off the grocery list.");
  },
};

export const restoreMealDays: ToolDef = {
  name: "restore_meal_days", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { dates: { type: "array" }, previous: { type: "array" } } },
  async execute(input, { uid }) {
    const dates = new Set((input.dates as string[]) || []);
    const previous = (input.previous as PlannedDay[]) || [];
    const plan = await readPlan(uid);
    const days = [...plan.days.filter(d => !dates.has(d.date)), ...previous].sort((a, b) => a.date.localeCompare(b.date));
    await writePlan(uid, { ...plan, days });
    return ok("Put the meal plan back as it was.");
  },
};
