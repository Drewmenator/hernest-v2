// ─── "From a photo" ──────────────────────────────────────────────────
// A small link on anything that came off the Fridge Door (a task, a bill,
// an event). Tapping it shows the photo it came from.
import { T, F, rem } from "../../config/theme";
import { CameraIcon } from "../../shared/components/Icons";
import { openFridge } from "./openFridge";

export function FromPhoto({ captureId, style }: { captureId?: string | null; style?: React.CSSProperties }) {
  if (!captureId) return null;
  return (
    <button onClick={e => { e.stopPropagation(); openFridge({ captureId }); }}
      aria-label="From a photo. See the photo"
      style={{
        display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32, padding: "4px 12px", borderRadius: 99,
        border: `1px solid ${T.divider}`, background: T.surface, fontFamily: F.sans, fontSize: rem(13), fontWeight: 600,
        color: T.text2, cursor: "pointer", touchAction: "manipulation", ...style,
      }}>
      <CameraIcon size={14} color={T.text2} /> From a photo
    </button>
  );
}
