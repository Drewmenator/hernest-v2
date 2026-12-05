// Receipts the Gmail scan found (api/_lib/familyMail.js writes them to
// users/{uid}/data/gmail_receipts with status "pending"). Bills shows the
// pending ones so a subscription can become a tracked bill, or be waved off.
// Pure helpers; the screen does the reading and writing.
import type { Bill } from "../../core/bills";

export type ReceiptStatus = "pending" | "tracked" | "dismissed";

export interface MailReceipt {
  merchant: string;
  amount?: number;
  date?: string;      // YYYY-MM-DD
  category?: string;
  foundAt?: number;
  status?: ReceiptStatus;
}

// Same key the server dedupes on, so a dismissed receipt never comes back.
export const receiptKey = (r: MailReceipt) => `${r.merchant}_${r.date}_${r.amount}`;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

// Pending receipts, newest first, leaving out any whose merchant is already
// a bill (that one is being tracked already).
export function pendingReceipts(list: unknown, bills: Pick<Bill, "name">[]): MailReceipt[] {
  if (!Array.isArray(list)) return [];
  const billNames = new Set(bills.map(b => norm(b.name || "")).filter(Boolean));
  return (list as MailReceipt[])
    .filter(r => r && typeof r.merchant === "string" && r.merchant.trim())
    .filter(r => (r.status ?? "pending") === "pending")
    .filter(r => !billNames.has(norm(r.merchant)))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

export function withStatus(list: MailReceipt[], key: string, status: ReceiptStatus): MailReceipt[] {
  return list.map(r => (receiptKey(r) === key ? { ...r, status } : r));
}

// A new monthly bill on the same day of the month as the receipt.
export function draftFromReceipt(r: MailReceipt): Partial<Bill> {
  const day = Number((r.date || "").slice(8, 10));
  return {
    name: r.merchant.trim(),
    ...(typeof r.amount === "number" && r.amount > 0 ? { amount: r.amount } : {}),
    cadence: "monthly",
    ...(day >= 1 && day <= 31 ? { dueDay: day } : {}),
  };
}
