// ─── Cleo's steps ───────────────────────────────────────────────────
// While she works: one quiet line per step ("Checking your calendar…").
// Once the reply is in: folded into a single line she can open.
import { useState } from "react";
import { Check, ChevronDown, CircleAlert, Hourglass } from "lucide-react";
import { T, F, TYPE, ATMOS } from "../../config/theme";
import { Spinner } from "../../shared/components";
import { stepsSummary, type ChatStep } from "./steps";

function StepIcon({ state }: { state: ChatStep["state"] }) {
  if (state === "running") return <Spinner size={12} color={ATMOS.cleo.ink} />;
  if (state === "waiting") return <Hourglass size={13} color={ATMOS.cleo.ink} strokeWidth={2} aria-hidden="true" />;
  if (state === "failed") return <CircleAlert size={13} color={T.text2} strokeWidth={2} aria-hidden="true" />;
  return <Check size={13} color={ATMOS.cleo.ink} strokeWidth={2.4} aria-hidden="true" />;
}

const line: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, fontFamily: F.sans, fontSize: TYPE.support,
  color: T.text2, lineHeight: 1.4, margin: 0, padding: "2px 0",
};
const iconBox: React.CSSProperties = { width: 14, height: 14, display: "grid", placeItems: "center", flexShrink: 0 };

function StepList({ steps }: { steps: ChatStep[] }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {steps.map(s => (
        <li key={s.id} style={line}>
          <span style={iconBox}><StepIcon state={s.state} /></span>
          <span>{s.label}</span>
        </li>
      ))}
    </ul>
  );
}

export function CleoSteps({ steps, live = false }: { steps: ChatStep[]; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  if (live) return <StepList steps={steps} />;
  if (steps.length === 1) return <StepList steps={steps} />;

  const lead = steps.find(s => s.state === "failed") || steps[steps.length - 1];
  return (
    <div>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open}
        style={{ ...line, background: "none", border: "none", cursor: "pointer", minHeight: 32, textAlign: "left", touchAction: "manipulation" }}>
        <span style={iconBox}><StepIcon state={lead.state} /></span>
        <span>{open ? "What I did" : stepsSummary(steps)}</span>
        <ChevronDown size={14} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0, transform: open ? "rotate(180deg)" : "none", transition: "transform .2s" }} />
      </button>
      {open && <StepList steps={steps} />}
    </div>
  );
}
