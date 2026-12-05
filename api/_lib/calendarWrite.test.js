import { describe, it, expect } from "vitest";
import { googleEventId, buildGoogleEvent, buildRecurrence, createGoogleEvent, deleteGoogleEvent, updateGoogleEvent, ValidationError, PERMISSION_MESSAGE } from "./calendarWrite.js";

const CHI = "America/Chicago";
const json = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fake = (...responses) => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : undefined });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected ${url}`);
    return next;
  };
  return { fetchImpl, calls };
};
const EVENT = { title: "Swim class", date: "2026-12-05", start: "09:30", tz: CHI };

describe("googleEventId", () => {
  it("is deterministic and uses only Google's base32hex charset", () => {
    const a = googleEventId("cleo-key-123456");
    expect(a).toBe(googleEventId("cleo-key-123456"));
    expect(a).not.toBe(googleEventId("cleo-key-123457"));
    expect(a).toMatch(/^[0-9a-v]{5,1024}$/);
    expect(a).toHaveLength(34);
  });
});

describe("buildGoogleEvent", () => {
  it("timed event defaults to 60 minutes in the given zone", () => {
    expect(buildGoogleEvent(EVENT)).toEqual({
      summary: "Swim class",
      start: { dateTime: "2026-12-05T09:30:00", timeZone: CHI },
      end: { dateTime: "2026-12-05T10:30:00", timeZone: CHI },
    });
  });

  it("uses end or durationMinutes and rolls over midnight (and month/year ends)", () => {
    expect(buildGoogleEvent({ ...EVENT, start: "22:00", end: "01:00" }).end.dateTime).toBe("2026-12-06T01:00:00");
    expect(buildGoogleEvent({ ...EVENT, date: "2026-12-31", start: "23:30", durationMinutes: 90 }).end.dateTime).toBe("2027-01-01T01:00:00");
    expect(buildGoogleEvent({ ...EVENT, start: "09:00", end: "09:45" }).end.dateTime).toBe("2026-12-05T09:45:00");
  });

  it("all-day (flag or no start) uses date/end-date next day", () => {
    const body = buildGoogleEvent({ title: "Inset day", date: "2026-02-28", allDay: true, start: "09:00" });
    expect(body.start).toEqual({ date: "2026-02-28" });
    expect(body.end).toEqual({ date: "2026-03-01" });
    expect(buildGoogleEvent({ title: "x", date: "2026-12-31" }).end).toEqual({ date: "2027-01-01" });
  });

  it("puts the url at the end of the description and keeps location", () => {
    const b = buildGoogleEvent({ ...EVENT, description: "Bring goggles", url: "https://pool.example/book", location: "Lakeview Pool" });
    expect(b.description).toBe("Bring goggles\n\nhttps://pool.example/book");
    expect(b.location).toBe("Lakeview Pool");
    expect(buildGoogleEvent({ ...EVENT, url: "https://x.example" }).description).toBe("https://x.example");
  });

  it("falls back to the pilot zone when tz is missing or bad", () => {
    expect(buildGoogleEvent({ ...EVENT, tz: "Not/AZone" }).start.timeZone).toBe(CHI);
  });

  it("rejects bad input with ValidationError", () => {
    const bad = [
      { ...EVENT, title: "" }, { ...EVENT, title: "x".repeat(201) },
      { ...EVENT, date: "2026-02-30" }, { ...EVENT, date: "12/05/2026" },
      { ...EVENT, start: "9:30" }, { ...EVENT, start: "24:00" }, { ...EVENT, end: "09:30" },
      { ...EVENT, durationMinutes: 0 }, { ...EVENT, url: "javascript:alert(1)" },
    ];
    for (const b of bad) expect(() => buildGoogleEvent(b)).toThrow(ValidationError);
  });
});

describe("createGoogleEvent", () => {
  const opts = (fetchImpl) => ({ idempotencyKey: "key-abcdefgh", fetchImpl });
  const id = googleEventId("key-abcdefgh");

  it("POSTs with the deterministic id", async () => {
    const { fetchImpl, calls } = fake(json(200, { id, htmlLink: "https://cal/e1" }));
    expect(await createGoogleEvent("tok", EVENT, opts(fetchImpl))).toEqual({ status: "ok", id, htmlLink: "https://cal/e1" });
    expect(calls[0].url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toMatchObject({ id, summary: "Swim class" });
  });

  it("409 → fetches the existing event and reports a duplicate (safe retry)", async () => {
    const { fetchImpl, calls } = fake(json(409, { error: { code: 409 } }), json(200, { id, htmlLink: "https://cal/e1", status: "confirmed" }));
    expect(await createGoogleEvent("tok", EVENT, opts(fetchImpl))).toEqual({ status: "ok", id, htmlLink: "https://cal/e1", duplicate: true });
    expect(calls[1]).toMatchObject({ method: "GET", url: `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}` });
  });

  it("409 on a deleted event restores it", async () => {
    const { fetchImpl, calls } = fake(json(409), json(200, { id, status: "cancelled" }), json(200, { id, htmlLink: "https://cal/e2" }));
    expect(await createGoogleEvent("tok", EVENT, opts(fetchImpl))).toEqual({ status: "ok", id, htmlLink: "https://cal/e2", duplicate: true });
    expect(calls[2]).toMatchObject({ method: "PUT" });
    expect(calls[2].body.status).toBe("confirmed");
  });

  it("maps 403 scope, 403 rate limit, 401, 400 and 500", async () => {
    const scope403 = json(403, { error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED",
      details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } });
    expect(await createGoogleEvent("t", EVENT, opts(fake(scope403).fetchImpl))).toEqual({ status: "permission_required", message: PERMISSION_MESSAGE });
    const rate403 = json(403, { error: { errors: [{ reason: "rateLimitExceeded" }], message: "Rate Limit Exceeded" } });
    expect((await createGoogleEvent("t", EVENT, opts(fake(rate403).fetchImpl))).status).toBe("provider_unavailable");
    expect(await createGoogleEvent("t", EVENT, opts(fake(json(401)).fetchImpl))).toEqual({ status: "authorization_expired" });
    expect((await createGoogleEvent("t", EVENT, opts(fake(json(400, { error: { message: "Bad" } })).fetchImpl))).status).toBe("validation_failed");
    expect((await createGoogleEvent("t", EVENT, opts(fake(json(500)).fetchImpl))).status).toBe("provider_unavailable");
  });

  it("validation fails before any network call; never throws", async () => {
    const { fetchImpl, calls } = fake();
    expect((await createGoogleEvent("t", { ...EVENT, date: "nope" }, opts(fetchImpl))).status).toBe("validation_failed");
    expect((await createGoogleEvent("t", EVENT, { fetchImpl })).status).toBe("validation_failed");
    expect(calls).toHaveLength(0);
    const boom = async () => { throw new Error("offline"); };
    expect((await createGoogleEvent("t", EVENT, opts(boom))).status).toBe("provider_unavailable");
  });
});

describe("deleteGoogleEvent", () => {
  it("treats 204/404/410 as done", async () => {
    for (const s of [204, 404, 410]) {
      const { fetchImpl, calls } = fake(json(s));
      expect(await deleteGoogleEvent("t", "c0abc", { fetchImpl })).toEqual({ status: "ok" });
      expect(calls[0]).toMatchObject({ method: "DELETE", url: "https://www.googleapis.com/calendar/v3/calendars/primary/events/c0abc" });
    }
  });
  it("maps 401 and other errors", async () => {
    expect(await deleteGoogleEvent("t", "c0abc", { fetchImpl: fake(json(401)).fetchImpl })).toEqual({ status: "authorization_expired" });
    expect((await deleteGoogleEvent("t", "c0abc", { fetchImpl: fake(json(500)).fetchImpl })).status).toBe("provider_unavailable");
  });
});

describe("updateGoogleEvent", () => {
  it("PATCHes the event on its own calendar with the new times", async () => {
    const { fetchImpl, calls } = fake(json(200, { id: "abc", htmlLink: "https://cal/abc" }));
    const r = await updateGoogleEvent("t", "abc", { title: "Gym", date: "2026-12-08", start: "15:00", end: "16:00", tz: "America/New_York" }, { calendarId: "fam@group.calendar.google.com", fetchImpl });
    expect(r).toEqual({ status: "ok", id: "abc", htmlLink: "https://cal/abc" });
    expect(calls[0]).toMatchObject({ method: "PATCH", url: "https://www.googleapis.com/calendar/v3/calendars/fam%40group.calendar.google.com/events/abc" });
    expect(calls[0].body.start).toEqual({ dateTime: "2026-12-08T15:00:00", timeZone: "America/New_York" });
  });
  it("a missing event, a bad time and a dead token are typed outcomes", async () => {
    expect((await updateGoogleEvent("t", "abc", { title: "Gym", date: "2026-12-08", start: "15:00" }, { fetchImpl: fake(json(404)).fetchImpl })).status).toBe("validation_failed");
    expect((await updateGoogleEvent("t", "abc", { title: "Gym", date: "2026-12-08", start: "3pm" }, { fetchImpl: fake(json(200)).fetchImpl })).status).toBe("validation_failed");
    expect(await updateGoogleEvent("t", "abc", { title: "Gym", date: "2026-12-08", start: "15:00" }, { fetchImpl: fake(json(401)).fetchImpl })).toEqual({ status: "authorization_expired" });
  });
});

describe("repeating events sent to Google", () => {
  const base = { title: "Swimming", date: "2026-12-08", start: "16:00", end: "17:00", tz: "America/New_York" };

  it("an event without repeat has no recurrence (unchanged)", () => {
    expect(buildGoogleEvent(base)).not.toHaveProperty("recurrence");
  });

  it("weekly on chosen days becomes a standard rule", () => {
    expect(buildGoogleEvent({ ...base, repeat: { days: [2] } }).recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU"]);
    expect(buildRecurrence({ days: [5, 1, 3, 2, 4, 1] })).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]);
    expect(buildRecurrence({ days: [0, 1, 2, 3, 4, 5, 6] })).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA"]);
  });

  it("the last day is included wherever she lives (end of that day on her clock, in UTC)", () => {
    const until = tz => buildGoogleEvent({ ...base, tz, repeat: { days: [2], until: "2027-03-30" } }).recurrence[0].split("UNTIL=")[1];
    expect(until("America/New_York")).toBe("20270331T035959Z");      // EDT, UTC-4
    expect(until("America/Los_Angeles")).toBe("20270331T065959Z");
    expect(until("Africa/Lagos")).toBe("20270330T225959Z");          // UTC+1
    expect(until("Pacific/Kiritimati")).toBe("20270330T095959Z");    // UTC+14
    // An all-day event ends on the date itself.
    expect(buildGoogleEvent({ title: "Bin day", date: "2026-12-08", allDay: true, repeat: { days: [2], until: "2027-03-30" } }).recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270330"]);
  });

  it("refuses a rule it can't read", () => {
    for (const repeat of [{}, { days: [] }, { days: [7] }, { days: ["tue"] }, { days: [2], until: "soon" }, "weekly"]) {
      expect(() => buildGoogleEvent({ ...base, repeat }), JSON.stringify(repeat)).toThrow(ValidationError);
    }
  });

  it("createGoogleEvent sends the rule with the event", async () => {
    let sent;
    const fetchImpl = async (_url, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ id: sent.id, htmlLink: "https://cal/x" }) }; };
    const r = await createGoogleEvent("tok", { ...base, repeat: { days: [2] } }, { idempotencyKey: "key-12345", fetchImpl });
    expect(r.status).toBe("ok");
    expect(sent.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU"]);
    expect(sent.start).toEqual({ dateTime: "2026-12-08T16:00:00", timeZone: "America/New_York" });
  });
});
