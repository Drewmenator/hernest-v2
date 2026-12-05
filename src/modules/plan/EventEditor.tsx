// The event form in Plan > Calendar: the fields (used for adding, in the
// card, and for changing, in the sheet), and the sheet that opens when she
// taps an event she or Cleo added in HerNest. An event that repeats first
// asks "Just this one" or "All of them".
import { useState } from "react";
import { createPortal } from "react-dom";
import { Repeat } from "lucide-react";
import { T, F, TYPE, S, R, rem } from "../../config/theme";
import { Button, Input, Pill, CheckBox, TextButton } from "../../shared/components";
import { describeRepeat, weekdayOf, nextOccurrenceDate, type RepeatChoice } from "../../core/repeat";
import { draftDays, draftProblem, draftRule, type EventDraft, type EditScope } from "./eventEdits";

const field: React.CSSProperties = { flex: 1, minWidth: 0, background: T.surface, border: `1.5px solid ${T.divider}`, borderRadius: R.button, padding: "12px", fontFamily: F.sans, fontSize: rem(16), color: T.text, outline: "none", minHeight: 48 };
const label: React.CSSProperties = { fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 600, color: T.text, margin: "0 0 8px" };

const CHOICES: Array<{ id: RepeatChoice; label: string }> = [
  { id: "never", label: "Never" }, { id: "weekdays", label: "Every weekday" }, { id: "weekly", label: "Every week on" }, { id: "daily", label: "Every day" },
];
// Sunday first, like the month grid.
const DAYS: Array<{ n: number; short: string; long: string }> = [
  { n: 0, short: "Sun", long: "Sunday" }, { n: 1, short: "Mon", long: "Monday" }, { n: 2, short: "Tue", long: "Tuesday" }, { n: 3, short: "Wed", long: "Wednesday" },
  { n: 4, short: "Thu", long: "Thursday" }, { n: 5, short: "Fri", long: "Friday" }, { n: 6, short: "Sat", long: "Saturday" },
];

const dayShort = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const dayLong = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });

// `scope` "this" is one day of a repeating event: only its name, day and time
// can change, so who it's for and the repeat choices are left out.
export function EventForm({ draft, onChange, names, scope = "single" }: {
  draft: EventDraft; onChange: (d: EventDraft) => void; names: string[]; scope?: EditScope;
}) {
  const set = (patch: Partial<EventDraft>) => onChange({ ...draft, ...patch });
  const repeats = draft.repeat !== "never";
  const picked = draftDays(draft);
  const toggleDay = (n: number) => {
    const next = picked.includes(n) ? picked.filter(x => x !== n) : [...picked, n];
    if (next.length) set({ days: next.sort((a, b) => a - b) });   // at least one day stays picked
  };
  const rule = draftRule(draft);
  // The first day it really falls on (the date picked may be an off day).
  const first = rule && draft.date ? nextOccurrenceDate({ date: draft.date, repeat: rule }, draft.date) : null;
  return (
    <>
      <Input label="What's happening?" value={draft.title} onChange={v => set({ title: v })} placeholder="Soccer practice" />
      <div style={{ display: "flex", gap: 8, margin: "10px 0" }}>
        <input type="date" aria-label={repeats ? "First day" : "Date"} value={draft.date} onChange={e => set({ date: e.target.value })} style={field} />
        <input type="time" aria-label="Time (optional)" value={draft.time} onChange={e => set({ time: e.target.value })} style={field} />
      </div>
      {scope !== "this" && names.length > 0 && (
        <>
          <p style={label}>Who is it for? (optional)</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            {names.map(n => <Pill key={n} label={n} active={draft.who === n} onClick={() => set({ who: draft.who === n ? "" : n })} />)}
          </div>
        </>
      )}
      {scope !== "this" && (
        <>
          <p style={label} id="hn-repeats-label">Repeats</p>
          <div role="group" aria-labelledby="hn-repeats-label" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            {CHOICES.map(c => (
              <Pill key={c.id} label={c.label} active={draft.repeat === c.id}
                onClick={() => set({ repeat: c.id, ...(c.id === "weekly" && !draft.days.length && draft.date ? { days: [weekdayOf(draft.date)] } : {}) })} />
            ))}
          </div>
          {draft.repeat === "weekly" && (
            <div role="group" aria-label="Which days" style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginBottom: 12 }}>
              {DAYS.map(d => {
                const on = picked.includes(d.n);
                return (
                  <button key={d.n} type="button" onClick={() => toggleDay(d.n)} aria-pressed={on} aria-label={d.long}
                    style={{ minHeight: 44, padding: 0, borderRadius: R.chip, border: `1px solid ${on ? T.action : T.divider}`, background: on ? T.action : T.surface, color: on ? T.onAction : T.text, fontFamily: F.sans, fontSize: rem(13), fontWeight: on ? 700 : 500, cursor: "pointer", touchAction: "manipulation" }}>
                    {d.short}
                  </button>
                );
              })}
            </div>
          )}
          {repeats && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <label htmlFor="hn-repeat-until" style={{ ...label, margin: 0, flexShrink: 0 }}>Ends (optional)</label>
                <input id="hn-repeat-until" type="date" value={draft.until} min={draft.date || undefined} onChange={e => set({ until: e.target.value })} style={field} />
                {draft.until && <TextButton onClick={() => set({ until: "" })} color={T.text2}>Clear</TextButton>}
              </div>
              {draft.skipHolidays !== undefined && (
                <div style={{ display: "flex", alignItems: "center", gap: S.md, minHeight: 44 }}>
                  <CheckBox checked={draft.skipHolidays} onToggle={() => set({ skipHolidays: !draft.skipHolidays })} label="Skip days with no school" />
                  <span style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text, lineHeight: 1.35 }}>Skip days with no school, from the school calendar in Plan, under School</span>
                </div>
              )}
              <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "0 0 12px", lineHeight: 1.4 }}>
                {rule ? `${describeRepeat(rule)}${first ? `, starting ${dayShort(first)}` : ""}${draft.until ? "" : ", with no end date"}.` : ""}
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}

