// Timing guards for the evening ("Tomorrow, sorted") and weekly ("Handled")
// pushes: the right local hours only, never overnight, never twice.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eveningDue, weeklyDue, claimPush, EVENING_HOUR, EVENING_WINDOW_END, WEEKLY_HOUR, WEEKLY_WINDOW_END } from "./localTime.js";
import { fakeDb } from "./fakeDb.testutil.js";

const at = iso => new Date(iso);
const ZONES = ["America/Los_Angeles", "America/Chicago", "America/New_York", "Europe/London", "Africa/Lagos", "Asia/Kolkata", "Asia/Kathmandu", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"];
const crons = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")).crons;
const cronHours = crons.map(c => Number(c.schedule.split(" ")[1]));
const stamp = (day, h, min) => new Date(`${day}T${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00Z`);

describe("eveningDue", () => {
  // 21 Oct 2026: Lagos is UTC+1, New York UTC-4.
  it("sends between 7pm and 9pm local only", () => {
    expect(eveningDue({ timeZone: "Africa/Lagos", now: at("2026-10-21T18:05:00Z"), lastSentDate: null })).toEqual({ send: true, localDate: "2026-10-21" });
    expect(eveningDue({ timeZone: "Africa/Lagos", now: at("2026-10-21T19:59:00Z"), lastSentDate: null }).send).toBe(true);
    expect(eveningDue({ timeZone: "Africa/Lagos", now: at("2026-10-21T17:59:00Z"), lastSentDate: null }).send).toBe(false);
    expect(eveningDue({ timeZone: "Africa/Lagos", now: at("2026-10-21T20:00:00Z"), lastSentDate: null }).send).toBe(false);
  });
  it("never fires overnight or in the morning, in any zone", () => {
    for (const tz of ZONES) for (let h = 0; h < 24; h++) for (const min of [0, 30, 59]) {
      const now = stamp("2026-07-15", h, min);
      const local = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit" }).format(now));
      const { send } = eveningDue({ timeZone: tz, now, lastSentDate: null });
      expect(send, `${tz} at local ${local}h`).toBe(local >= EVENING_HOUR && local < EVENING_WINDOW_END);
    }
  });
  it("doesn't send twice on one local date, and does again the next day", () => {
    expect(eveningDue({ timeZone: "America/New_York", now: at("2026-10-21T23:30:00Z"), lastSentDate: "2026-10-21" }).send).toBe(false);
    expect(eveningDue({ timeZone: "America/New_York", now: at("2026-10-22T23:30:00Z"), lastSentDate: "2026-10-21" }).send).toBe(true);
  });
  it("is off for an unknown zone", () => {
    expect(eveningDue({ timeZone: "Mars/Olympus", now: at("2026-10-21T19:30:00Z"), lastSentDate: null }).send).toBe(false);
  });
});

describe("weeklyDue", () => {
  // 25 Oct 2026 is a Sunday.
  it("sends on Sunday 5pm to 7pm local only", () => {
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-25T16:10:00Z"), lastSentDate: null })).toEqual({ send: true, localDate: "2026-10-25" });
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-25T15:59:00Z"), lastSentDate: null }).send).toBe(false);
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-25T18:00:00Z"), lastSentDate: null }).send).toBe(false);
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-24T16:10:00Z"), lastSentDate: null }).send).toBe(false);
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-26T16:10:00Z"), lastSentDate: null }).send).toBe(false);
  });
  it("goes by the user's Sunday, not UTC's", () => {
    // 06:30 UTC Sunday is 17:30 Sunday in Sydney (UTC+11); 17:30 UTC Sunday is already Monday there.
    expect(weeklyDue({ timeZone: "Australia/Sydney", now: at("2026-10-25T06:30:00Z"), lastSentDate: null }).send).toBe(true);
    expect(weeklyDue({ timeZone: "Australia/Sydney", now: at("2026-10-25T17:30:00Z"), lastSentDate: null }).send).toBe(false);
    // 00:30 UTC Monday is still Sunday 5:30pm in Los Angeles.
    expect(weeklyDue({ timeZone: "America/Los_Angeles", now: at("2026-10-26T00:30:00Z"), lastSentDate: null }).send).toBe(true);
  });
  it("doesn't send twice on the same Sunday", () => {
    expect(weeklyDue({ timeZone: "Africa/Lagos", now: at("2026-10-25T17:10:00Z"), lastSentDate: "2026-10-25" }).send).toBe(false);
  });
});

describe("the existing hourly crons reach both windows", () => {
  it("windows are two hours wide (Hobby fires anywhere inside the hour)", () => {
    expect(EVENING_WINDOW_END - EVENING_HOUR).toBeGreaterThanOrEqual(2);
    expect(WEEKLY_WINDOW_END - WEEKLY_HOUR).toBeGreaterThanOrEqual(2);
  });
  it("every zone gets an evening run, however late in the hour it fires", () => {
    for (const day of ["2026-01-15", "2026-07-15"]) for (const tz of ZONES) {
      const due = cronHours.some(h => [0, 59].every(min => eveningDue({ timeZone: tz, now: stamp(day, h, min), lastSentDate: null }).send));
      expect(due, `${tz} on ${day}`).toBe(true);
    }
  });
  it("every zone gets a Sunday recap run", () => {
    // Local Sunday 25 Oct 2026 can fall on UTC Saturday, Sunday or Monday.
    for (const tz of ZONES) {
      const due = ["2026-10-24", "2026-10-25", "2026-10-26"].some(day =>
        cronHours.some(h => [0, 59].every(min => weeklyDue({ timeZone: tz, now: stamp(day, h, min), lastSentDate: null }).send)));
      expect(due, tz).toBe(true);
    }
  });
});

describe("claimPush", () => {
  it("lets one run claim a date and turns the next away", async () => {
    const db = fakeDb();
    expect(await claimPush(db, "u1", "eveningSentDate", "2026-10-21")).toBeNull();
    expect(await claimPush(db, "u1", "eveningSentDate", "2026-10-21")).toBeUndefined();
    expect(await claimPush(db, "u1", "eveningSentDate", "2026-10-22")).toBe("2026-10-21");
  });
  it("keeps each push's claim separate from the others", async () => {
    const db = fakeDb({ "users/u1/data/push_state": { morningSentDate: "2026-10-25" } });
    expect(await claimPush(db, "u1", "weeklySentDate", "2026-10-25")).toBeNull();
    expect(await claimPush(db, "u1", "eveningSentDate", "2026-10-25")).toBeNull();
    expect(db.store.get("users/u1/data/push_state")).toEqual({ morningSentDate: "2026-10-25", weeklySentDate: "2026-10-25", eveningSentDate: "2026-10-25" });
  });
});
