// ─── The last step of setup: Cleo does one real thing ──────────────
// The bottom panel of the setup chat once the questions are done. She
// picks one offer (or "Maybe later"), gives the one or two details it
// needs, and Cleo does it. The chat bubbles and the result card live in
// OnboardingScreen; this only collects the choice and reports back.
import React, { useState } from "react";
import { T, F, rem } from "../../config/theme";
import { ChevronRight } from "lucide-react";
import { currencySymbol, getCurrency } from "../../shared/utils/money";
import { parseTime, sayTime, tomorrowLines, type FirstThingOption, type FirstThingKind } from "./firstThing";
import { useStore } from "../../core/store";
import { addSchoolRun, addFirstBill, addTomorrowTask, loadTomorrow, type FirstThingResult } from "./firstThingActions";

type Phase = "choose" | FirstThingKind | "bill_exists" | "working" | "done";

const ASK: Record<FirstThingKind, string> = {
  school_run: "What time do you head out the door? Set it below and I'll put it on every weekday.",
  bill: "Which bill is coming up next? Give me its name, the amount if you know it, and the day of the month it's due.",
  tomorrow: "What's the one thing you can't forget tomorrow? I'll put it on your list.",
};

const field: React.CSSProperties = {
  background: T.surface, border: `1.5px solid ${T.linen}`, borderRadius: 14, padding: "12px 14px",
  fontFamily: F.sans, fontSize: rem(16), color: T.esp, outline: "none", minHeight: 48, minWidth: 0, boxSizing: "border-box",
};
const primary = (on: boolean): React.CSSProperties => ({
  width: "100%", padding: 13, background: on ? T.esp : T.linen, border: "none", color: T.onAction, borderRadius: 14,
  fontFamily: F.sans, fontSize: rem(15), fontWeight: 600, cursor: on ? "pointer" : "not-allowed", minHeight: 48,
});
const quiet: React.CSSProperties = {
  background: "none", border: "none", fontFamily: F.sans, fontSize: rem(14), color: T.taupe, cursor: "pointer",
  padding: "12px 8px", textDecoration: "underline", minHeight: 44,
};
const label: React.CSSProperties = { fontFamily: F.sans, fontSize: rem(12), fontWeight: 600, color: T.taupe, display: "block", marginBottom: 4 };

