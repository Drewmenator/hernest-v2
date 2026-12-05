// ─── Drafts: a message she sends herself ─────────────────────────────
// Cleo never sends anything. The draft becomes a card with Copy and Open in
// Mail / Messages, so the send is one tap and always hers.
import type { ToolDef, MessageDraft } from "../types";

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/;

// Pure: keeps an address only if it looks like one for the channel.
export function cleanDraft(input: Record<string, unknown>): MessageDraft | null {
  const body = String(input.body || "").trim();
  if (!body) return null;
  const channel = input.channel === "text" ? "text" : "email";
  const raw = String(input.address || "").trim();
  const phone = raw.replace(/[^\d+]/g, "");
  const address = channel === "email" ? (EMAIL.test(raw) ? raw : undefined) : (phone.replace(/\D/g, "").length >= 7 ? phone : undefined);
  const to = String(input.to || "").trim().slice(0, 60) || undefined;
  const subject = channel === "email" ? String(input.subject || "").trim().slice(0, 120) || undefined : undefined;
  return { channel, body: body.slice(0, 2000), ...(to ? { to } : {}), ...(address ? { address } : {}), ...(subject ? { subject } : {}) };
}

// Pure: the link that opens her mail or messages app with it filled in.
export function draftLink(d: MessageDraft): string {
  // iOS (the app) reads "sms:<number>&body=".
  if (d.channel === "text") return `sms:${d.address || ""}&body=${encodeURIComponent(d.body)}`;
  const q = [d.subject ? `subject=${encodeURIComponent(d.subject)}` : "", `body=${encodeURIComponent(d.body)}`].filter(Boolean).join("&");
  return `mailto:${d.address ? encodeURIComponent(d.address).replace("%40", "@") : ""}?${q}`;
}

export const draftMessage: ToolDef = {
  name: "draft_message",
  description: "Show a drafted email or text she will send herself (to a teacher, sitter, coach, doctor's office, another parent). It appears as a card with Copy and Open in Mail / Messages. Nothing is sent. Use whenever she asks you to write, draft or reply to a message.",
  rung: "auto",
  readOnly: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      channel: { type: "string", enum: ["email", "text"] },
      to: { type: "string", maxLength: 60, description: "Who it's for, e.g. 'Ms. Lee'" },
      address: { type: "string", maxLength: 120, description: "Their email or phone number, only if it appears in HOUSEHOLD CONTEXT or she gave it. Never guess." },
      subject: { type: "string", maxLength: 120, description: "Email only" },
      body: { type: "string", maxLength: 2000, description: "The message, ready to send, signed with her first name" },
    },
    required: ["channel", "body"],
  },
  async execute(input) {
    const draft = cleanDraft(input);
    if (!draft) return { status: "validation_failed", message: "The draft was empty." };
    return {
      status: "ok",
      message: `Draft shown to her as a card with Copy and Open in ${draft.channel === "email" ? "Mail" : "Messages"}${draft.address ? "" : " (no address filled in)"}. Nothing was sent; she sends it herself. Don't repeat the draft in your reply.`,
      data: { draft },
    };
  },
};