// What she tapped: a plain event, or one day of a repeating one.
export interface EditingEvent {
  id: string;            // the saved event
  title: string;
  date?: string;         // the day she tapped (repeating events: the day it normally falls on)
  shownDate?: string;    // the day it shows on (differs when that one day was moved)
  repeatText?: string;   // "Every weekday", set when it repeats
  draftFor: (scope: EditScope) => EventDraft;
}

export function EventSheet({ editing, names, onSave, onRemove, onClose }: {
  editing: EditingEvent;
  names: string[];
  onSave: (scope: EditScope, draft: EventDraft) => Promise<void> | void;
  onRemove: (scope: EditScope) => Promise<void> | void;
  onClose: () => void;
}) {
  const repeating = !!editing.repeatText;
  // A repeating event asks first: this one, or all of them?
  const [scope, setScope] = useState<EditScope | null>(repeating ? null : "single");
  const [draft, setDraft] = useState<EventDraft | null>(repeating ? null : editing.draftFor("single"));
  const [busy, setBusy] = useState(false);
  const choose = (s: EditScope) => { setScope(s); setDraft(editing.draftFor(s)); };
  const problem = draft ? draftProblem(draft) : null;
  const run = async (fn: () => Promise<void> | void) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const day = editing.shownDate || editing.date;

  // On the body, so the screen's entrance animation can't trap the overlay.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Change ${editing.title}`}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 900, background: "rgba(42,31,24,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div style={{ background: T.surface, width: "100%", maxWidth: 480, borderRadius: "24px 24px 0 0", padding: "22px 20px calc(20px + env(safe-area-inset-bottom))", maxHeight: "88vh", overflowY: "auto", boxSizing: "border-box" }}>
        <p style={{ fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, color: T.planInk, margin: 0 }}>
          {scope === "this" ? "Just this one" : scope === "all" ? "All of them" : "On your calendar"}
        </p>
        <p style={{ fontFamily: F.display, fontSize: rem(24), fontWeight: 500, letterSpacing: "-0.01em", color: T.text, margin: "4px 0 0", lineHeight: 1.2, overflowWrap: "anywhere" }}>{editing.title}</p>
        {repeating && (
          <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "4px 0 0", display: "flex", alignItems: "center", gap: 6 }}>
            <Repeat size={14} strokeWidth={2} aria-hidden="true" /> {editing.repeatText}
          </p>
        )}

        {!scope || !draft ? (
          <>
            <p style={{ fontFamily: F.sans, fontSize: TYPE.body, color: T.text, margin: `${S.lg}px 0 ${S.md}px`, lineHeight: 1.45 }}>
              This one repeats. Do you want to change or remove just {day ? dayLong(day) : "this day"}, or all of them?
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <Button onClick={() => choose("this")} style={{ flex: 1 }}>Just this one</Button>
              <Button onClick={() => choose("all")} variant="secondary" style={{ flex: 1 }}>All of them</Button>
            </div>
            <div style={{ textAlign: "center", marginTop: S.md }}><TextButton onClick={onClose} color={T.text2}>Cancel</TextButton></div>
          </>
        ) : (
          <>
            <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: `${S.sm}px 0 ${S.md}px`, lineHeight: 1.45 }}>
              {scope === "this" ? `Only ${day ? dayLong(day) : "this day"} changes. The other days stay as they are.`
                : scope === "all" ? "Changes every day of it, apart from days you changed on their own." : ""}
            </p>
            <EventForm draft={draft} onChange={setDraft} names={names} scope={scope} />
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <Button onClick={() => run(() => onSave(scope, draft))} disabled={busy || !!problem} style={{ flex: 1 }}>Save</Button>
              <Button onClick={onClose} variant="secondary" style={{ flex: 1 }}>Cancel</Button>
            </div>
            {problem && draft.title.trim() && <p role="status" style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "8px 0 0" }}>{problem}</p>}
            <div style={{ textAlign: "center", marginTop: S.md }}>
              <TextButton onClick={() => { if (!busy) run(() => onRemove(scope)); }} color={T.danger}>
                {scope === "this" ? "Remove just this one" : scope === "all" ? "Remove all of them" : "Remove from calendar"}
              </TextButton>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