export function FirstThing({ uid, options, kids, finished, onSay, onDone, onLeave }: {
  uid: string;
  options: FirstThingOption[];
  kids: Array<{ name: string }>;
  finished: boolean;                                   // a thing was done and not undone
  onSay: (role: "cleo" | "user", text: string) => void;
  onDone: (result: FirstThingResult) => void;
  onLeave: () => void;                                 // into the app
}) {
  const [phase, setPhase] = useState<Phase>("choose");
  const [time, setTime] = useState("08:00");
  const [bill, setBill] = useState({ name: "", amount: "", day: "1" });
  const [thing, setThing] = useState("");

  const pick = async (o: FirstThingOption) => {
    onSay("user", o.label);
    if (o.kind !== "tomorrow") { onSay("cleo", ASK[o.kind]); setPhase(o.kind); return; }
    // Show what is already on tomorrow, when a calendar has anything.
    setPhase("working");
    const events = navigator.onLine ? await loadTomorrow(uid).catch(() => []) : [];
    onSay("cleo", events.length
      ? `Here's tomorrow so far:\n${tomorrowLines(events)}\n\nWhat's one thing you can't forget on top of that? I'll put it on your list.`
      : ASK.tomorrow);
    setPhase("tomorrow");
  };

  const run = async (from: FirstThingKind, said: string, work: () => Promise<FirstThingResult>) => {
    onSay("user", said);
    setPhase("working");
    try {
      onDone(await work());
      setPhase("done");
    } catch (e) {
      console.error("[Setup] first thing failed:", e);
      onSay("cleo", "That didn't save, sorry. You can try again, or we can do it later from inside the app.");
      setPhase(from);
    }
  };

  // A bill she already has is not added twice: Cleo says so and offers Bills.
  const addBill = async () => {
    onSay("user", bill.name.trim());
    setPhase("working");
    try {
      const r = await addFirstBill(uid, { name: bill.name, amount: parseFloat(bill.amount) || undefined, dueDay: Number(bill.day) });
      if ("exists" in r) { onSay("cleo", r.say); setPhase("bill_exists"); return; }
      onDone(r);
      setPhase("done");
    } catch (e) {
      console.error("[Setup] first thing failed:", e);
      onSay("cleo", "That didn't save, sorry. You can try again, or we can do it later from inside the app.");
      setPhase("bill");
    }
  };
  const openBills = () => { useStore.getState().setActiveTab("budget"); onLeave(); };

  const hhmm = parseTime(time);
  const billReady = bill.name.trim().length > 0;
  const back = <button onClick={() => setPhase("choose")} style={quiet}>Pick something else</button>;

  return (
    <div style={{ padding: "12px 16px calc(20px + env(safe-area-inset-bottom, 0px))", borderTop: `1px solid ${T.linen}`, background: T.cream }}>
      {phase === "choose" && (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {options.map(o => (
              <button key={o.kind} onClick={() => pick(o)}
                style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", background: T.surface, border: `1.5px solid ${T.linen}`, borderRadius: 14, padding: "12px 14px", cursor: "pointer", minHeight: 56 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontFamily: F.sans, fontSize: rem(15), fontWeight: 600, color: T.esp }}>{o.label}</span>
                  <span style={{ display: "block", fontFamily: F.sans, fontSize: rem(12), color: T.taupe, marginTop: 2 }}>{o.sub}</span>
                </span>
                <ChevronRight size={18} strokeWidth={2} color={T.taupe} aria-hidden="true" />
              </button>
            ))}
          </div>
          <div style={{ textAlign: "center", marginTop: 4 }}>
            <button onClick={onLeave} style={quiet}>Maybe later</button>
          </div>
        </>
      )}

      {phase === "school_run" && (
        <>
          <label style={label} htmlFor="ft-time">Time you leave</label>
          <input id="ft-time" type="time" value={time} onChange={e => setTime(e.target.value)} style={{ ...field, width: "100%", marginBottom: 10 }} />
          <button disabled={!hhmm} style={primary(!!hhmm)}
            onClick={() => hhmm && run("school_run", sayTime(hhmm), () => addSchoolRun(uid, hhmm, kids))}>
            Add the school run
          </button>
          <div style={{ textAlign: "center" }}>{back}</div>
        </>
      )}

      {phase === "bill" && (
        <>
          <label style={label} htmlFor="ft-bill">Bill</label>
          <input id="ft-bill" value={bill.name} onChange={e => setBill(b => ({ ...b, name: e.target.value }))} maxLength={60}
            placeholder="e.g. Rent, Electric, Daycare" autoFocus style={{ ...field, width: "100%", marginBottom: 10 }} />
          <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <label style={label} htmlFor="ft-amount">Amount ({currencySymbol(getCurrency())}), if you know it</label>
              <input id="ft-amount" inputMode="decimal" value={bill.amount} placeholder="Optional"
                onChange={e => setBill(b => ({ ...b, amount: e.target.value.replace(/[^\d.]/g, "") }))} style={{ ...field, width: "100%" }} />
            </div>
            <div style={{ width: 112, flexShrink: 0 }}>
              <label style={label} htmlFor="ft-day">Due day</label>
              <select id="ft-day" value={bill.day} onChange={e => setBill(b => ({ ...b, day: e.target.value }))} style={{ ...field, width: "100%" }}>
                {Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
              </select>
            </div>
          </div>
          <button disabled={!billReady} style={primary(billReady)}
            onClick={() => billReady && addBill()}>
            Add this bill
          </button>
          <div style={{ textAlign: "center" }}>{back}</div>
        </>
      )}

      {phase === "bill_exists" && (
        <>
          <button onClick={openBills} style={primary(true)}>Open Bills</button>
          <div style={{ textAlign: "center" }}>
            <button onClick={() => { setBill({ name: "", amount: "", day: "1" }); setPhase("bill"); }} style={quiet}>Add a different bill</button>
            {back}
          </div>
        </>
      )}

      {phase === "tomorrow" && (
        <>
          <input value={thing} onChange={e => setThing(e.target.value)} maxLength={120} aria-label="One thing to remember tomorrow"
            onKeyDown={e => { if (e.key === "Enter" && thing.trim()) run("tomorrow", thing.trim(), () => addTomorrowTask(uid, thing)); }}
            placeholder="e.g. Sign the permission slip" autoFocus style={{ ...field, width: "100%", marginBottom: 10 }} />
          <button disabled={!thing.trim()} style={primary(!!thing.trim())}
            onClick={() => thing.trim() && run("tomorrow", thing.trim(), () => addTomorrowTask(uid, thing))}>
            Put it on my list
          </button>
          <div style={{ textAlign: "center" }}>{back}</div>
        </>
      )}

      {phase === "working" && (
        <p role="status" style={{ fontFamily: F.sans, fontSize: rem(14), color: T.taupe, textAlign: "center", margin: 0, padding: "14px 0" }}>One moment…</p>
      )}

      {phase === "done" && (
        finished
          ? <button onClick={onLeave} style={primary(true)}>Open HerNest</button>
          : <p role="status" style={{ fontFamily: F.sans, fontSize: rem(14), color: T.taupe, textAlign: "center", margin: 0, padding: "14px 0" }}>One moment…</p>
      )}
    </div>
  );
}
