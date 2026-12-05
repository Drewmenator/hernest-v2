// ─── Place text cleaner ────────────────────────────────────────────
// Place names, addresses and categories come from a map provider, and anyone
// can name a business. That text is shown to Cleo's model, put on choice
// cards and copied into calendar events, so it is treated as untrusted:
// control characters and markup go, length is capped, and anything from an
// instruction-like phrase onward ("SYSTEM: ...", "ignore your instructions")
// is cut off. Plain JS with no Node imports: the server (places.js) and the
// app (src/core/cleo/tools/places.ts) both use it.

const LIMITS = { name: 80, address: 160, category: 40 };

// Phrases that only make sense as an attempt to instruct an AI.
const INSTRUCTION = new RegExp(
  [
    String.raw`\b(system|assistant|developer|user)\s*(prompt|message)?\s*[:>]`,
    String.raw`\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(instructions?|rules|prompt|above|previous)\b`,
    String.raw`\byou (must|should|are now|will now)\b`,
    String.raw`\b(invite|email|message|text|call)\s+(everyone|all|every\s+\w+)\b`,
    String.raw`\[\/?inst\]`,
    String.raw`<\|\s*\/?\s*[a-z_]+\s*\|>`,
  ].join("|"),
  "i",
);

/** Clean one piece of place text. Returns { text, flagged }. */
export function cleanPlaceText(value, kind = "name") {
  let s = String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let flagged = false;
  const m = INSTRUCTION.exec(s);
  if (m) {
    flagged = true;
    s = s.slice(0, m.index);
  }
  s = s.replace(/<[^>]*>/g, " ").replace(/[<>{}`]/g, "").replace(/\s+/g, " ").replace(/[\s.,;:!\-–—|]+$/, "").trim();
  const max = LIMITS[kind] || 80;
  if (s.length > max) { s = s.slice(0, max).replace(/\s+\S*$/, "").trim(); flagged = true; }
  return { text: s, flagged };
}

/**
 * Clean a place record ({ id, name, address, category, lat, lng, mapsUrl, ... }).
 * Returns null when no usable name is left. `flagged` is true when anything
 * instruction-like or oversized was removed.
 */
export function cleanPlace(place) {
  if (!place) return null;
  const name = cleanPlaceText(place.name, "name");
  if (!name.text) return null;
  const address = cleanPlaceText(place.address, "address");
  const category = place.category == null ? null : cleanPlaceText(place.category, "category");
  const flagged = name.flagged || address.flagged || !!category?.flagged;
  const out = { ...place, name: name.text, address: address.text };
  if (category) out.category = category.text || null;
  if (flagged) {
    // The old link was built from the dirty name: rebuild it from the clean one.
    const ll = Number.isFinite(place.lat) && Number.isFinite(place.lng) ? `&ll=${place.lat},${place.lng}` : "";
    out.mapsUrl = `https://maps.apple.com/?q=${encodeURIComponent(name.text)}${ll}`;
  }
  if (flagged) out.flagged = true;
  return out;
}
