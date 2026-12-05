// ─── Cards for what Cleo did, found or prepared this turn ───────────
// Choices: tap one to continue. Proposals: Add / Edit / Not now, then Done
// with Undo, or a recovery (reconnect, use the HerNest calendar, try again).
// Done actions she took on her own: a quiet line with Undo. Everything shown
// here comes from the run's records, not from the model's text.
import { useState } from "react";
import { T, F, TYPE, S, R, ATMOS, rem } from "../../config/theme";
import { Button, CleoActionCard, Spinner } from "../../shared/components";
import { useStore } from "../../core/store";
import type { AgentTurnExtras, ChoiceSet, Proposal, DoneAction, MessageDraft } from "../../core/cleo/types";
import { draftLink } from "../../core/cleo/tools/drafts";

type Option = ChoiceSet["options"][number];

export function CleoAgentCards({ uid, extras, onChange, onChoose, disabled }: {
  uid: string;
  extras: AgentTurnExtras;
  onChange: (next: AgentTurnExtras) => void;
  onChoose: (option: Option, runId: string) => void;
  disabled?: boolean;
}) {
  const setProposal = (p: Proposal) => onChange({ ...extras, proposals: extras.proposals.map(x => (x.id === p.id ? p : x)) });
  const setDone = (d: DoneAction) => onChange({ ...extras, done: extras.done.some(x => x.id === d.id) ? extras.done.map(x => (x.id === d.id ? d : x)) : [...extras.done, d] });

  return (
    <div style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", gap: S.sm, marginTop: S.sm }}>
      {extras.choices && (
        <Choices set={extras.choices} disabled={disabled}
          onPick={o => { onChange({ ...extras, choices: { ...extras.choices!, chosenId: o.id } }); onChoose(o, extras.runId); }} />
      )}
      {extras.proposals.map(p => (
        <ProposalCard key={p.id} uid={uid} runId={extras.runId} proposal={p}
          done={extras.done.find(d => d.id === p.idempotencyKey)}
          onProposal={setProposal} onDone={setDone} />
      ))}
      {extras.done.filter(d => !extras.proposals.some(p => p.idempotencyKey === d.id)).map(d => (
        d.draft
          ? <DraftCard key={d.id} draft={d.draft} />
          : <DoneLine key={d.id} uid={uid} runId={extras.runId} action={d} onDone={setDone} />
      ))}
    </div>
  );
}

