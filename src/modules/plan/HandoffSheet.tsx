// ─── Hand off ──────────────────────────────────────────────────────
// Pass a whole situation to the other adult, not just one task: the event
// or task itself, the to-dos that go with it, and a note. They get it as
// one ask and take all of it with one tap; it shows as "2 of 3 done" for
// both of you until it's finished. Opened from an event or a task in Plan.
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import toast from "react-hot-toast";
import { T, F, S, TYPE, rem } from "../../config/theme";
import { Button, Input, Pill, CheckBox } from "../../shared/components";
import { PlusIcon } from "../../shared/components/Icons";
import { todayLocal } from "../../core/dateAwareness";
import { sendHandoff } from "../../core/taskActions";
import { suggestBundle, leadTitle, leadDate, BUNDLE_MAX, type HandoffLead } from "../../core/partnerLoop";
import type { OwnedTask, Who } from "../../core/taskOwnership";

const dayWords = (d?: string, time?: string) => {
  if (!d) return "";
  const date = new Date(`${d.slice(0, 10)}T00:00:00`);
  if (isNaN(date.getTime())) return "";
  const day = d.slice(0, 10) === todayLocal() ? "Today" : date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const m = /^(\d{1,2}):(\d{2})/.exec(time || "");
  if (!m) return day;
  const h = Number(m[1]);
  return `${day} at ${h % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`} ${h < 12 ? "AM" : "PM"}`;
};

export function HandoffSheet({ lead, tasks, adults, names, onClose }: {
  lead: HandoffLead;
  tasks: OwnedTask[];        // the household's tasks, to offer what goes with it
  adults: Who[];             // the other adults who can take it
  names?: string[];          // family names: a shared name alone doesn't tick a task
  onClose: () => void;
}) {
  const [to, setTo] = useState<Who | undefined>(adults[0]);
  const suggestions = useMemo(() => suggestBundle(lead, tasks, { names }), [lead, tasks, names]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(suggestions.filter(x => x.picked).map(x => x.task.id)));
  const [extras, setExtras] = useState<string[]>([]);
  const [extra, setExtra] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  // Escape closes it, like the other sheets.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = leadTitle(lead);
  const when = dayWords(leadDate(lead), lead.kind === "event" ? lead.time : undefined);
  const count = 1 + picked.size + extras.length;
  const full = count >= BUNDLE_MAX;
  const name = to?.name || "them";

  const addExtra = () => {
    const text = extra.replace(/\s+/g, " ").trim();
    if (!text || full) return;
    if (!extras.some(x => x.toLowerCase() === text.toLowerCase())) setExtras([...extras, text]);
    setExtra("");
  };
  const toggle = (id: string) => setPicked(p => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else if (!full) next.add(id);
    return next;
  });

  const send = async () => {
    if (!to || sending) return;
    setSending(true);
    try {
      const pending = extra.replace(/\s+/g, " ").trim();   // typed but not added yet
      const plan = await sendHandoff({
        lead, to, note,
        related: suggestions.filter(x => picked.has(x.task.id)).map(x => x.task),
        extras: pending ? [...extras, pending] : extras,
      });
      if (!plan) { toast.error("That one has changed since you opened this. Have another look."); onClose(); return; }
      const n = plan.create.length + plan.transfer.length;
      toast.success(`Handed to ${to.name}${n > 1 ? `, ${n} things together` : ""}. You'll see when they take it.`);
      onClose();
    } catch (e) {
      console.error("[Handoff] send failed:", e);
      toast.error("Couldn't send it. Try again.");
    } finally { setSending(false); }
  };

  const label: React.CSSProperties = { fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 700, color: T.text, margin: `${S.lg}px 0 ${S.sm}px` };
  const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: S.md, padding: "6px 0", minHeight: 44 };

  // On the body, so the screen's entrance animation can't trap the overlay.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Hand off ${title}`}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 900, background: "rgba(42,31,24,0.45)", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div style={{ background: T.surface, width: "100%", maxWidth: 480, borderRadius: "24px 24px 0 0", padding: "22px 20px calc(20px + env(safe-area-inset-bottom))", maxHeight: "88vh", overflowY: "auto", boxSizing: "border-box" }}>
        <p style={{ fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, color: T.planInk, margin: 0 }}>Hand off</p>
        <p style={{ fontFamily: F.display, fontSize: rem(24), fontWeight: 500, letterSpacing: "-0.01em", color: T.text, margin: "4px 0 0", lineHeight: 1.2, overflowWrap: "anywhere" }}>{title}</p>
        {when && <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "4px 0 0" }}>{when}</p>}
        <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: `${S.sm}px 0 0`, lineHeight: 1.45 }}>
          {name} gets all of this as one ask and takes it with one tap. It stays with you until they say yes.
        </p>

        {adults.length > 1 && (
          <>
            <p style={label}>Who takes it?</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {adults.map(a => <Pill key={a.uid} label={a.name} active={to?.uid === a.uid} onClick={() => setTo(a)} color={T.planInk} />)}
            </div>
          </>
        )}

        {suggestions.length > 0 && (
          <>
            <p style={label}>Goes with it</p>
            {suggestions.map(({ task }) => (
              <div key={task.id} style={row}>
                <CheckBox checked={picked.has(task.id)} onToggle={() => toggle(task.id)} label={`${picked.has(task.id) ? "Leave out" : "Include"} ${task.title}`} />
                <span style={{ fontFamily: F.sans, fontSize: TYPE.body, color: T.text, overflowWrap: "anywhere" }}>{task.title}</span>
              </div>
            ))}
          </>
        )}

        <p style={label}>Anything else to do?</p>
        {extras.map(x => (
          <div key={x} style={row}>
            <span style={{ flex: 1, fontFamily: F.sans, fontSize: TYPE.body, color: T.text, overflowWrap: "anywhere" }}>{x}</span>
            <button onClick={() => setExtras(extras.filter(e => e !== x))} aria-label={`Remove ${x}`} style={{ background: "none", border: "none", color: T.text2, cursor: "pointer", fontSize: 20, width: 44, height: 44, flexShrink: 0 }}>×</button>
          </div>
        ))}
        {!full && (
          <form onSubmit={e => { e.preventDefault(); addExtra(); }} style={{ display: "flex", gap: 8 }}>
            <Input value={extra} onChange={setExtra} placeholder="Bring the forms, pick up after" style={{ flex: 1 }} />
            <button type="submit" disabled={!extra.trim()} aria-label="Add this to the hand-off" style={{ width: 48, height: 48, borderRadius: 12, background: extra.trim() ? T.action : T.divider, border: "none", cursor: extra.trim() ? "pointer" : "not-allowed", flexShrink: 0, display: "grid", placeItems: "center" }}><PlusIcon size={22} color={T.onAction} strokeWidth={2.4} /></button>
          </form>
        )}

        <p style={label}>Anything {name} should know? (optional)</p>
        <Input value={note} onChange={v => setNote(v.slice(0, 280))} placeholder="The forms are in the blue folder" />

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: S.xl }}>
          <Button onClick={send} disabled={!to || sending} style={{ flex: 2 }}>{sending ? "Sending…" : `Hand off to ${name}${count > 1 ? ` · ${count} things` : ""}`}</Button>
          <Button onClick={onClose} variant="secondary" style={{ flex: 1 }}>Cancel</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
