// ─── Bill tool: mark paid, or add a bill HerNest then reminds about ──
// HerNest already reminds whoever pays a bill before it's due, so a bill
// she tells Cleo about belongs in Bills (not as a task). Marking paid uses
// the same transaction as the Bills screen, so two phones tick it once.
import { listItems, createItem, removeItem, mutateItem } from "../../householdItems";
import { markPaidOnce, nextDueDate, undoOwnPayment, billKey, type Bill, type Cadence } from "../../bills";
import { todayLocal } from "../../dateAwareness";
import type { ToolDef, ToolOutcome } from "../types";
import { DATE_PATTERN } from "../validate";

const CADENCES: Cadence[] = ["monthly", "weekly", "biweekly", "quarterly", "semiannual", "yearly", "once"];
const ok = (message: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({ status: "ok", message, ...extra });

// Pure: the bills whose name matches what she said (exact key first).
export function matchBills(bills: Bill[], name: string): Bill[] {
  const q = billKey(name);
  if (!q) return [];
  const exact = bills.filter(b => billKey(b.name) === q);
  if (exact.length) return exact;
  const words = q.split(" ").filter(w => w.length > 2);
  return bills.filter(b => {
    const k = billKey(b.name);
    return k.includes(q) || q.includes(k) || (words.length > 0 && words.every(w => k.includes(w)));
  });
}

// Pure: a new bill from the tool input.
export function newBill(input: Record<string, unknown>, uid: string, today: string): Bill {
  const cadence = CADENCES.includes(input.cadence as Cadence) ? (input.cadence as Cadence) : "monthly";
  const amount = Number(input.amount);
  const dueDay = Number(input.dueDay);
  const dueDate = typeof input.dueDate === "string" ? input.dueDate : undefined;
  const bill: Bill = {
    id: crypto.randomUUID(),
    name: String(input.name || "").trim(),
    cadence,
    addedOn: today,
    source: "text",
    ...(amount > 0 ? { amount: Math.round(amount * 100) / 100 } : {}),
    ...(input.autopay === true ? { autopay: true } : {}),
    ...(input.payer === "me" ? { payer: uid } : {}),
  };
  if (cadence === "monthly") {
    const day = dueDay >= 1 && dueDay <= 31 ? Math.round(dueDay) : dueDate ? Number(dueDate.slice(8, 10)) : 0;
    if (day) bill.dueDay = day; else bill.dueUnknown = true;
  } else if (dueDate) bill.dueDate = dueDate;
  else bill.dueUnknown = true;
  return bill;
}

export const updateBill: ToolDef = {
  name: "update_bill",
  description: "Bills in HerNest (HerNest reminds whoever pays before each one is due; it never pays anything). action 'paid': she says she paid a bill, so mark it paid. action 'add': she tells you about a bill to track (name, amount, how often, due day). Use this instead of a task for bills.",
  rung: "auto",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["paid", "add"] },
      name: { type: "string", maxLength: 60, description: "The bill, e.g. 'Electric' or 'Daycare'" },
      amount: { type: "number", minimum: 0, description: "Amount in her currency, if she said it" },
      cadence: { type: "string", enum: CADENCES, description: "add only; default monthly" },
      dueDay: { type: "integer", minimum: 1, maximum: 31, description: "add, monthly bills: day of the month it's due" },
      dueDate: { type: "string", pattern: DATE_PATTERN, description: "add, other cadences or one-time: the next due date YYYY-MM-DD" },
      autopay: { type: "boolean", description: "add only: true if it's paid automatically" },
      payer: { type: "string", enum: ["me", "either"], description: "add only: who pays (reminders go to them); default either" },
    },
    required: ["action", "name"],
  },
  preview: (i) => (i.action === "paid" ? `Paid: ${i.name}` : `New bill: ${i.name}`),
  async execute(input, { uid }) {
    const name = String(input.name || "").trim();
    if (!name) return { status: "validation_failed", message: "Which bill?" };
    const bills = await listItems<Bill>(uid, "bills");

    if (input.action === "add") {
      const dup = matchBills(bills, name).find(b => billKey(b.name) === billKey(name));
      if (dup) return { status: "duplicate_detected", message: `"${dup.name}" is already in Bills${dup.dueDay ? ` (due the ${dup.dueDay}${suffix(dup.dueDay)})` : ""}. Ask if she meant to change it; she can edit it in Bills.` };
      const bill = newBill(input, uid, todayLocal());
      await createItem(uid, "bills", bill);
      const next = nextDueDate(bill);
      return ok(`Added "${bill.name}" to Bills${bill.amount ? ` ($${bill.amount})` : ""}${next ? `, next due ${next}` : ", with no due date yet (ask her for it, or she can set it in Bills)"}. HerNest reminds ${bill.payer ? "her" : "whoever pays"} before it's due.`, {
        undo: { tool: "remove_bill", input: { id: bill.id } },
        data: { billId: bill.id },
      });
    }

    const matches = matchBills(bills, name);
    if (!matches.length) return { status: "no_results", message: `There's no bill called "${name}" in Bills. Bills there: ${bills.map(b => b.name).join(", ") || "none yet"}. Offer to add it.` };
    if (matches.length > 1) return { status: "ambiguous_result", message: `A few bills match "${name}": ${matches.slice(0, 4).map(b => `"${b.name}"`).join(", ")}. Which one?` };
    const seen = matches[0];
    const due = nextDueDate(seen);
    if (!due) return ok(`"${seen.name}" has nothing due right now (already paid, or no due date).`);
    const amount = Number(input.amount) > 0 ? Number(input.amount) : undefined;
    const after = await mutateItem<Bill>(uid, "bills", seen.id, cur => markPaidOnce(cur, due, new Date(), amount, uid), seen);
    if (!after) return ok(`"${seen.name}" is already marked paid.`);
    const next = nextDueDate(after);
    return ok(`Marked "${seen.name}" paid for the ${due} due date${amount ? ` ($${amount})` : ""}.${next ? ` Next one is due ${next}.` : ""}`, {
      undo: { tool: "undo_bill_paid", input: { id: seen.id, due } },
    });
  },
};

const suffix = (n: number) => (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");

// ── Undo handlers (never offered to the model) ──
export const removeBill: ToolDef = {
  name: "remove_bill", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  async execute(input, { uid }) {
    await removeItem(uid, "bills", String(input.id));
    return ok("Removed the bill.");
  },
};

export const undoBillPaid: ToolDef = {
  name: "undo_bill_paid", description: "internal", rung: "auto", internal: true,
  input_schema: { type: "object", properties: { id: { type: "string" }, due: { type: "string" } }, required: ["id", "due"] },
  async execute(input, { uid }) {
    const r = await mutateItem<Bill>(uid, "bills", String(input.id), cur => undoOwnPayment(cur, String(input.due), uid));
    return ok(r ? "Marked it unpaid again." : "It had already changed, so nothing was undone.");
  },
};
