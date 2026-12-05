// The push builders against saved data: the right currency, the right day,
// and the right link when a notification is tapped.
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = {};
const sent = [];
vi.mock("./secure.js", () => ({
  adminDb: {
    doc: (path) => ({
      path,
      async get() { const d = store[path]; return { exists: !!d, data: () => d }; },
      async set(data) { store[path] = { ...(store[path] || {}), ...data }; },
      async delete() { delete store[path]; },
    }),
    collection: (path) => ({
      async get() {
        const docs = Object.keys(store).filter(k => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes("/"))
          .map(k => ({ id: k.slice(path.length + 1), data: () => store[k] }));
        return { docs, empty: !docs.length };
      },
    }),
  },
}));
vi.mock("firebase-admin/messaging", () => ({
  getMessaging: () => ({
    async sendEachForMulticast(msg) { sent.push(msg); return { successCount: msg.tokens.length, responses: msg.tokens.map(() => ({ success: true })) }; },
  }),
}));

const { buildBriefingLine, buildEveningLine, buildWeeklyLine, sendBirthdayPushes, sendEveningRecapTo, sendWeeklyRecapTo, pushPrefs } = await import("./push.js");

// Wednesday 21 Oct 2026, midday (so the date is the same in UTC wherever the tests run).
const NOW = new Date(2026, 9, 21, 12, 0, 0);
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const TODAY = NOW.toISOString().split("T")[0];
const plus = n => { const [y, m, d] = TODAY.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
// Bills are due on the local calendar (bills.js), so build them from local dates.
const billDue = n => iso(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + n));

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  sent.length = 0;
  store["users/amy/devices/tok1"] = { timeZone: "Africa/Lagos" };
});

describe("pushPrefs", () => {
  it("defaults: dollars, evening off, weekly on", async () => {
    expect(await pushPrefs("amy")).toEqual({ currency: "USD", evening: false, weekly: true });
  });
  it("reads the user's own choices", async () => {
    store["users/amy/data/profile"] = { currency: "NGN", eveningPush: true, weeklyRecapPush: false };
    expect(await pushPrefs("amy")).toEqual({ currency: "NGN", evening: true, weekly: false });
  });
});

describe("morning line from saved data", () => {
  it("shows a bill in the user's currency", async () => {
    store["users/amy/data/profile"] = { currency: "NGN" };
    store["users/amy/data/bills"] = { bills: [{ name: "Rent", amount: 120000, cadence: "once", dueDate: billDue(0) }] };
    const line = await buildBriefingLine("amy", NOW);
    expect(line).toBe("Rent (₦120,000) is due today.");
  });
  it("still says dollars when no currency was chosen", async () => {
    store["users/amy/data/bills"] = { bills: [{ name: "Rent", amount: 1200, cadence: "once", dueDate: billDue(0) }] };
    expect(await buildBriefingLine("amy", NOW)).toBe("Rent ($1,200) is due today.");
  });
  it("leads with the first timed event from either calendar, counted once", async () => {
    store["users/amy/data/calendar"] = { events: [{ id: "a", title: "Sam's dentist", date: TODAY, time: "15:00" }, { id: "b", title: "Old", date: plus(-1), time: "09:00" }] };
    store["users/amy/data/calendar_synced"] = { events: [{ id: "g1", title: "Sam's dentist", date: TODAY, time: "15:00" }, { id: "g2", title: "Swim class", date: TODAY, time: "17:30" }] };
    store["users/amy/data/tasks"] = { tasks: [{ title: "Sign the form", dueDate: TODAY, status: "pending" }, { title: "Done one", dueDate: TODAY, status: "completed" }] };
    expect(await buildBriefingLine("amy", NOW)).toBe("Sam's dentist at 3pm. Plus 2 more things today.");
  });
});

describe("evening line from saved data", () => {
  it("covers tomorrow and what's still open today", async () => {
    store["users/amy/data/profile"] = { currency: "GBP" };
    store["users/amy/data/calendar"] = { events: [{ title: "School run", date: plus(1), time: "08:15" }, { title: "Today only", date: TODAY, time: "10:00" }] };
    store["users/amy/data/tasks"] = { tasks: [
      { title: "Pack swim bag", dueDate: plus(1), status: "pending" },
      { title: "Call the plumber", dueDate: TODAY, status: "pending" },
      { title: "Already done", dueDate: TODAY, status: "completed" },
    ] };
    store["users/amy/data/bills"] = { bills: [
      { name: "Water", amount: 40, cadence: "once", dueDate: billDue(1) },
      { name: "Netflix", amount: 15, cadence: "once", dueDate: billDue(1), autopay: true },
    ] };
    expect(await buildEveningLine("amy", NOW)).toBe("Tomorrow starts with School run at 8:15am. Plus 2 more things. Still open today: Call the plumber.");
  });
  it("sends nothing on an empty evening", async () => {
    expect(await buildEveningLine("amy", NOW)).toBeNull();
    expect(await sendEveningRecapTo("amy", NOW)).toMatchObject({ sent: 0, skipped: "nothing_to_say" });
    expect(sent).toHaveLength(0);
  });
  it("opens Today when tapped", async () => {
    store["users/amy/data/tasks"] = { tasks: [{ title: "Pack swim bag", dueDate: plus(1), status: "pending" }] };
    expect((await sendEveningRecapTo("amy", NOW)).sent).toBe(1);
    expect(sent[0].notification).toEqual({ title: "Tomorrow, sorted", body: "Tomorrow: Pack swim bag." });
    expect(sent[0].data).toEqual({ screen: "home" });
  });
});

