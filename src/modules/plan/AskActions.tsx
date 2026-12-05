// The partner's answer to an ask or a hand-off, used on Today and in Plan:
// one tap for Done / I'm on it / Take it, and "Can't do it" opens a short
// optional note for whoever asked.
import { useState } from "react";
import { Button, Input } from "../../shared/components";
import { DECLINE_NOTE_MAX } from "../../core/taskOwnership";

export function AskActions({ waiting, handoff, fromName, busy, onDone, onAccept, onDecline }: {
  waiting: boolean;            // still needs an answer (false = already said yes)
  handoff: boolean;            // a whole hand-off rather than one task
  fromName: string;
  busy?: boolean;
  onDone?: () => void;         // single task: finished, one tap
  onAccept: () => void;
  onDecline: (note: string) => void;
}) {
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const auto: React.CSSProperties = { width: "auto" };

  if (declining) return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", width: "100%" }}>
      <Input value={note} onChange={v => setNote(v.slice(0, DECLINE_NOTE_MAX))} placeholder={`A short note for ${fromName} (optional)`} style={{ flex: "1 1 100%", minWidth: 0 }} />
      <Button size="sm" disabled={busy} onClick={() => { onDecline(note.trim()); setDeclining(false); setNote(""); }} style={auto}>Send</Button>
      <Button size="sm" variant="secondary" onClick={() => { setDeclining(false); setNote(""); }} style={auto}>Cancel</Button>
    </div>
  );
  return (
    <>
      {!handoff && onDone && <Button size="sm" disabled={busy} onClick={onDone} style={auto}>Done</Button>}
      {waiting && <Button size="sm" variant={handoff ? "primary" : "secondary"} disabled={busy} onClick={onAccept} style={auto}>{handoff ? "Take it" : "I'm on it"}</Button>}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDeclining(true)} style={auto}>Can't do it</Button>
    </>
  );
}
