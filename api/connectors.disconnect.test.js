// Disconnect: cancel access at the provider (best effort), delete our copy.
// Also routes Cleo's tools: action=places and action=calendar_write.
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({ docs: new Map(), uid: "u1", google: { accessToken: "g-tok" } }));
vi.mock("./_lib/googleToken.js", () => ({ freshGoogleToken: async () => store.google }));
vi.mock("./_lib/secure.js", () => ({
  adminDb: {
    doc: (path) => ({
      async get() { const d = store.docs.get(path); return { exists: !!d, data: () => d }; },
      async delete() { store.docs.delete(path); },
    }),
  },
  verifyAuth: async () => store.uid,
  applyCors: () => false,
  encryptSecret: (s) => s, decryptSecret: (s) => s, openToken: (s) => s || null, isSealed: () => true,
}));

import handler, { revokeAtProvider } from "./connectors.js";

const call = (provider, method = "POST") => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method, query: { provider, action: "disconnect" }, headers: {} }, res).then(() => res);
};

beforeEach(() => { store.docs.clear(); store.uid = "u1"; store.google = { accessToken: "g-tok" }; vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("disconnect", () => {
  it("cancels Oura's access and deletes the stored sign-in and data", async () => {
    store.docs.set("users/u1/integrations/oura", { accessToken: "oura-tok", refreshToken: "oura-ref", lastSleepHours: 7 });
    const f = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", f);
    const res = await call("oura");
    expect(res.body).toEqual({ ok: true, revoked: true });
    expect(f.mock.calls[0][0]).toBe("https://api.ouraring.com/oauth/revoke?access_token=oura-tok");
    expect(store.docs.has("users/u1/integrations/oura")).toBe(false);
  });

  it("still disconnects if the provider can't be reached", async () => {
    store.docs.set("users/u1/integrations/gmail", { accessToken: "a", refreshToken: "r" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const res = await call("gmail");
    expect(res.body).toEqual({ ok: true, revoked: false });
    expect(store.docs.has("users/u1/integrations/gmail")).toBe(false);
  });

  it("only signed-in users, only POST, only known services", async () => {
    expect((await call("oura", "GET")).statusCode).toBe(405);
    expect((await call("plaid")).statusCode).toBe(400);
    store.uid = null;
    expect((await call("oura")).statusCode).toBe(401);
  });

  it("revokes Google with the refresh token; Outlook has nothing to revoke", async () => {
    const f = vi.fn(async () => ({ ok: true }));
    expect(await revokeAtProvider("google", { accessToken: "a", refreshToken: "r" }, f)).toBe(true);
    expect(f.mock.calls[0][0]).toBe("https://oauth2.googleapis.com/revoke?token=r");
    expect(await revokeAtProvider("outlook", { accessToken: "a" }, f)).toBe(false);
    expect(await revokeAtProvider("oura", {}, f)).toBe(false);
  });
});

const post = (action, body, method = "POST") => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method, query: { action }, headers: {}, body }, res).then(() => res);
};
const reply = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe("Cleo tools routing", () => {
  it("POST only, signed-in only", async () => {
    expect((await post("places", {}, "GET")).statusCode).toBe(405);
    store.uid = null;
    expect((await post("calendar_write", {})).statusCode).toBe(401);
  });

  it("places: 400 on validation, 503 when Apple Maps isn't configured", async () => {
    vi.stubEnv("APPLE_MAPS_TEAM_ID", "");
    const bad = await post("places", { op: "search", query: "" });
    expect(bad.statusCode).toBe(400);
    expect(bad.body.status).toBe("validation_failed");
    expect((await post("places", { op: "nope" })).statusCode).toBe(400);
    const off = await post("places", { op: "search", query: "coffee" });
    expect(off.statusCode).toBe(503);
    expect(off.body.status).toBe("provider_unavailable");
  });

  it("calendar_write: requires an idempotency key and a google provider", async () => {
    const event = { title: "Swim", date: "2026-12-05", start: "09:00" };
    expect((await post("calendar_write", { provider: "google", op: "create", event, idempotencyKey: "short" })).statusCode).toBe(400);
    expect((await post("calendar_write", { provider: "outlook", op: "create", event, idempotencyKey: "long-enough-key" })).statusCode).toBe(400);
  });

  it("calendar_write: maps token problems to permission/expired outcomes", async () => {
    const body = { provider: "google", op: "delete", id: "c0abc" };
    store.google = { error: "not_connected" };
    expect(await post("calendar_write", body)).toMatchObject({ statusCode: 200, body: { status: "permission_required", message: "Google Calendar isn't connected." } });
    store.google = { error: "reauth_required" };
    expect(await post("calendar_write", body)).toMatchObject({ statusCode: 200, body: { status: "authorization_expired" } });
  });

  it("calendar_write: creates with the user's tz; 502 when Google is down", async () => {
    const f = vi.fn(async () => reply(200, { id: "c0x", htmlLink: "https://cal/x" }));
    vi.stubGlobal("fetch", f);
    const res = await post("calendar_write", {
      provider: "google", op: "create", idempotencyKey: "cleo-msg-12345", tz: "Europe/London",
      event: { title: "Swim", date: "2026-12-05", start: "09:00" },
    });
    expect(res).toMatchObject({ statusCode: 200, body: { status: "ok", htmlLink: "https://cal/x" } });
    const sent = JSON.parse(f.mock.calls[0][1].body);
    expect(sent.start).toEqual({ dateTime: "2026-12-05T09:00:00", timeZone: "Europe/London" });
    expect(f.mock.calls[0][1].headers.Authorization).toBe("Bearer g-tok");

    vi.stubGlobal("fetch", vi.fn(async () => reply(503)));
    expect((await post("calendar_write", { provider: "google", op: "delete", id: "c0x" })).statusCode).toBe(502);
  });
});