describe("weekly recap from saved data", () => {
  const REAL = new Date("2026-10-21T18:00:00Z");
  it("counts the last seven days only", async () => {
    store["users/amy/data/profile"] = { currency: "NGN" };
    store["users/amy/data/tasks"] = { tasks: [
      { title: "A", status: "completed", completedAt: REAL.getTime() - 2 * 86400000 },
      { title: "B", status: "completed", completedAt: REAL.getTime() - 6 * 86400000 },
      { title: "Old", status: "completed", completedAt: REAL.getTime() - 9 * 86400000 },
      { title: "No stamp", status: "completed" },
      { title: "Open", status: "pending" },
    ] };
    store["users/amy/data/bills"] = { bills: [
      { name: "Rent", amount: 120000, payments: [{ due: plus(-1), paidOn: plus(-1), amount: 120000 }, { due: plus(-31), paidOn: plus(-31), amount: 120000 }] },
      { name: "Water", amount: 5000, payments: [{ due: plus(-6), paidOn: plus(-6) }] },
    ] };
    // Events ADDED this week count, whenever they happen; ones that only
    // took place this week, or have no createdAt, don't.
    store["users/amy/data/calendar"] = { events: [
      { title: "Added by hand, next month", date: plus(30), createdAt: REAL.getTime() - 86400000, createdBy: "amy" },
      { title: "Added by Cleo", date: plus(2), createdAt: REAL.getTime() - 5 * 86400000, createdBy: "cleo" },
      { title: "Added long ago, happened this week", date: plus(-3), createdAt: REAL.getTime() - 20 * 86400000 },
      { title: "No stamp", date: TODAY, time: "09:00" },
    ] };
    store["users/amy/data/calendar_synced"] = { events: [{ title: "From Google", date: plus(-1), time: "10:00" }] };
    expect(await buildWeeklyLine("amy", NOW, REAL)).toBe("This week: 2 bills paid (₦125,000), 2 tasks done and 2 events added. Nicely handled.");
  });
  it("doesn't mention events when none carry createdAt", async () => {
    store["users/amy/data/tasks"] = { tasks: [{ title: "A", status: "completed", completedAt: REAL.getTime() - 86400000 }] };
    store["users/amy/data/calendar"] = { events: [{ title: "E1", date: plus(-3) }, { title: "E3", date: TODAY, time: "09:00" }] };
    expect(await buildWeeklyLine("amy", NOW, REAL)).toBe("This week: 1 task done. Nicely handled.");
  });
  it("a tap on the recap opens the Handled screen; tomorrow on its own opens Today", async () => {
    store["users/amy/data/tasks"] = { tasks: [
      { title: "A", status: "completed", completedAt: REAL.getTime() - 86400000 },
      { title: "Pack swim bag", dueDate: plus(1), status: "pending" },
    ] };
    expect((await sendWeeklyRecapTo("amy", NOW, REAL, { withTomorrow: true })).sent).toBe(1);
    expect(sent[0].notification.title).toBe("Handled");
    expect(sent[0].data).toEqual({ screen: "handled" });
    store["users/amy/data/tasks"] = { tasks: [{ title: "Pack swim bag", dueDate: plus(1), status: "pending" }] };
    expect((await sendWeeklyRecapTo("amy", NOW, REAL, { withTomorrow: true })).sent).toBe(1);
    expect(sent[1].notification.title).toBe("Tomorrow, sorted");
    expect(sent[1].data).toEqual({ screen: "home" });
  });
  it("skips silently when nothing got done", async () => {
    store["users/amy/data/calendar"] = { events: [{ title: "E1", date: plus(-3) }] };
    expect(await buildWeeklyLine("amy", NOW, REAL)).toBeNull();
    expect(await sendWeeklyRecapTo("amy", NOW, REAL)).toMatchObject({ sent: 0, skipped: "nothing_to_say" });
    expect(sent).toHaveLength(0);
  });
});

