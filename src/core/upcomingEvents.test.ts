// The flat "next few days" list used by Thrive, Style, Cleo's opening line
// and setup: repeating HerNest events count on each day they fall on.
import { describe, it, expect, vi } from "vitest";
vi.mock("./firebase", () => ({ loadData: vi.fn() }));
import { eventsInWindow } from "./upcomingEvents";

const run = { id: "run", title: "School run", date: "2026-11-02", time: "08:15", source: "manual", repeat: { days: [1, 2, 3, 4, 5] } };

describe("eventsInWindow", () => {
  it("single events: only those in the window, deduped, sorted (unchanged)", () => {
    const out = eventsInWindow([
      { id: "a", title: "Dentist", date: "2026-12-08", time: "15:00" },
      { id: "b", title: "dentist ", date: "2026-12-08", time: "15:00" },
      { id: "c", title: "Later", date: "2026-12-09" },
      { id: "d", title: "Early", date: "2026-12-08", time: "9:00" },
    ], "2026-12-08", 1);
    expect(out).toEqual([{ id: "d", title: "Early", date: "2026-12-08", time: "09:00" }, { id: "a", title: "Dentist", date: "2026-12-08", time: "15:00" }]);
  });

  it("a repeating event appears on each of its days in the window, none outside it", () => {
    const out = eventsInWindow([run], "2026-12-04", 5);           // Fri 4 to Tue 8 Dec
    expect(out.map(e => e.date)).toEqual(["2026-12-04", "2026-12-07", "2026-12-08"]);
    expect(out[0]).toEqual({ id: "run@2026-12-04", title: "School run", date: "2026-12-04", time: "08:15" });
    expect(eventsInWindow([run], "2026-12-05", 2)).toEqual([]);   // a weekend
    expect(eventsInWindow([run], "2026-12-07", 1)).toHaveLength(1);
  });

  it("skipped and moved days are respected, and a list that is already expanded stays as it is", () => {
    const e = { ...run, repeat: { days: [1, 2, 3, 4, 5], exceptions: ["2026-12-07"], overrides: { "2026-12-08": { time: "10:00" } } } };
    const out = eventsInWindow([e], "2026-12-07", 2);
    expect(out).toEqual([{ id: "run@2026-12-08", title: "School run", date: "2026-12-08", time: "10:00" }]);
    expect(eventsInWindow(out, "2026-12-08", 1)).toEqual(out);
  });
});
