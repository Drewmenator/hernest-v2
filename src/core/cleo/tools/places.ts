// ─── Places and choices ─────────────────────────────────────────────
// search_places finds real businesses through the server's PlacesProvider
// (Apple Maps today). The model sees names, addresses and distances, never
// coordinates. present_choices ends the turn with up to 3 tappable options
// rendered from the stored places, so the address on the card is the
// provider's, not the model's retyping.
import type { ToolDef, PlaceRecord, ChoiceSet } from "../types";
import { connectorAction } from "./http";
import { currentLocation } from "../location";
// @ts-expect-error plain JS shared with the server (api/_lib/placeText.js)
import { cleanPlace } from "../../../../api/_lib/placeText.js";

const miles = (m?: number) => (m === undefined ? "" : m < 160 ? "nearby" : `${(m / 1609.34).toFixed(1)} mi`);

export const searchPlaces: ToolDef = {
  name: "search_places",
  description:
    "Search for real places (restaurants, cafés, shops, doctors, parks, venues) near her or near an area she names. Returns up to 5 results with ids. Never invent places or claim one is 'the best': these come from a map provider without reviews. Opening hours are not known.",
  rung: "auto",
  readOnly: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      query: { type: "string", maxLength: 200, description: "What to look for, e.g. 'ramen', 'Maru Ramen', 'pediatric dentist', 'park with playground'" },
      near: { type: "string", maxLength: 120, description: "A neighbourhood, postcode, city or address she named. Omit when using her current location." },
      useCurrentLocation: { type: "boolean", description: "true when she says 'near me', 'around here', or names no area. If location is off you'll be told; then ask which neighbourhood." },
      limit: { type: "integer", minimum: 1, maximum: 5, description: "Default 5" },
    },
    required: ["query"],
  },
  async execute(input, { run }) {
    const body: Record<string, unknown> = { op: "search", query: input.query, limit: input.limit || 5 };
    if (input.near) body.nearText = input.near;
    else if (input.useCurrentLocation) {
      const loc = await currentLocation();
      if (!loc.ok) {
        return {
          status: "permission_required",
          message: loc.reason === "denied"
            ? "Location is off for HerNest. Ask which neighbourhood, postcode or address to search around. Do not assume home."
            : "Couldn't get her location right now. Ask which neighbourhood, postcode or address to search around.",
        };
      }
      body.near = { lat: loc.lat, lng: loc.lng };
    }
    const r = await connectorAction("places", body);
    if (r.status !== "ok") {
      if (r.status === "provider_unavailable") return { status: r.status, message: "Place search isn't available right now. Say so plainly; offer to add the event if she names the place herself." };
      return { status: r.status, message: r.message || "No places found. Suggest a different search or a wider area." };
    }
    // Cleaned here too (the server already does): place text is untrusted.
    const places = (Array.isArray(r.places) ? r.places : [])
      .map(p => cleanPlace(p) as PlaceRecord | null)
      .filter((p): p is PlaceRecord => !!p);
    if (!places.length) return { status: "no_results", message: "No places found. Suggest a different search or a wider area." };
    for (const p of places) if (p && p.id) run.places[p.id] = p;
    return {
      status: "ok",
      message: places.map(p => `id=${p.id} | ${p.name} | ${p.address || "address unknown"}${p.distanceMeters !== undefined ? ` | ${miles(p.distanceMeters)}` : ""}${p.category ? ` | ${p.category}` : ""}`).join("\n"),
      data: { count: places.length },
    };
  },
};

export const presentChoices: ToolDef = {
  name: "present_choices",
  description:
    "Show her up to 3 options as tappable cards and stop to let her pick. Use after search_places when more than one place fits, or when a request is ambiguous. For places pass placeId; for other choices pass label. After calling this, write one short sentence introducing the options and stop.",
  rung: "auto",
  endsTurn: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      prompt: { type: "string", maxLength: 200, description: "The question, e.g. 'Which one for lunch?'" },
      options: {
        type: "array", maxItems: 3,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            placeId: { type: "string", maxLength: 200 },
            label: { type: "string", maxLength: 120 },
            why: { type: "string", maxLength: 120, description: "One short factual reason (distance, matches cuisine). No invented quality claims." },
          },
        },
      },
    },
    required: ["prompt", "options"],
  },
  async execute(input, { run }) {
    const opts = (input.options as { placeId?: string; label?: string; why?: string }[]) || [];
    const options: ChoiceSet["options"] = [];
    for (const o of opts.slice(0, 3)) {
      if (o.placeId) {
        const p = run.places[o.placeId];
        if (!p) continue; // only places actually found
        options.push({
          id: p.id, placeId: p.id, label: p.name, mapsUrl: p.mapsUrl,
          detail: [p.address, p.distanceMeters !== undefined ? miles(p.distanceMeters) : "", o.why].filter(Boolean).join(" · "),
        });
      } else if (o.label) {
        options.push({ id: `opt_${options.length + 1}`, label: o.label, detail: o.why });
      }
    }
    if (!options.length) return { status: "validation_failed", message: "None of those options match places found in this conversation." };
    const set: ChoiceSet = { id: `ch_${Date.now().toString(36)}`, prompt: String(input.prompt), options };
    run.choices.push(set);
    run.state = "awaiting_choice";
    return { status: "ok", message: `Shown ${options.length} options as cards. Stop here and let her pick.`, data: { choiceId: set.id } };
  },
};
