// ─── Kids' names from one line of setup chat ───────────────────────
// "Emma 8, Jake 5", "Alexander and Sandy", "Mia (3) & Leo". Names are
// split only on commas, "&" and the whole word "and", so "Alexander" and
// "Sandy" stay in one piece. An age is kept only when she gave one: we
// never make one up.
export interface ParsedKid { id: string; name: string; age?: number; birthDate?: string }

const NO_KIDS = /^(no|none|nope|no kids?|no children|not yet)\b/i;

// The names in what she typed, in order, trimmed, with no empty entries.
export function splitKidNames(input: string): string[] {
  return input.split(/,|&|\band\b/i).map(s => s.trim()).filter(Boolean);
}

export function parseKids(input: string): ParsedKid[] {
  const text = input.trim();
  if (!text || NO_KIDS.test(text) || /\bno (kids?|children)\b/i.test(text)) return [];
  return splitKidNames(text).flatMap(part => {
    const ageMatch = part.match(/\d+/);
    const age = ageMatch ? parseInt(ageMatch[0], 10) : NaN;
    const name = part
      .replace(/\d+/g, " ")
      .replace(/\b(years?|yrs?|old|aged?|is|yes|yeah|yep)\b/gi, " ")
      .replace(/[()[\].:;!?-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!name) return [];
    return [{ id: crypto.randomUUID(), name, ...(age >= 0 && age < 30 ? { age } : {}) }];
  });
}
