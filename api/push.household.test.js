// POST /api/push?action=household: tell the rest of the household, or one
// person in it (toUid), what the caller just did. toUid must be someone in
// the caller's own household, so nobody can push a stranger.
import { describe, it, expect, vi, beforeEach } from "vitest";

const sent = vi.hoisted(() => ({ toUser: [], toHousehold: [], members: ["alex", "sam"] }));
vi.mock("./_lib/secure.js", () => ({
  adminDb: { doc: () => ({ async get() { return { data: () => ({ name: "Sam" }) }; } }) },
  verifyAuth: async () => "sam",
  applyCors: () => false,
}));
vi.mock("./_lib/push.js", () => ({
  sendPushToUser: async (uid, msg) => { sent.toUser.push([uid, msg]); return { sent: 1, pruned: 0 }; },
  notifyHousehold: async (uid, msg) => { sent.toHousehold.push([uid, msg]); return { sent: 2 }; },
  householdMemberUids: async () => sent.members,
  sendMorningBriefingTo: vi.fn(), sendEveningRecapTo: vi.fn(), sendWeeklyRecapTo: vi.fn(),
}));
vi.mock("./_lib/localTime.js", () => ({ wallClockNow: vi.fn(), briefingZone: vi.fn(), pickTimeZone: vi.fn() }));

import handler from "./push.js";

const call = (body) => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method: "POST", query: { action: "household" }, headers: {}, body }, res).then(() => res);
};

beforeEach(() => { sent.toUser = []; sent.toHousehold = []; sent.members = ["alex", "sam"]; });

describe("household push", () => {
  it("without toUid, everyone else in the household hears (as before)", async () => {
    const res = await call({ summary: "added a task: buy milk", screen: "plan" });
    expect(res.body).toMatchObject({ success: true });
    expect(sent.toHousehold).toEqual([["sam", { title: "Sam", body: "added a task: buy milk", data: { screen: "plan" } }]]);
    expect(sent.toUser).toEqual([]);
  });

  it("with toUid, only that person hears", async () => {
    const res = await call({ summary: "finished: Pick up the kids", screen: "plan", toUid: "alex" });
    expect(res.body).toMatchObject({ success: true, sent: 1 });
    expect(sent.toUser).toEqual([["alex", { title: "Sam", body: "finished: Pick up the kids", data: { screen: "plan" } }]]);
    expect(sent.toHousehold).toEqual([]);
  });

  it("refuses someone outside the caller's household", async () => {
    const res = await call({ summary: "hello", toUid: "stranger" });
    expect(res.statusCode).toBe(403);
    expect(sent.toUser).toEqual([]);
    expect(sent.toHousehold).toEqual([]);
  });

  it("refuses yourself, an empty recipient and a non-text recipient", async () => {
    for (const toUid of ["sam", "", 7, null]) {
      const res = await call({ summary: "hello", toUid });
      expect(res.statusCode, String(toUid)).toBe(400);
    }
    expect(sent.toUser).toEqual([]);
    expect(sent.toHousehold).toEqual([]);
  });
});
