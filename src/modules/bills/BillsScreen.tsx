// ─── Bills: the money side of HerNest ──────────────────────────────
// One job: never miss a bill. Shows what is due, lets you tick it off, and
// gets bills in with as little typing as possible (tap setup, a screenshot,
// or one typed line). Replaces the old Budget screens (their data in
// budget_v2 is left untouched). Design: docs/superpowers/specs/2026-10-21-bills-redesign-design.md
import React, { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { T, F, S, TYPE, ATMOS } from "../../config/theme";
import { useStore } from "../../core/store";
import { subscribeItems, createItem, updateItem, removeItem, mutateItem, changedFields } from "../../core/householdItems";
import { Emoji, PageTitle, Card, SectionHeader, ListRow, StatusChip, Button, TextButton, EmptyState, Skeleton, SkeletonRows, GlowCard, HeroNumber, Headline, Detail, BarsChart, TipText } from "../../shared/components";
import { showUndoToast } from "../../shared/components/undoToast";
import { PlusIcon, CameraIcon, EditIcon, BudgetIcon, CheckIcon } from "../../shared/components/Icons";
import { formatMoney } from "../../shared/utils/money";
import {
  type Bill, type BillGroup, groupOf, dueLabel, displayAmount,
  monthlyEstimate, paidThisMonth, daysUntilDue, nextDueDate, iso, autopayStatus, autopayDueDates,
} from "../../core/bills";
import { takeBillFocus, onBillFocus } from "../../core/billReminders";
import { watchBillReminders } from "../../core/localNotifications";
import { todayLocal } from "../../core/dateAwareness";
import { payBill, undoBillPayment, confirmAutopayPayment, markAutopayFailed } from "./billActions";
import { BillEditor } from "./BillEditor";
import { BillSetup } from "./BillSetup";
import { BillImport } from "./BillImport";
import { inputStyle } from "./billsStyle";
import { BillIcon } from "./BillIcon";
import { haptic } from "../../shared/haptics";
import { prefersReducedMotion } from "../../shared/motion";
import { loadData, saveData } from "../../core/firebase";
import { takeBillPrefill } from "../capture/openFridge";
import { pendingReceipts, withStatus, draftFromReceipt, receiptKey, type MailReceipt, type ReceiptStatus } from "./mailReceipts";

const SETUP_DONE_KEY = "hn_bills_setup_seen";
// How long the "paid" tick stays on the row before the bill moves on.
const PAID_MOMENT_MS = 650;

const GROUPS: { id: BillGroup; label: string }[] = [
  { id: "check",   label: "Did autopay go through?" },
  { id: "overdue", label: "Overdue" },
  { id: "week",    label: "This week" },
  { id: "month",   label: "Later this month" },
  { id: "later",   label: "Coming up" },
  { id: "nodate",  label: "Needs a due date" },
];

type View =
  | { kind: "list" }
  | { kind: "setup" }
  | { kind: "import"; mode: "screenshot" | "text" }
  | { kind: "edit"; bill: Bill | null; draft?: Partial<Bill>; fromReceipt?: string; fromCapture?: string };

// Bring a stored bill up to date: give older bills an addedOn (so their past
// repeats never count as missed). Autopay is never ticked off here: it waits
// for someone to confirm it went through. Returns null when nothing changes.
function refreshBill(b: Bill, now: Date): Bill | null {
  return b.addedOn ? null : { ...b, addedOn: iso(now) };
}

// Bring every bill up to date. Each one is updated in its own transaction, so
// two phones doing this at once can't record an autopay twice.
function refreshAll(uid: string, list: Bill[]) {
  const now = new Date();
  for (const b of list) {
    if (refreshBill(b, now)) mutateItem<Bill>(uid, "bills", b.id, cur => refreshBill(cur, now), b).catch(() => {});
  }
}

// Re-run the bring-up-to-date pass when the app comes back to the front, at most this often.
const RESUME_GAP_MS = 5 * 60 * 1000;

function seenSetup(): boolean {
  try { return localStorage.getItem(SETUP_DONE_KEY) === "1"; } catch { return false; }
}
function markSetupSeen() {
  try { localStorage.setItem(SETUP_DONE_KEY, "1"); } catch { /* private mode */ }
}

export function BillsScreen() {
  const { user } = useStore();
  const uid = user?.uid;
  const [bills, setBills] = useState<Bill[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<View>({ kind: "list" });
  const [payingId, setPayingId] = useState<string | null>(null);
  const [justPaidId, setJustPaidId] = useState<string | null>(null);   // the row showing its "paid" tick
  const [payAmount, setPayAmount] = useState("");
  const [showPaid, setShowPaid] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // Receipts from the Gmail scan (personal to this person, not the household).
  const [receipts, setReceipts] = useState<MailReceipt[]>([]);
  useEffect(() => {
    if (!uid) return;
    let live = true;
    loadData(uid, "gmail_receipts")
      .then(d => { if (live && Array.isArray(d?.receipts)) setReceipts(d.receipts as MailReceipt[]); })
      .catch(() => { /* the card just doesn't show */ });
    return () => { live = false; };
  }, [uid]);
  const markReceipt = (key: string, status: ReceiptStatus) => {
    const next = withStatus(receipts, key, status);
    setReceipts(next);
    if (uid) void saveData(uid, "gmail_receipts", { receipts: next });
  };
  const billsRef = useRef<Bill[]>([]);
  useEffect(() => { billsRef.current = bills; }, [bills]);

  // Live list: a change on either phone shows on both.
  useEffect(() => {
    if (!uid) return;
    // Reminders are rebuilt by the app-wide bill watcher on every change (so a
    // paid, moved or removed bill stops reminding, even when the other person
    // made the change). Starting it here is a no-op when it already runs.
    void watchBillReminders(uid);
    let first = true;
    return subscribeItems<Bill>(uid, "bills", items => {
      const list = items.filter(b => b && b.name);
      setBills(list);
      if (first) {
        first = false;
        setLoaded(true);
        if (!list.length && !seenSetup()) setView({ kind: "setup" });
        refreshAll(uid, list);
      }
    });
  }, [uid]);

  // The local day. Groups like Overdue and This week depend on it, so it moves
  // on when the app comes back to the front and at midnight while Bills is open.
  const [day, setDay] = useState(() => todayLocal());
  useEffect(() => {
    const msToMidnight = () => {
      const n = new Date();
      return new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5).getTime() - n.getTime();
    };
    const timer = window.setTimeout(() => setDay(todayLocal()), msToMidnight());
    return () => window.clearTimeout(timer);
  }, [day]);
  useEffect(() => {
    if (!uid) return;
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      setDay(todayLocal());
      if (Date.now() - last < RESUME_GAP_MS) return;
      last = Date.now();
      refreshAll(uid, billsRef.current);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [uid]);

  const addBills = async (added: Bill[]) => {
    if (!added.length || !uid) return;
    await Promise.all(added.map(b => createItem(uid, "bills", b)));
  };

  const now = new Date();
  const grouped = useMemo(() => {
    const g: Record<BillGroup, Bill[]> = { check: [], overdue: [], week: [], month: [], later: [], nodate: [], done: [] };
    for (const b of bills) g[groupOf(b, now)].push(b);
    for (const k of Object.keys(g) as BillGroup[]) g[k].sort((a, b) => (daysUntilDue(a, now) ?? 9999) - (daysUntilDue(b, now) ?? 9999));
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bills, day]);

  const paidList = paidThisMonth(bills, now);

  // ── Paying ─────────────────────────────────────────────────────
  const startPay = (b: Bill) => {
    const { amount } = displayAmount(b);
    setPayingId(b.id);
    setPayAmount(amount ? String(amount) : "");
  };

  const confirmPay = async (b: Bill, withAmount: boolean) => {
    if (!uid) return;
    const amt = withAmount ? parseFloat(payAmount) : undefined;
    setPayingId(null);
    // A small "paid" moment: the tick lands on the row first, then the bill
    // is saved and moves on. Skipped for people who prefer less motion.
    if (!prefersReducedMotion()) {
      haptic("success");
      setJustPaidId(b.id);
      await new Promise(r => setTimeout(r, PAID_MOMENT_MS));
    }
    try {
      const r = await payBill(uid, b, amt && amt > 0 ? amt : undefined);
      setJustPaidId(null);
      if (r.status === "already") { toast(`${b.name} is already marked paid`); return; }
      if (prefersReducedMotion()) haptic("success");
      showUndoToast(`${b.name} marked as paid`, () => {
        undoBillPayment(uid, r.bill, r.due).catch(() => toast.error("Couldn't undo. Try again."));
      });
    } catch { setJustPaidId(null); toast.error("Couldn't save. Try again."); }
  };

  // ── Autopay checks ─────────────────────────────────────────────
  const confirmAuto = async (b: Bill) => {
    if (!uid) return;
    try {
      const r = await confirmAutopayPayment(uid, b);
      toast.success(r ? `${b.name} confirmed as paid` : `${b.name} was already confirmed`);
    } catch { toast.error("Couldn't save. Try again."); }
  };
  const autoFailed = async (b: Bill) => {
    if (!uid) return;
    try {
      const r = await markAutopayFailed(uid, b);
      if (r) toast(`${b.name} is now overdue. Mark it paid once it's sorted.`);
    } catch { toast.error("Couldn't save. Try again."); }
  };

  // ── Opened from a bill notification ────────────────────────────
  // The Paid button ticks off the repeat the notification was about (with
  // Undo); a plain tap highlights the bill; the "Not sure" ask opens the editor.
  useEffect(() => {
    if (!loaded) return;
    const handle = () => {
      const f = takeBillFocus();
      if (!f) return;
      const b = billsRef.current.find(x => x.id === f.billId);
      if (!b) return;
      setView({ kind: "list" });
      if (f.askDate) { setView({ kind: "edit", bill: b }); return; }
      if (f.markPaid && !b.autopay && (!f.due || nextDueDate(b) === f.due)) confirmPay(b, false);
      setHighlightId(b.id);
      setTimeout(() => document.getElementById(`bill-${b.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
      setTimeout(() => setHighlightId(h => (h === b.id ? null : h)), 3000);
    };
    handle();
    return onBillFocus(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // ── Opened from the Fridge Door ────────────────────────────────
  // Cleo read a bill off a photo: open the form filled in for her to check.
  // Nothing is saved until she taps Add bill.
  useEffect(() => {
    if (!loaded) return;
    const p = takeBillPrefill();
    // Taken once from storage when the list is ready, so this can't loop.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (p) setView({ kind: "edit", bill: null, draft: { ...p.draft, captureId: p.captureId }, fromCapture: p.captureId });
  }, [loaded]);

  // ── Sub-views ──────────────────────────────────────────────────
  if (!loaded && uid) return (
    <div>
      <PageTitle title="Bills" />
      <Skeleton height={230} radius={24} style={{ marginBottom: S.md }} />
      <Skeleton height={50} radius={12} />
      <Card style={{ marginTop: S.xxl, padding: `${S.xs}px ${S.lg}px` }}><SkeletonRows rows={3} /></Card>
    </div>
  );

  if (view.kind === "setup") {
    return (
      <BillSetup
        existing={bills}
        onAdd={addBills}
        onOpenImport={mode => setView({ kind: "import", mode })}
        onDone={() => { markSetupSeen(); setView({ kind: "list" }); }}
      />
    );
  }
  if (view.kind === "import") {
    return (
      <BillImport
        mode={view.mode}
        existing={bills}
        onAdd={async added => { await addBills(added); markSetupSeen(); }}
        onClose={() => setView({ kind: "list" })}
      />
    );
  }
  if (view.kind === "edit") {
    return (
      <BillEditor
        bill={view.bill}
        draft={view.draft}
        onCancel={() => setView({ kind: "list" })}
        onSave={async b => {
          // Compare with the bill as it was when the editor opened, and write
          // only what was changed there, so a payment the other person
          // recorded meanwhile is kept.
          const before = view.bill && bills.some(x => x.id === b.id) ? view.bill : null;
          const exists = !!before;
          // A bill read off a Fridge Door photo keeps a link to that photo.
          const fromCapture = !before ? view.fromCapture : undefined;
          if (fromCapture) b = { ...b, source: "screenshot", captureId: fromCapture };
          try {
            if (uid) await (before
              ? updateItem(uid, "bills", b.id, changedFields(before as never, b as never))
              : createItem(uid, "bills", b));
            if (uid && fromCapture) {
              const saved = b;
              void import("../capture/captureStore").then(m => m.linkBill(uid, fromCapture, saved)).catch(() => {});
            }
          } catch {
            toast.error("Couldn't save. This bill may have been removed on another phone.");
            setView({ kind: "list" });
            return;
          }
          if (view.fromReceipt) markReceipt(view.fromReceipt, "tracked");
          setView({ kind: "list" });
          toast.success(exists ? "Bill updated" : "Bill added");
        }}
        onDelete={async id => {
          if (uid) await removeItem(uid, "bills", id);
          setView({ kind: "list" });
          toast.success("Bill removed");
        }}
      />
    );
  }

  // ── Main list ──────────────────────────────────────────────────
  const weekBills = [...grouped.overdue, ...grouped.week];
  const weekTotal = weekBills.reduce((s, b) => s + (displayAmount(b).amount || 0), 0);
  const weekAutopay = weekBills.filter(b => b.autopay).length;
  const monthly = monthlyEstimate(bills);

  return (
    <div style={{ animation: "fadeUp .35s ease both" }}>
      <PageTitle collapse title="Bills" subtitle={bills.length ? "What's due, what's paid, what needs you" : undefined} />

      {bills.length === 0 ? (
        <Card>
          <EmptyState bare tint="household"
            icon={<BudgetIcon size={26} color={T.householdInk} />}
            title="Never miss a bill"
            body="Tell HerNest which bills you have and roughly when they're due. We'll remind you before each one."
            actionLabel="Set up my bills"
            onAction={() => setView({ kind: "setup" })} />
        </Card>
      ) : (
        <SummaryCard overdue={grouped.overdue.length} count={weekBills.length} total={weekTotal} autopay={weekAutopay} toCheck={grouped.check.length}
          estimate={weekBills.some(b => displayAmount(b).estimate)}
          next={grouped.overdue[0] ?? grouped.week[0] ?? null} now={now} days={weekByDay(weekBills, now)} />
      )}

      {/* Ways to add */}
      <div style={{ display: "flex", gap: S.sm, marginBottom: S.xs }}>
        <Button onClick={() => setView({ kind: "edit", bill: null })} style={addBtn}><PlusIcon size={18} color={T.onAction} strokeWidth={2.2} />Add bill</Button>
        <Button variant="secondary" onClick={() => setView({ kind: "import", mode: "screenshot" })} style={addBtn} ariaLabel="Add a bill from a photo or screenshot"><CameraIcon size={18} />Photo</Button>
        <Button variant="secondary" onClick={() => setView({ kind: "import", mode: "text" })} style={addBtn} ariaLabel="Add a bill by typing it"><EditIcon size={17} />Type it</Button>
      </div>

      {GROUPS.map(g => grouped[g.id].length > 0 && (
        <section key={g.id} aria-label={g.label}>
          <SectionHeader title={g.label} />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {grouped[g.id].map((b, i) => (
              <BillRow
                key={b.id}
                first={i === 0}
                bill={b}
                now={now}
                paying={payingId === b.id}
                justPaid={justPaidId === b.id}
                highlight={highlightId === b.id}
                payAmount={payAmount}
                setPayAmount={setPayAmount}
                onOpen={() => setView({ kind: "edit", bill: b })}
                onPay={() => startPay(b)}
                onConfirm={withAmount => confirmPay(b, withAmount)}
                onCancelPay={() => setPayingId(null)}
                onConfirmAuto={() => confirmAuto(b)}
                onAutoFailed={() => autoFailed(b)}
              />
            ))}
          </Card>
        </section>
      ))}

      <EmailReceipts
        receipts={pendingReceipts(receipts, bills)}
        onTrack={r => setView({ kind: "edit", bill: null, draft: draftFromReceipt(r), fromReceipt: receiptKey(r) })}
        onDismiss={r => { markReceipt(receiptKey(r), "dismissed"); haptic(); }}
      />

      {paidList.length > 0 && (
        <section aria-label="Paid this month">
          <SectionHeader title={`Paid this month · ${paidList.length}`} action={showPaid ? "Hide" : "Show"} onAction={() => setShowPaid(s => !s)} />
          {showPaid && (
            <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
              {paidList.map(({ bill, payment }, i) => {
                const when = new Date(`${payment.paidOn}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
                return (
                  <ListRow key={`${bill.id}_${payment.due}`} divider={i > 0}
                    leading={<BillIcon name={bill.name} />}
                    title={bill.name}
                    detail={payment.auto ? (payment.confirmedBy ? `Autopay, confirmed for ${when}` : `Autopay ran ${when} (not confirmed)`) : `Paid ${when}`}
                    trailing={
                      <div style={{ textAlign: "right" }}>
                        {payment.amount ? <div style={amountStyle}>{formatMoney(payment.amount)}</div> : null}
                        <div style={{ marginTop: 4 }}>
                          {/* Only a payment someone marked or confirmed is "Paid". */}
                          {payment.auto && !payment.confirmedBy ? <StatusChip status="autopay">Autopay</StatusChip> : <StatusChip status="paid">Paid</StatusChip>}
                        </div>
                      </div>
                    } />
                );
              })}
            </Card>
          )}
        </section>
      )}

      {bills.length > 0 && (
        <div style={{ textAlign: "center", padding: `${S.xl}px 0 ${S.sm}px` }}>
          {monthly > 0 && (
            <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "0 0 2px" }}>
              Bills each month: about <strong style={{ color: T.text }}>{formatMoney(monthly)}</strong>
            </p>
          )}
          <TextButton onClick={() => setView({ kind: "setup" })}>Add more common bills</TextButton>
        </div>
      )}
    </div>
  );
}

