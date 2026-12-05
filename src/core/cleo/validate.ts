// ─── Strict input validation for tool calls ─────────────────────────
// The model's JSON is never trusted: every call is checked against the
// tool's schema before anything runs. Unknown fields are dropped when the
// schema says additionalProperties: false (rather than failing the call).
import type { JsonSchema, SchemaProp } from "./types";

export type Validated = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

function checkProp(name: string, v: unknown, p: SchemaProp): string | null {
  switch (p.type) {
    case "string":
      if (typeof v !== "string") return `${name} must be text`;
      if (p.maxLength && v.length > p.maxLength) return `${name} is too long`;
      if (p.enum && !p.enum.includes(v)) return `${name} must be one of ${p.enum.join(", ")}`;
      if (p.pattern && !new RegExp(p.pattern).test(v)) return `${name} has the wrong format`;
      return null;
    case "number":
    case "integer":
      if (typeof v !== "number" || Number.isNaN(v)) return `${name} must be a number`;
      if (p.type === "integer" && !Number.isInteger(v)) return `${name} must be a whole number`;
      if (p.minimum !== undefined && v < p.minimum) return `${name} is too small`;
      if (p.maximum !== undefined && v > p.maximum) return `${name} is too large`;
      return null;
    case "boolean":
      return typeof v === "boolean" ? null : `${name} must be true or false`;
    case "array": {
      if (!Array.isArray(v)) return `${name} must be a list`;
      if (p.maxItems && v.length > p.maxItems) return `${name} has too many items`;
      if (p.items) {
        for (let i = 0; i < v.length; i++) {
          const err = p.items.type === "object" && "properties" in p.items && p.items.properties
            ? validateObject(`${name}[${i}]`, v[i], p.items as JsonSchema)
            : checkProp(`${name}[${i}]`, v[i], p.items as SchemaProp);
          if (err && typeof err === "string") return err;
        }
      }
      return null;
    }
    case "object":
      if (!v || typeof v !== "object" || Array.isArray(v)) return `${name} must be an object`;
      return null;
  }
}

function validateObject(name: string, v: unknown, s: JsonSchema): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return `${name} must be an object`;
  const obj = v as Record<string, unknown>;
  for (const r of s.required || []) {
    if (obj[r] === undefined || obj[r] === null || obj[r] === "") return `${name ? name + "." : ""}${r} is required`;
  }
  for (const [k, p] of Object.entries(s.properties)) {
    if (obj[k] === undefined || obj[k] === null) continue;
    const err = checkProp(k, obj[k], p);
    if (err) return err;
  }
  return null;
}

export function validateInput(schema: JsonSchema, input: unknown): Validated {
  const err = validateObject("", input, schema);
  if (err) return { ok: false, error: err.replace(/^\./, "") };
  const obj = input as Record<string, unknown>;
  const value: Record<string, unknown> = {};
  for (const k of Object.keys(schema.properties)) {
    if (obj[k] !== undefined && obj[k] !== null) value[k] = typeof obj[k] === "string" ? (obj[k] as string).trim() : obj[k];
  }
  if (schema.additionalProperties !== false) {
    for (const k of Object.keys(obj)) if (!(k in value)) value[k] = obj[k];
  }
  return { ok: true, value };
}

export const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";
export const TIME_PATTERN = "^([01]\\d|2[0-3]):[0-5]\\d$";