function Choices({ set, onPick, disabled }: { set: ChoiceSet; onPick: (o: Option) => void; disabled?: boolean }) {
  const chosen = set.chosenId;
  return (
    <div role="group" aria-label={set.prompt} style={{ display: "flex", flexDirection: "column", gap: S.sm }}>
      {set.options.map(o => {
        const picked = chosen === o.id;
        return (
          <button key={o.id} onClick={() => !chosen && !disabled && onPick(o)} disabled={!!chosen || disabled}
            aria-pressed={picked}
            style={{
              textAlign: "left", background: picked ? ATMOS.cleo.base : T.surface,
              border: `1.5px solid ${picked ? ATMOS.cleo.ink : T.divider}`, borderRadius: R.card,
              padding: "12px 14px", cursor: chosen ? "default" : "pointer", opacity: chosen && !picked ? 0.55 : 1,
              fontFamily: F.sans, minHeight: 44,
            }}>
            <div style={{ fontSize: TYPE.card, fontWeight: 600, color: T.text }}>{String(o.label)}</div>
            {o.detail && <div style={{ fontSize: TYPE.support, color: T.text2, marginTop: 2 }}>{String(o.detail)}</div>}
            {o.mapsUrl && (
              <a href={o.mapsUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
                style={{ display: "inline-block", marginTop: 6, fontSize: TYPE.meta, fontWeight: 600, color: T.action }}>Map</a>
            )}
          </button>
        );
      })}
    </div>
  );
}

const RECONNECT = new Set(["permission_required", "authorization_expired"]);

function ProposalCard({ uid, runId, proposal: p, done, onProposal, onDone }: {
  uid: string; runId: string; proposal: Proposal; done?: DoneAction;
  onProposal: (p: Proposal) => void; onDone: (d: DoneAction) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => ({
    title: String(p.input.title || ""), date: String(p.input.date || ""),
    start: String(p.input.start || ""), durationMinutes: String(p.input.durationMinutes || 60),
  }));

  const act = async (fn: () => Promise<{ proposal?: Proposal; done?: DoneAction }>) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r.proposal) onProposal({ ...r.proposal });
      if (r.done) onDone({ ...r.done });
    } finally { setBusy(false); }
  };
  const approve = (edits?: Record<string, unknown>) =>
    act(() => import("../../core/cleo/pipeline").then(m => m.approveProposal(uid, runId, p.id, edits)));
  const decline = () => act(async () => {
    const m = await import("../../core/cleo/pipeline");
    await m.declineProposal(uid, runId, p.id);
    return { proposal: { ...p, state: "declined" } };
  });
  const toHernest = () => act(() => import("../../core/cleo/pipeline").then(m => m.retargetProposal(uid, runId, p.id, "hernest")));

  if (busy) return <CleoActionCard state="preparing" title={p.title} detail={p.state === "pending" ? "Adding it…" : "Working…"} />;

  if (p.state === "done" && done) return <DoneCard uid={uid} runId={runId} action={done} title={p.title} onDone={onDone} />;

  if (p.state === "declined") {
    return <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: 0 }}>Not added: {p.title}</p>;
  }

  if (p.state === "failed" && p.outcome) {
    const needsReconnect = RECONNECT.has(p.outcome.status);
    return (
      <Shell label="Didn't go through" title={p.title} lines={[p.outcome.message]}>
        {needsReconnect && <Button size="sm" onClick={() => useStore.getState().setActiveTab("connections")} style={{ width: "auto" }}>Reconnect</Button>}
        {!needsReconnect && <Button size="sm" onClick={() => approve()} style={{ width: "auto" }}>Try again</Button>}
        {p.tool === "create_calendar_event" && p.input.target !== "hernest" && (
          <Button size="sm" variant="secondary" onClick={toHernest} style={{ width: "auto" }}>Use HerNest calendar</Button>
        )}
      </Shell>
    );
  }

  if (editing) {
    const field = (key: keyof typeof form, label: string, type = "text") => (
      <label style={{ display: "flex", flexDirection: "column", gap: 4, fontFamily: F.sans, fontSize: TYPE.meta, fontWeight: 600, color: T.text2 }}>
        {label}
        <input type={type} value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
          style={{ fontFamily: F.sans, fontSize: TYPE.body, padding: "10px 12px", borderRadius: R.button, border: `1.5px solid ${T.divider}`, background: T.surface, color: T.text, minHeight: 44 }} />
      </label>
    );
    return (
      <Shell label="Edit" title={p.title}>
        <div style={{ display: "grid", gap: S.sm, width: "100%" }}>
          {field("title", "Title")}
          {field("date", "Date", "date")}
          {field("start", "Start", "time")}
          {field("durationMinutes", "Minutes", "number")}
          <div style={{ display: "flex", gap: S.sm }}>
            <Button size="sm" style={{ width: "auto" }} onClick={() => {
              setEditing(false);
              approve({
                title: form.title, date: form.date,
                ...(form.start ? { start: form.start.slice(0, 5) } : {}),
                durationMinutes: Number(form.durationMinutes) || 60,
              });
            }}>Save and add</Button>
            <Button size="sm" variant="secondary" style={{ width: "auto" }} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell label={p.rung === "confirm" ? "Needs your OK" : "Waiting for your OK"} title={p.title} lines={p.details}>
      <Button size="sm" onClick={() => approve()} style={{ width: "auto" }}>{p.rung === "confirm" ? "Confirm" : "Add"}</Button>
      {/* The edit form is for a new event's title and time; a move or cancel is changed by asking Cleo. */}
      {p.tool === "create_calendar_event" && <Button size="sm" variant="secondary" onClick={() => setEditing(true)} style={{ width: "auto" }}>Edit</Button>}
      <Button size="sm" variant="ghost" onClick={decline} style={{ width: "auto" }}>Not now</Button>
    </Shell>
  );
}

