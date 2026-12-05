// Sunday sends one push at most: the weekly recap carries tomorrow when the
// evening push is on, and the evening push skips Sundays in that case.
import { describe, it, expect, vi } from "vitest";
vi.mock("./secure.js", () => ({ adminDb: {} }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({}) }));
const { combineSundayPush } = await import("./push.js");
const { isSundayISO, eveningWanted } = await import("./localTime.js");

describe("isSundayISO", () => {
  it("knows Sundays", () => {
    expect(isSundayISO("2026-12-06")).toBe(true);
    expect(isSundayISO("2026-12-05")).toBe(false);
    expect(isSundayISO("2026-12-07")).toBe(false);
  });
});

describe("eveningWanted", () => {
  const SUN = "2026-12-06", MON = "2026-12-07";
  it("stays quiet on Sunday when the recap is on", () => {
    expect(eveningWanted({ evening: true, weekly: true }, SUN)).toBe(false);
  });
  it("sends on Sunday when the recap is off", () => {
    expect(eveningWanted({ evening: true, weekly: false }, SUN)).toBe(true);
  });
  it("sends on other days", () => {
    expect(eveningWanted({ evening: true, weekly: true }, MON)).toBe(true);
  });
  it("never sends when turned off", () => {
    expect(eveningWanted({ evening: false, weekly: false }, MON)).toBe(false);
  });
});

describe("combineSundayPush", () => {
  it("puts tomorrow after the recap in one push", () => {
    expect(combineSundayPush("This week: 2 tasks done. Nicely handled.", "Tomorrow starts with School run at 8:15am."))
      .toEqual({ title: "Handled", body: "This week: 2 tasks done. Nicely handled. Tomorrow starts with School run at 8:15am." });
  });
  it("sends the recap alone", () => {
    expect(combineSundayPush("This week: 1 bill paid.", null)).toEqual({ title: "Handled", body: "This week: 1 bill paid." });
  });
  it("still sends tomorrow on a quiet week", () => {
    expect(combineSundayPush(null, "Tomorrow starts with Dentist at 9am.")).toEqual({ title: "Tomorrow, sorted", body: "Tomorrow starts with Dentist at 9am." });
  });
  it("sends nothing when there's nothing to say", () => {
    expect(combineSundayPush(null, null)).toBeNull();
  });
});
