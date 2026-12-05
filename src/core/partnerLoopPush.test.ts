// Who hears about what in the partner loop: the asker gets one quiet push
// when their ask is finished, sent to them only. Nobody is pushed about
// someone's own tasks, or about each part of a hand-off.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), doc: vi.fn((...a: unknown[]) => a.join("/")), setDoc: vi.fn(() => Promise.resolve()),
  getDocs: vi.fn(), query: vi.fn(), where: vi.fn(), orderBy: vi.fn(), limit: vi.fn(),
}));
vi.mock("./firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("./db", () => ({ db: { events: { put: vi.fn(() => Promise.resolve()) } } }));
const notifyHousehold = vi.fn<(...a: unknown[]) => Promise<void>>(() => Promise.resolve());
vi.mock("./pushNotifications", () => ({ notifyHousehold: (...a: unknown[]) => notifyHousehold(...a) }));
vi.mock("./identity", () => ({ getHouseholdId: () => "alex" }));

import { bus } from "./events";
import { proposeTask, completeTask } from "./taskOwnership";

const flush = () => new Promise(r => setTimeout(r, 0));
const ALEX = { uid: "alex", name: "Alex" }, SAM = { uid: "sam", name: "Sam" };
const meta = { userId: "sam", source: "plan" };
const asked = proposeTask({ id: "t1", title: "Pick up the kids", status: "pending" }, ALEX, SAM, 1);

beforeEach(() => { notifyHousehold.mockClear(); });

describe("partner loop pushes", () => {
  it("Sam finishing what Alex asked tells Alex, and only Alex", async () => {
    await bus.publish("plan.task.completed", completeTask(asked, SAM, 2), meta);
    await flush();
    expect(notifyHousehold).toHaveBeenCalledTimes(1);
    expect(notifyHousehold).toHaveBeenCalledWith("finished: Pick up the kids", "plan", "alex");
  });

  it("finishing your own task, or a plain household task, pushes nobody", async () => {
    await bus.publish("plan.task.completed", completeTask({ id: "t2", title: "Mine", createdBy: "sam" }, SAM, 2), meta);
    await bus.publish("plan.task.completed", completeTask({ id: "t3", title: "Plain" }, SAM, 2), meta);
    // Alex ticking off the thing she asked Sam for doesn't push her about herself.
    await bus.publish("plan.task.completed", completeTask(asked, ALEX, 2), { userId: "alex", source: "plan" });
    await flush();
    expect(notifyHousehold).not.toHaveBeenCalled();
  });

  it("parts of a hand-off stay quiet; the whole thing finishing is one push to the asker", async () => {
    const part = { ...asked, handoffId: "h1", handoffTitle: "Leo's dentist" };
    await bus.publish("plan.task.completed", completeTask(part, SAM, 2), meta);
    await flush();
    expect(notifyHousehold).not.toHaveBeenCalled();
    await bus.publish("plan.handoff.completed", { handoffId: "h1", title: "Leo's dentist", toUid: "alex" }, meta);
    await flush();
    expect(notifyHousehold).toHaveBeenCalledWith("finished all of: Leo's dentist", "plan", "alex");
  });

  // (One push per test: the mocked module is imported lazily by the bus.)
  it("a hand-off goes to the person it is for", async () => {
    await bus.publish("plan.handoff.sent", { handoffId: "h1", title: "Leo's dentist", count: 3, assigneeName: "Sam", toUid: "sam" }, { userId: "alex", source: "plan" });
    await flush();
    expect(notifyHousehold.mock.calls).toEqual([["handed you: Leo's dentist (3 things). Take it or pass in Plan.", "plan", "sam"]]);
  });

  it("the answer goes back to the asker, with the note", async () => {
    await bus.publish("plan.handoff.declined", { handoffId: "h1", title: "Leo's dentist", toUid: "alex", note: "Away Thursday" }, meta);
    await flush();
    expect(notifyHousehold.mock.calls).toEqual([[`can't take: Leo's dentist ("Away Thursday"). It's back with you.`, "plan", "alex"]]);
  });

  it("a new ask goes to the person asked, and only to them", async () => {
    await bus.publish("plan.task.proposed", { id: "t1", title: "Pick up the kids", assigneeName: "Sam", toUid: "sam" }, { userId: "alex", source: "plan" });
    await flush();
    expect(notifyHousehold.mock.calls).toEqual([["asked you to: Pick up the kids. Accept or decline in Plan.", "plan", "sam"]]);
  });

  it("a yes goes back to the asker, and only to them", async () => {
    await bus.publish("plan.task.accepted", { id: "t1", title: "Pick up the kids", toUid: "alex" }, meta);
    await flush();
    expect(notifyHousehold.mock.calls).toEqual([["said yes to: Pick up the kids", "plan", "alex"]]);
  });

  it("a can't-do goes back to the asker with the note, and only to them", async () => {
    await bus.publish("plan.task.declined", { id: "t1", title: "Pick up the kids", toUid: "alex", note: "Working late" }, meta);
    await flush();
    expect(notifyHousehold.mock.calls).toEqual([[`can't do: Pick up the kids ("Working late"). It's back on your list.`, "plan", "alex"]]);
  });

  it("works from the task itself too (assignee for an ask, asker for an answer)", async () => {
    const { HOUSEHOLD_PUSH } = await import("./events");
    expect(HOUSEHOLD_PUSH["plan.task.proposed"]!.to!(asked)).toBe("sam");
    expect(HOUSEHOLD_PUSH["plan.task.accepted"]!.to!(asked)).toBe("alex");
    expect(HOUSEHOLD_PUSH["plan.task.declined"]!.to!(asked)).toBe("alex");
  });

  it("an ask or answer with nobody to send it to tells no one (never the whole household)", async () => {
    await bus.publish("plan.task.proposed", { id: "t1", title: "Pick up the kids" }, { userId: "alex", source: "plan" });
    await bus.publish("plan.task.accepted", { id: "t1", title: "Pick up the kids" }, meta);
    await bus.publish("plan.task.declined", { id: "t1", title: "Pick up the kids" }, meta);
    await bus.publish("plan.handoff.sent", { handoffId: "h1", title: "Leo's dentist" }, { userId: "alex", source: "plan" });
    await flush();
    expect(notifyHousehold).not.toHaveBeenCalled();
  });

  it("every push between two adults names its one recipient", async () => {
    const { HOUSEHOLD_PUSH } = await import("./events");
    for (const type of ["plan.task.proposed", "plan.task.accepted", "plan.task.declined", "plan.task.completed",
      "plan.handoff.sent", "plan.handoff.accepted", "plan.handoff.declined", "plan.handoff.completed"] as const) {
      expect(typeof HOUSEHOLD_PUSH[type]!.to, type).toBe("function");
    }
  });

  it("no long dashes in anything a person reads", async () => {
    const { HOUSEHOLD_PUSH } = await import("./events");
    for (const hp of Object.values(HOUSEHOLD_PUSH)) {
      const s = hp!.summary({ title: "x", note: "y", count: 2, assigneeUid: "a", state: "done", createdBy: "a", completedBy: "b" });
      expect(s || "").not.toMatch(/[—–]/);
    }
  });
});