const addBtn: React.CSSProperties = { flex: 1, minWidth: 0, width: "auto", padding: "0 10px" };
const amountStyle: React.CSSProperties = { fontFamily: F.sans, fontSize: TYPE.card, fontWeight: 700, color: T.text, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };

// What's due on each of the next 7 days (overdue bills count as today).
// What's due on each of the next 7 days (overdue bills count as today),
// with the bills behind each bar for the chart's touch readout.
function weekByDay(list: Bill[], now: Date): { amounts: number[]; bills: Bill[][] } {
  const amounts = Array(7).fill(0);
  const bills: Bill[][] = Array.from({ length: 7 }, () => []);
  for (const b of list) {
    const d = Math.max(0, Math.min(6, daysUntilDue(b, now) ?? 0));
    amounts[d] += displayAmount(b).amount || 0.01; // a bill with no amount still shows
    bills[d].push(b);
  }
  return { amounts, bills };
}
const dayLetters = (now: Date) => Array.from({ length: 7 }, (_, i) => {
  if (i === 0) return "Today";
  const d = new Date(now); d.setDate(d.getDate() + i);
  return d.toLocaleDateString("en-US", { weekday: "narrow" });
});

// Sage when things are on track; a soft rose with the word "Overdue" when
// a bill is late. Calm, never an alarm. The big number is what's due this
// week; the bars show which days.
function SummaryCard({ overdue, count, total, autopay, toCheck, next, now, days, estimate }: {
  overdue: number; count: number; total: number; autopay: number; toCheck: number; estimate?: boolean;
  next: Bill | null; now: Date; days: { amounts: number[]; bills: Bill[][] };
}) {
  const late = overdue > 0;
  const tint = late ? "alert" : "household";
  const a = ATMOS[tint];
  const check = toCheck ? ` · ${toCheck} autopay to confirm` : "";
  const detail = count === 0
    ? (toCheck ? `${toCheck} autopay to confirm` : "Nothing due in the next 7 days.")
    : `${count} bill${count === 1 ? "" : "s"} coming up${autopay ? ` · ${autopay} on autopay` : ""}${check}`;
  const headline = late
    ? (overdue === 1 ? "1 bill is overdue. Mark it paid once it's sorted." : `${overdue} bills are overdue. Mark each one paid once it's sorted.`)
    : next ? `${next.name} is next, ${dueLabel(next, now).replace(/^Due /, "due ")}.`
    : "You're all caught up.";
  return (
    <GlowCard tint={tint} ariaLabel="This week" eyebrow={late ? "Needs you" : "Due in the next 7 days"} reveal={false}>
      <HeroNumber
        value={count === 0 ? "$0" : total > 0 ? formatMoney(total) : `${count}`}
        unit={count > 0 && !(total > 0) ? (count === 1 ? "bill" : "bills") : undefined}
        label={estimate && total > 0 ? "About. Some amounts change each month." : undefined}
        size={48} />
      <Headline size={21} style={{ marginTop: 12 }}>{headline}</Headline>
      <Detail>{detail}</Detail>
      {count > 0 && (
        <div style={{ marginTop: 14 }}>
          <BarsChart values={days.amounts} labels={i => dayLetters(now)[i]} color={a.chart} height={104}
            highlight={days.amounts.findIndex(v => v > 0)}
            tooltip={i => {
              const when = i === 0 ? "Today" : (() => { const d = new Date(now); d.setDate(d.getDate() + i); return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }); })();
              const list = days.bills[i];
              if (!list.length) return <TipText title={when} value="nothing due" />;
              const amt = list.reduce((sum, b) => sum + (displayAmount(b).amount || 0), 0);
              return <TipText title={`${when} · ${list.map(b => b.name).join(", ")}`} value={amt > 0 ? `${list.some(b => displayAmount(b).estimate) ? "about " : ""}${formatMoney(amt)}` : undefined} />;
            }}
            ariaLabel={`Bills due over the next 7 days: ${days.bills.map((l, i) => l.length ? `${dayLetters(now)[i]}: ${l.map(b => b.name).join(", ")}` : null).filter(Boolean).join("; ") || "none"}.`} />
        </div>
      )}
    </GlowCard>
  );
}

