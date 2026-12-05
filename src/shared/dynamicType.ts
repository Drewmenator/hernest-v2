// ─── Text size follows the phone's setting ─────────────────────────
// Every text size in the app is in rem (see rem() in config/theme), so
// the root font size is the one dial. On iPhone and iPad the system font
// "-apple-system-body" is 17px at the standard setting and grows or shrinks
// with Settings > Display & Brightness > Text Size (and the larger
// accessibility sizes). We measure it, turn it into a scale, clamp the
// extremes so cards and rows still fit a phone, and set the root.
// Everywhere else the root is left alone: the browser's own default (16px
// unless the person changed it) already does the same job.

const IOS_BODY_PX = 17;      // -apple-system-body at the standard ("Large") setting
const BASE_PX = 16;          // what 1rem is at the standard setting
export const TEXT_SCALE_MIN = 0.88;  // "Small"; the smallest setting stops here
export const TEXT_SCALE_MAX = 1.4;   // just past the largest standard size (1.35); the accessibility sizes stop here

// The measured body size (px) as a clamped scale. 17 gives exactly 1.
export function textScale(bodyPx: number): number {
  if (!Number.isFinite(bodyPx) || bodyPx <= 0) return 1;
  return Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, bodyPx / IOS_BODY_PX));
}

// The root font size for a scale, or "" (leave the browser default) at 1.
export function rootFontSize(scale: number): string {
  return scale === 1 ? "" : `${Math.round(BASE_PX * scale * 100) / 100}px`;
}

// Only iPhone and iPad: on a Mac the same keyword is the 13px desktop body
// size, which is not a text size setting. (An iPad can report itself as a
// Mac, so touch points tell them apart.)
function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function measureBodyPx(): number | null {
  if (typeof CSS === "undefined" || !CSS.supports?.("font", "-apple-system-body")) return null;
  const probe = document.createElement("span");
  probe.style.cssText = "font:-apple-system-body;position:absolute;visibility:hidden;pointer-events:none";
  document.documentElement.appendChild(probe);
  const px = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return Number.isFinite(px) ? px : null;
}

function apply() {
  const px = measureBodyPx();
  if (px != null) document.documentElement.style.fontSize = rootFontSize(textScale(px));
}

// Call once before the first paint. Re-checks when the app comes back to
// the front, since the setting is changed outside the app.
export function startDynamicType() {
  if (typeof document === "undefined" || !isIOS()) return;
  apply();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) apply(); });
  window.addEventListener("pageshow", apply);
}