describe("birthday push", () => {
  it("opens Your family, not the retired circle screen", async () => {
    store["users/amy/data/family"] = { members: [{ name: "June", birthDate: `2019-${String(NOW.getMonth() + 1).padStart(2, "0")}-${String(NOW.getDate()).padStart(2, "0")}` }] };
    expect((await sendBirthdayPushes("amy", NOW)).sent).toBe(1);
    expect(sent[0].data).toEqual({ screen: "family" });
    expect(sent[0].notification.body).toContain("June turns 7 today");
  });
});

// A repeating HerNest event is one saved record; each push counts it on the
// days it falls on (the same code as the app: _lib/repeat.js).
describe("repeating HerNest events in the pushes", () => {
  const REAL = new Date("2026-10-21T18:00:00Z");
  // NOW is Wednesday 21 Oct 2026.
  const run = { id: "run", title: "School run", date: plus(-30), time: "08:15", source: "manual", repeat: { days: [1, 2, 3, 4, 5] } };
  const swim = { id: "swim", title: "Swimming", date: plus(-30), time: "16:00", source: "manual", repeat: { days: [4] } };   // Thursdays

  it("morning: today's school run leads, Thursday's swimming is not today", async () => {
    store["users/amy/data/calendar"] = { events: [run, swim] };
    expect(await buildBriefingLine("amy", NOW)).toBe("School run at 8:15am.");
  });

  it("morning: a day she skipped, a moved day and a run that has ended are all respected", async () => {
    store["users/amy/data/calendar"] = { events: [{ ...run, repeat: { days: [1, 2, 3, 4, 5], exceptions: [TODAY] } }] };
    expect(await buildBriefingLine("amy", NOW)).not.toMatch(/School run/);
    store["users/amy/data/calendar"] = { events: [{ ...run, repeat: { days: [1, 2, 3, 4, 5], overrides: { [TODAY]: { time: "09:30" } } } }] };
    expect(await buildBriefingLine("amy", NOW)).toBe("School run at 9:30am.");
    store["users/amy/data/calendar"] = { events: [{ ...swim, repeat: { days: [4], overrides: { [plus(1)]: { date: TODAY } } } }] };
    expect(await buildBriefingLine("amy", NOW)).toBe("Swimming at 4pm.");
    store["users/amy/data/calendar"] = { events: [{ ...run, repeat: { days: [1, 2, 3, 4, 5], until: plus(-1) } }] };
    expect(await buildBriefingLine("amy", NOW)).not.toMatch(/School run/);
  });

  it("morning: the school run is skipped on a day the school calendar says there is no school", async () => {
    const holidayRun = { ...run, repeat: { days: [1, 2, 3, 4, 5], skipSchoolHolidays: true } };
    store["users/amy/data/calendar"] = { events: [holidayRun, { id: "s1", title: "No school, teacher workday", date: TODAY, source: "school", allDay: true }] };
    expect(await buildBriefingLine("amy", NOW)).not.toMatch(/School run/);
    store["users/amy/data/calendar"] = { events: [holidayRun, { id: "s1", title: "Picture day", date: TODAY, source: "school", allDay: true }] };
    expect(await buildBriefingLine("amy", NOW)).toMatch(/^School run at 8:15am\./);
  });

  it("evening: tomorrow's days of both events", async () => {
    store["users/amy/data/calendar"] = { events: [run, swim] };
    expect(await buildEveningLine("amy", NOW)).toBe("Tomorrow starts with School run at 8:15am. Plus 1 more thing.");
  });

  it("evening on a Friday: no school run on Saturday, so nothing to say", async () => {
    store["users/amy/data/calendar"] = { events: [run] };
    expect(await buildEveningLine("amy", new Date(2026, 9, 23, 12, 0, 0))).toBeNull();
  });

  it("weekly recap: a repeating event added this week counts once, not once per day", async () => {
    store["users/amy/data/calendar"] = { events: [{ ...run, createdAt: REAL.getTime() - 2 * 86400000 }, swim] };
    store["users/amy/data/tasks"] = { tasks: [{ title: "A", status: "completed", completedAt: REAL.getTime() - 86400000 }] };
    const line = await buildWeeklyLine("amy", NOW, REAL);
    expect(line).toMatch(/1 event added/);
    expect(line).not.toMatch(/events added/);
  });

  it("an old school run saved as separate events still counts the same", async () => {
    store["users/amy/data/calendar"] = { events: [{ id: "o1", title: "School run", date: TODAY, time: "08:15", seriesId: "s" }, { id: "o2", title: "School run", date: plus(1), time: "08:15", seriesId: "s" }] };
    expect(await buildBriefingLine("amy", NOW)).toBe("School run at 8:15am.");
  });
});