function Shell({ label, title, lines = [], children }: { label: string; title: string; lines?: string[]; children?: React.ReactNode }) {
  return (
    <div style={{ background: ATMOS.cleo.base, boxShadow: ATMOS.cleo.shadow, border: `1px solid ${T.glass}`, borderRadius: R.card + 4, padding: "14px 16px" }}>
      <p style={{ display: "inline-block", fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, color: ATMOS.cleo.ink, margin: 0, background: T.glassStrong, borderRadius: 99, padding: "4px 10px" }}>{label}</p>
      <div style={{ fontFamily: F.display, fontSize: rem(19), fontWeight: 500, color: T.text, marginTop: 10, lineHeight: 1.3 }}>{String(title)}</div>
      {lines.map((l, i) => <div key={i} style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, marginTop: 4 }}>{String(l)}</div>)}
      {children && <div style={{ display: "flex", flexWrap: "wrap", gap: S.sm, marginTop: S.md }}>{children}</div>}
    </div>
  );
}

function useUndo(uid: string, runId: string, action: DoneAction, onDone: (d: DoneAction) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    setBusy(true); setError(null);
    try {
      const m = await import("../../core/cleo/pipeline");
      const r = await m.undoAction(uid, runId, action.id);
      if (r.ok && r.done) onDone({ ...r.done });
      else setError(r.outcome?.message || "Couldn't undo that.");
    } finally { setBusy(false); }
  };
  return { busy, error, undo };
}

function DoneCard({ uid, runId, action, title, onDone }: { uid: string; runId: string; action: DoneAction; title: string; onDone: (d: DoneAction) => void }) {
  const { busy, error, undo } = useUndo(uid, runId, action, onDone);
  if (action.undone) return <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: 0 }}>Undone: {title}</p>;
  return (
    <div>
      <CleoActionCard state="done" title={title} detail={action.summary} />
      <div style={{ display: "flex", gap: S.sm, alignItems: "center", marginTop: -4 }}>
        {action.link && <a href={action.link} target="_blank" rel="noreferrer" style={{ fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 600, color: T.action }}>View event</a>}
        {action.undo && <button onClick={undo} disabled={busy} style={linkBtn}>{busy ? <Spinner size={13} /> : "Undo"}</button>}
        {error && <span style={{ fontFamily: F.sans, fontSize: TYPE.meta, color: T.text2 }}>{error}</span>}
      </div>
    </div>
  );
}

function DoneLine({ uid, runId, action, onDone }: { uid: string; runId: string; action: DoneAction; onDone: (d: DoneAction) => void }) {
  const { busy, error, undo } = useUndo(uid, runId, action, onDone);
  if (!action.undo) return null;
  return (
    <div style={{ display: "flex", gap: S.sm, alignItems: "center", fontFamily: F.sans, fontSize: TYPE.support, color: T.text2 }}>
      <span>{action.undone ? "Undone." : "Done."}</span>
      {!action.undone && <button onClick={undo} disabled={busy} style={linkBtn}>{busy ? <Spinner size={13} /> : "Undo"}</button>}
      {error && <span style={{ fontSize: TYPE.meta }}>{error}</span>}
    </div>
  );
}

// A message she sends herself: Copy, or open it ready to send.
function DraftCard({ draft }: { draft: MessageDraft }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const text = draft.subject ? `${draft.subject}\n\n${draft.body}` : draft.body;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ }
  };
  const app = draft.channel === "email" ? "Mail" : "Messages";
  return (
    <div style={{ background: T.surface, border: `1px solid ${T.divider}`, borderRadius: R.card, padding: "12px 14px", fontFamily: F.sans }}>
      <div style={{ fontSize: TYPE.meta, fontWeight: 700, color: T.text2, textTransform: "uppercase", letterSpacing: 0.4 }}>
        {draft.channel === "email" ? "Email draft" : "Text draft"}{draft.to ? ` · to ${draft.to}` : ""}
      </div>
      {draft.subject && <div style={{ fontSize: TYPE.card, fontWeight: 600, color: T.text, marginTop: 6 }}>{draft.subject}</div>}
      <div style={{ fontSize: TYPE.support, color: T.text, marginTop: 6, whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{draft.body}</div>
      <div style={{ display: "flex", gap: S.sm, alignItems: "center", marginTop: S.sm }}>
        <a href={draftLink(draft)} style={{ ...linkBtn, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>Open in {app}</a>
        <button onClick={copy} style={linkBtn}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <div style={{ fontSize: TYPE.meta, color: T.text2, marginTop: 2 }}>Not sent. You send it.</div>
    </div>
  );
}

const linkBtn: React.CSSProperties = {
  background: "none", border: "none", padding: "8px 4px", minHeight: 32, cursor: "pointer",
  fontFamily: F.sans, fontSize: TYPE.support, fontWeight: 700, color: T.action,
};
