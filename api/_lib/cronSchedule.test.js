import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MORNING_HOUR, MORNING_WINDOW_END, morningDue } from "./localTime.js";

// vercel.json must stay valid on the Hobby plan (daily crons only, at most
// 100) and must give every time zone a run inside its 7-10am window, since
// GitHub's "hourly" schedule is unreliable. The full run (calendar refresh,
// Gmail scan) is 06:00 UTC; api/cron.js FULL_RUN_SCHEDULE must match it.
const FULL_RUN_SCHEDULE = "0 6 * * *";
const crons = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")).crons;

describe("vercel.json crons", () => {
  it("are all daily runs of /api/cron, within the Hobby limit", () => {
    expect(crons.length).toBeLessThanOrEqual(100);
    for (const c of crons) {
      expect(c.path).toBe("/api/cron");
      expect(c.schedule).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    }
  });

  it("run once in every UTC hour, with exactly one full run", () => {
    const hours = crons.map(c => Number(c.schedule.split(" ")[1])).sort((a, b) => a - b);
    expect(hours).toEqual([...Array(24).keys()]);
    expect(crons.filter(c => c.schedule === FULL_RUN_SCHEDULE)).toHaveLength(1);
    expect(readFileSync(resolve(process.cwd(), "api/cron.js"), "utf8")).toContain(`FULL_RUN_SCHEDULE = "${FULL_RUN_SCHEDULE}"`);
  });

  it("give zones across the world a run in their morning window, even firing late in the hour", () => {
    expect(MORNING_WINDOW_END - MORNING_HOUR).toBeGreaterThanOrEqual(2);
    const zones = ["America/Los_Angeles", "America/Chicago", "America/New_York", "Europe/London", "Africa/Lagos", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"];
    for (const day of ["2026-01-15", "2026-07-15"]) {
      for (const tz of zones) {
        const due = crons.some(c => {
          const h = Number(c.schedule.split(" ")[1]);
          // Hobby fires anywhere in the hour: check the start and the end of it.
          return [0, 59].every(min => morningDue({ timeZone: tz, now: new Date(`${day}T${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00Z`), lastSentDate: null }).send);
        });
        expect(due, `${tz} on ${day}`).toBe(true);
      }
    }
  });
});
