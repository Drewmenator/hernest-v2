// The small tinted icon in front of a "handled" row (Today and the recap).
import { T } from "../../config/theme";
import { CheckIcon, BudgetIcon, CalendarIcon, CameraIcon, HeartIcon } from "../../shared/components/Icons";
import type { HandledKind } from "./handled";

const KIND: Record<HandledKind, { bg: string; ink: string; Icon: typeof CheckIcon }> = {
  ask:   { bg: T.personalBg,  ink: T.personalInk,  Icon: HeartIcon },
  bill:  { bg: T.householdBg, ink: T.householdInk, Icon: BudgetIcon },
  task:  { bg: T.householdBg, ink: T.householdInk, Icon: CheckIcon },
  event: { bg: T.planBg,      ink: T.planInk,      Icon: CalendarIcon },
  filed: { bg: T.cleoBg,      ink: T.action,       Icon: CameraIcon },
};

export function HandledIcon({ kind, size = 36 }: { kind: HandledKind; size?: number }) {
  const k = KIND[kind];
  return (
    <span aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), background: k.bg, display: "grid", placeItems: "center", flexShrink: 0 }}>
      <k.Icon size={Math.round(size * 0.52)} color={k.ink} />
    </span>
  );
}