// One bill, kept quiet: its name and amount carry the row, and everything
// else (when it's due, autopay, what's wrong) is one muted line underneath.
// The section heading already says which group it is in, so no chips here.
function BillRow({ bill, now, first, paying, justPaid, highlight, payAmount, setPayAmount, onOpen, onPay, onConfirm, onCancelPay, onConfirmAuto, onAutoFailed }: {
  bill: Bill; now: Date; first: boolean; paying: boolean; justPaid?: boolean; highlight?: boolean; payAmount: string; setPayAmount: (v: string) => void;
  onOpen: () => void; onPay: () => void; onConfirm: (withAmount: boolean) => void; onCancelPay: () => void;
  onConfirmAuto: () => void; onAutoFailed: () => void;
}) {
  const group = groupOf(bill, now);
  const { amount, estimate } = displayAmount(bill);
  const label = dueLabel(bill, now);
  const soon = group === "overdue" || group === "week";
  const canPay = group !== "nodate" && group !== "done" && group !== "check";
  const ap = autopayStatus(bill, now);
  // Autopay is paid by the bank; a failed one is paid by hand like any bill.
  const payByHand = !bill.autopay || ap === "failed";
  const checkDates = group === "check" ? autopayDueDates(bill, now) : [];
  const shortDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  // Status in words. Autopay is "scheduled", never "paid", until confirmed.
  const detail = justPaid ? "Paid. One less thing."
    : group === "check"
      ? (checkDates.length > 1 ? `Autopay was due ${shortDate(checkDates[0])} and ${checkDates.length - 1} more time${checkDates.length > 2 ? "s" : ""}` : `Autopay was due ${shortDate(checkDates[0])}`)
    : ap === "failed" ? `${label} · autopay didn't go through`
    : bill.autopay && group !== "nodate" ? `${label} · ${soon ? "autopay scheduled" : "autopay"}`
    : label;
  const detailColor = justPaid ? T.householdInk : group === "overdue" ? T.danger : undefined;

  return (
    <div id={`bill-${bill.id}`} style={{ borderRadius: 12, boxShadow: highlight ? `0 0 0 2px ${T.action}` : "none", transition: "box-shadow .4s ease" }}>
      <ListRow divider={!first}
        onClick={paying || justPaid ? undefined : onOpen}
        ariaLabel={`Edit ${bill.name}`}
        leading={justPaid ? <PaidTick /> : <BillIcon name={bill.name} />}
        title={<span style={{ color: justPaid ? T.text2 : T.text, transition: "color .3s ease" }}>{bill.name}</span>}
        detail={<span role={justPaid ? "status" : undefined} style={detailColor ? { color: detailColor, fontWeight: 600 } : undefined}>{detail}</span>}
        trailing={amount ? (
          <div style={{ ...amountStyle, color: justPaid ? T.text2 : T.text, flexShrink: 0, textAlign: "right" }}>
            {estimate && <span style={{ fontSize: TYPE.support, fontWeight: 500, color: T.text2 }}>about </span>}{formatMoney(amount)}
          </div>
        ) : undefined} />
      {!justPaid && group === "check" && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: S.sm, margin: "-4px 0 12px", flexWrap: "wrap" }}>
          <Button size="sm" variant="secondary" onClick={onAutoFailed} style={{ width: "auto" }} ariaLabel={`${bill.name} autopay didn't go through`}>It didn't go through</Button>
          <Button size="sm" onClick={onConfirmAuto} style={{ width: "auto" }} ariaLabel={`Confirm ${bill.name} autopay was paid`}>Confirm paid</Button>
        </div>
      )}
      {/* Only an overdue bill gets the loud button; the rest ask quietly. */}
      {!justPaid && canPay && payByHand && !paying && (
        <div style={{ display: "flex", justifyContent: "flex-end", margin: soon ? "-4px 0 12px" : "-10px 0 2px" }}>
          {soon
            ? <Button size="sm" variant={group === "overdue" ? "primary" : "gentle"} onClick={onPay} style={{ width: "auto" }} ariaLabel={`Mark ${bill.name} as paid`}>Mark as paid</Button>
            : <button onClick={onPay} aria-label={`Mark ${bill.name} as paid`} style={{ background: "none", border: "none", padding: "0 2px", minHeight: 44, fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 600, color: T.action, cursor: "pointer", touchAction: "manipulation" }}>Mark as paid</button>}
        </div>
      )}
      {!justPaid && group === "nodate" && (
        <div style={{ display: "flex", justifyContent: "flex-end", margin: "-4px 0 12px" }}>
          <Button size="sm" variant="gentle" onClick={onOpen} style={{ width: "auto" }}>Add a due date</Button>
        </div>
      )}

      {paying && (
        <div style={{ padding: `0 0 ${S.md}px` }}>
          <label htmlFor={`pay-${bill.id}`} style={{ display: "block", fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 600, color: T.text, margin: "0 0 6px" }}>How much was it? (optional)</label>
          <input id={`pay-${bill.id}`} value={payAmount} onChange={e => setPayAmount(e.target.value)} type="number" inputMode="decimal" placeholder="Amount" autoFocus
            style={{ ...inputStyle, marginBottom: S.sm }} />
          <div style={{ display: "flex", gap: S.sm }}>
            <Button size="sm" onClick={() => onConfirm(true)} style={{ flex: 2 }}>Mark as paid</Button>
            <Button size="sm" variant="secondary" onClick={() => onConfirm(false)} style={{ flex: 1.3 }}>Skip amount</Button>
            <Button size="sm" variant="ghost" onClick={onCancelPay} ariaLabel="Cancel" style={{ width: 44, padding: 0, border: "none" }}><Emoji e="✕" size={16} /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

// The tick that lands where the bill's icon was: a soft ring opens out and
// the check pops in. With reduced motion it simply appears.
function PaidTick({ size = 36 }: { size?: number }) {
  return (
    <span aria-hidden="true" style={{ position: "relative", width: size, height: size, flexShrink: 0, display: "inline-grid", placeItems: "center" }}>
      <span style={{ position: "absolute", inset: 0, borderRadius: "50%", background: T.householdInk, animation: "hnPaidRing .6s ease-out both" }} />
      <span style={{ position: "relative", width: size, height: size, borderRadius: "50%", background: T.householdInk, display: "grid", placeItems: "center", animation: "hnPaidPop .42s cubic-bezier(.2,.9,.3,1.2) both" }}>
        <CheckIcon size={Math.round(size * 0.5)} color={T.onAction} strokeWidth={3} />
      </span>
    </span>
  );
}

// Purchases the Gmail scan found. A subscription can become a bill; anything
// else is waved off and won't come back.
function EmailReceipts({ receipts, onTrack, onDismiss }: {
  receipts: MailReceipt[];
  onTrack: (r: MailReceipt) => void;
  onDismiss: (r: MailReceipt) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (!receipts.length) return null;
  const shown = showAll ? receipts : receipts.slice(0, 4);
  const more = receipts.length - shown.length;
  return (
    <section aria-label="Found in your email">
      <SectionHeader title="Found in your email" action={more > 0 ? `Show ${more} more` : undefined} onAction={more > 0 ? () => setShowAll(true) : undefined} />
      <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
        {shown.map((r, i) => (
          <ListRow key={receiptKey(r)} divider={i > 0}
            title={r.merchant}
            detail={[typeof r.amount === "number" ? formatMoney(r.amount) : null, r.date ? receiptDate(r.date) : null].filter(Boolean).join(" · ")}
            actions={<>
              <TextButton onClick={() => onTrack(r)}>Track as a bill</TextButton>
              <TextButton color={T.text2} onClick={() => onDismiss(r)}>Not a bill</TextButton>
            </>} />
        ))}
      </Card>
    </section>
  );
}

function receiptDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
