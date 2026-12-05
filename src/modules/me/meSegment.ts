// Remembers which Me view (Wellness or Style) she used last.
// "you" (her details, family, connections, settings) is never remembered:
// Me always opens on something that is for her, not on a settings list.
export type MeSegment = "wellness" | "style" | "you";
export const ME_SEGMENT_KEY = "hn_me_segment";

// Which view the plain "me" tab opens on: the one she used last.
export function lastMeSegment(): Exclude<MeSegment, "you"> {
  try { return localStorage.getItem(ME_SEGMENT_KEY) === "style" ? "style" : "wellness"; } catch { return "wellness"; }
}
