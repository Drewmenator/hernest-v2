// ─── Where Cleo adds events ────────────────────────────────────────
// Under the calendars in Connections: pick which calendar Cleo writes new
// events to. Until the person picks, Cleo chooses for them (Google when it
// can write there, else the iPhone's calendar, else HerNest's own), and this
// shows that choice as "chosen for you". HerNest's calendar always works;
// the others only when connected (Google also needs write permission).
import { useEffect, useState } from "react";
import { T, F, rem } from "../../config/theme";
import toast from "react-hot-toast";
import { googleWriteState, resolveTarget, savedTarget, setCleoTarget, TARGET_LABEL, type CalendarTarget } from "../../core/cleo/calendarTarget";

interface Option { id: CalendarTarget; ok: boolean; why?: string }

export function CleoTargetPicker({ uid, deviceCal }: { uid: string; deviceCal: boolean }) {
  const [current, setCurrent] = useState<CalendarTarget | null>(null);
  const [picked, setPicked] = useState(false);
  const [google, setGoogle] = useState<{ connected: boolean; canWrite: boolean } | null>(null);
  const [saving, setSaving] = useState<CalendarTarget | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [saved, g, resolved] = await Promise.all([savedTarget(uid), googleWriteState(uid), resolveTarget(uid)]);
      if (!alive) return;
      setGoogle(g);
      setPicked(!!saved);
      setCurrent(saved || resolved);
    })().catch(() => { if (alive) setCurrent("hernest"); });
    return () => { alive = false; };
  }, [uid]);

  const options: Option[] = [
    { id: "hernest", ok: true },
    { id: "google", ok: !!google?.canWrite, why: google?.connected ? "Reconnect Google to let Cleo add events" : "Connect Google Calendar first" },
    { id: "apple", ok: deviceCal, why: "Allow iPhone calendars first" },
  ];

  const choose = async (t: CalendarTarget) => {
    if (saving || (t === current && picked)) return;
    setSaving(t);
    try {
      await setCleoTarget(uid, t);
      setCurrent(t); setPicked(true);
      toast.success(`Cleo will add events to your ${TARGET_LABEL[t]}`);
    } catch {
      toast.error("Couldn't save. Try again.");
    }
    setSaving(null);
  };

  return (
    <div role="radiogroup" aria-labelledby="cleo-target-title"
      style={{ background: T.surface, border: `1.5px solid ${T.linen}`, borderRadius: 16, padding: "13px 14px", marginBottom: 8 }}>
      <p id="cleo-target-title" style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 700, color: T.esp, margin: "0 0 2px" }}>Cleo adds events to</p>
      <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "0 0 10px", lineHeight: 1.4 }}>
        {current && !picked ? "Chosen for you. Pick one to keep it." : "Cleo asks before adding to Google or iPhone calendars."}
      </p>
      {options.map(o => {
        const on = current === o.id;
        return (
          <button key={o.id} role="radio" aria-checked={on} disabled={!o.ok || !!saving} onClick={() => choose(o.id)}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, textAlign: "left", padding: "8px 10px", marginBottom: 6, borderRadius: 12, minHeight: 44,
              border: `1.5px solid ${on ? T.action : T.linen}`, background: on ? T.sand : "none", cursor: o.ok ? "pointer" : "default", opacity: o.ok ? 1 : 0.55 }}>
            <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: 9, flexShrink: 0, border: `2px solid ${on ? T.action : T.linen}`, background: on ? `radial-gradient(${T.action} 45%, transparent 50%)` : "none" }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontFamily: F.sans, fontSize: rem(14), color: T.esp, fontWeight: on ? 700 : 500 }}>
                {TARGET_LABEL[o.id]}{saving === o.id ? " (saving...)" : ""}
              </span>
              {!o.ok && o.why && <span style={{ display: "block", fontFamily: F.sans, fontSize: rem(12), color: T.taupe }}>{o.why}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
