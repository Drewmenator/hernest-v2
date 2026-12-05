import { describe, it, expect, vi } from "vitest";

// contextBuilder pulls in Firebase at module level — stub the data layer
vi.mock("./firebase", () => ({ loadData: vi.fn(), db: {}, auth: {} }));
vi.mock("./memoryServiceV2", () => ({ buildMemoryContextV2: vi.fn() }));
vi.mock("./household/householdSnapshot", () => ({ buildHouseholdSnapshot: vi.fn() }));

import { TONE_PROFILES, FOCUS_WORD_POOL, selectFocusWord, selectToneProfile, type ToneProfile } from "./contextBuilder";

describe("TONE_PROFILES", () => {
  it("defines all four tones with complete config", () => {
    for (const tone of ["thriving", "steady", "tired", "struggling"] as const) {
      expect(TONE_PROFILES[tone].color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(TONE_PROFILES[tone].affirmationTheme).toBeTruthy();
      expect(TONE_PROFILES[tone].label).toBeTruthy();
    }
  });
});

describe("selectFocusWord", () => {
  const expectedPool: Record<ToneProfile, string[]> = {
    thriving:   FOCUS_WORD_POOL.growth,
    steady:     FOCUS_WORD_POOL.balance,
    tired:      FOCUS_WORD_POOL.calm,
    struggling: FOCUS_WORD_POOL.strength,
  };

  it.each(Object.keys(expectedPool) as ToneProfile[])("picks from the right pool for %s", (tone) => {
    for (let i = 0; i < 20; i++) {
      const { word, emoji } = selectFocusWord(tone);
      expect(expectedPool[tone]).toContain(word);
      expect(emoji).toBeTruthy();
    }
  });
});

describe("selectToneProfile", () => {
  it("no sleep or mood data reads as steady, not struggling", () => {
    expect(selectToneProfile([], [])).toBe("steady");
  });
  it("still reads real short sleep", () => {
    expect(selectToneProfile([4.5], [])).toBe("struggling");
    expect(selectToneProfile([6], [])).toBe("tired");
    expect(selectToneProfile([7.5, 8], [4])).toBe("thriving");
  });
});

// The briefing and the older context read today's events from here.
describe("buildAppContext: repeating HerNest events", () => {
  it("counts a repeating event on the days it falls on, today included", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0));                 // Tue 8 Dec 2026
    try {
      const { loadData } = await import("./firebase");
      const docs: Record<string, unknown> = {
        calendar: { events: [
          { id: "run", title: "School run", date: "2026-11-02", time: "08:15", source: "manual", repeat: { days: [1, 2, 3, 4, 5] } },
          { id: "swim", title: "Swimming", date: "2026-11-05", time: "16:00", source: "manual", repeat: { days: [4] } },     // Thursdays
          { id: "skip", title: "Choir", date: "2026-11-03", time: "18:00", source: "manual", repeat: { days: [2], exceptions: ["2026-12-08"] } },
          { id: "one", title: "Dentist", date: "2026-12-08", time: "15:00", source: "manual" },
        ] },
        calendar_synced: { events: [{ id: "google_1", title: "Gym", date: "2026-12-08", time: "18:30", source: "google" }] },
      };
      vi.mocked(loadData).mockImplementation(async (_uid: string, col: string) => (docs[col] ?? null) as never);
      const { buildAppContext } = await import("./contextBuilder");
      const ctx = await buildAppContext("u1", { name: "Jess" });
      expect(ctx.calendar.todayEvents.map(e => e.title).sort()).toEqual(["Dentist", "Gym", "School run"]);
      expect(ctx.calendar.density).toBe("moderate");
      // The two weeks ahead hold one entry per day, not the saved series.
      const runs = ctx.calendar.events.filter(e => e.title === "School run");
      expect(runs).toHaveLength(11);                                // weekdays 8 Dec to 22 Dec
      expect(ctx.calendar.events.filter(e => e.title === "Swimming")).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
});
