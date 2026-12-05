/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles */
// The whole path with the real Cleo pipeline and tools: a reading becomes
// cards that wait for her, an approval creates the item, and the item and
// the photo end up pointing at each other. Only the network is faked.
import { describe, it, expect, vi, beforeEach } from "vitest";

const store: Record<string, any> = {};
vi.mock("../../core/firebase", () => ({
  auth: { currentUser: { getIdToken: vi.fn(async () => "id-token") } },
  db: {},
  ownerFor: (uid: string) => uid,
  loadData: vi.fn(async (_uid: string, col: string) => store[col] ?? null),
  saveData: vi.fn(async (_uid: string, col: string, data: any) => { store[col] = { ...(store[col] || {}), ...data }; }),
}));
const captureDocs: Record<string, any> = {};
vi.mock("firebase/firestore", () => ({
  doc: vi.fn((_db: unknown, ...path: string[]) => ({ path: path.join("/") })),
  collection: vi.fn(), query: vi.fn(), orderBy: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), getDocs: vi.fn(), deleteDoc: vi.fn(),
  getDoc: vi.fn(async (ref: { path: string }) => ({ id: ref.path.split("/").pop(), exists: () => !!captureDocs[ref.path], data: () => captureDocs[ref.path] })),
  setDoc: vi.fn(async (ref: { path: string }, data: any) => { captureDocs[ref.path] = data; }),
  updateDoc: vi.fn(async (ref: { path: string }, patch: any) => { captureDocs[ref.path] = { ...(captureDocs[ref.path] || {}), ...patch }; }),
}));
const tasks: Record<string, any> = {};
vi.mock("../../core/householdItems", () => ({
  createItem: vi.fn(async (_uid: string, _kind: string, item: any) => { tasks[item.id] = item; }),
  updateItem: vi.fn(async (_uid: string, _kind: string, id: string, patch: any) => { tasks[id] = { ...(tasks[id] || {}), ...patch }; }),
  listItems: vi.fn(async () => Object.values(tasks)),
  removeItem: vi.fn(async (_uid: string, _kind: string, id: string) => { delete tasks[id]; }),
}));
vi.mock("../../core/events", () => ({ bus: { publish: vi.fn(async () => {}) } }));
vi.mock("../../core/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../core/deviceCalendar", () => ({ deviceCalendarSupported: () => false, deviceCalendarConnected: async () => false }));
vi.mock("../../core/connectorSync", () => ({ syncAllConnectors: vi.fn(async () => {}) }));

import { fileReading, syncResults, cardsFor } from "./captureFlow";
import { linkBill } from "./captureStore";
import { approveProposal, undoAction } from "../../core/cleo/pipeline";
import { _clearRunCache } from "../../core/cleo/runs";
import type { Capture, Reading } from "./captureTypes";

const UID = "u_mum";
const TODAY = "2026-12-05";
const settle = () => new Promise(r => setTimeout(r, 0));

const blank = (id = "cap_1"): Capture => ({
  id, createdAt: 1, createdBy: UID, source: "camera", status: "reading", kind: "other",
  title: "Photo", summary: "", thumb: "data:image/jpeg;base64,xx", offered: 0, results: [],
});
const slip: Reading = {
  kind: "permission_slip", title: "Zoo trip slip", summary: "Maya's class is going to the zoo.",
  events: [{ title: "Class trip to the zoo", date: "2026-12-16", start: "09:00" }],
  tasks: [{ title: "Return the zoo trip permission slip", dueDate: "2026-12-11" }],
};

beforeEach(() => {
  for (const o of [store, captureDocs, tasks]) for (const k of Object.keys(o)) delete o[k];
  _clearRunCache();
});

describe("filing a photo", () => {
  it("offers cards and adds nothing until she taps", async () => {
    const f = await fileReading(UID, blank(), slip, TODAY);
    expect(f.capture).toMatchObject({ status: "ready", kind: "permission_slip", title: "Zoo trip slip", offered: 2 });
    expect(f.extras!.proposals.map(p => [p.tool, p.state])).toEqual([["create_calendar_event", "pending"], ["add_task", "pending"]]);
    // Even the HerNest calendar and her own tasks (normally added at once) wait: it came from a photo.
    expect(f.extras!.proposals.every(p => p.details.some(d => /reading a photo/.test(d)))).toBe(true);
    expect(f.extras!.done).toEqual([]);
    expect(Object.keys(tasks)).toEqual([]);
    expect(store.calendar).toBeUndefined();
    expect(f.capture.results).toEqual([]);
  });

  it("an approved task and event link back to the photo, both ways", async () => {
    const f = await fileReading(UID, blank(), slip, TODAY);
    const runId = f.extras!.runId;
    for (const p of f.extras!.proposals) expect((await approveProposal(UID, runId, p.id)).ok).toBe(true);

    const extras = (await cardsFor(UID, f.capture))!;
    const results = syncResults(UID, f.capture, extras)!;
    await settle(); await settle();

    const taskId = Object.keys(tasks)[0];
    const eventId = store.calendar.events[0].id;
    expect(results).toEqual([
      expect.objectContaining({ kind: "event", id: eventId, title: "Class trip to the zoo", where: "HerNest calendar" }),
      expect.objectContaining({ kind: "task", id: taskId, title: "Return the zoo trip permission slip", where: "Plan" }),
    ]);
    // photo → items
    expect(captureDocs[`users/${UID}/captures/cap_1`].results.map((r: any) => r.id)).toEqual([eventId, taskId]);
    // items → photo; and the task she approved here isn't asked about again in Plan
    expect(tasks[taskId]).toMatchObject({ captureId: "cap_1", userConfirmed: true, dueDate: "2026-12-11", category: "School" });
    expect(store.calendar.events[0]).toMatchObject({ captureId: "cap_1", date: "2026-12-16", time: "09:00" });
    // nothing new to save the second time round
    expect(syncResults(UID, { ...f.capture, results }, extras)).toBeNull();
  });

  it("Undo removes the item and its link", async () => {
    const f = await fileReading(UID, blank(), slip, TODAY);
    const runId = f.extras!.runId;
    const task = f.extras!.proposals[1];
    const approved = await approveProposal(UID, runId, task.id);
    const withTask = syncResults(UID, f.capture, (await cardsFor(UID, f.capture))!)!;
    expect(withTask.map(r => r.kind)).toEqual(["task"]);

    await undoAction(UID, runId, approved.done!.id);
    const after = syncResults(UID, { ...f.capture, results: withTask }, (await cardsFor(UID, f.capture))!);
    expect(after).toEqual([]);
    expect(Object.keys(tasks)).toEqual([]);
  });

  it("a bill is held for the Bills form, never added by the flow", async () => {
    const f = await fileReading(UID, blank("cap_2"), {
      kind: "bill", title: "Water bill", summary: "", events: [], tasks: [],
      bill: { name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" },
    }, TODAY);
    expect(f.extras).toBeNull();
    expect(f.capture).toMatchObject({ offered: 1, bill: { name: "City Water", amount: 84.2 } });
    expect(f.capture.runId).toBeUndefined();

    // She checks it in Bills and saves: the capture records the bill.
    captureDocs[`users/${UID}/captures/cap_2`] = { ...f.capture };
    await linkBill(UID, "cap_2", { id: "bill_7", name: "City Water" });
    const saved = captureDocs[`users/${UID}/captures/cap_2`];
    expect(saved.results).toEqual([expect.objectContaining({ kind: "bill", id: "bill_7", title: "City Water", where: "Bills" })]);
    expect(saved.bill).toBeNull();
  });

  it("the gift task on an invite is marked optional", async () => {
    const f = await fileReading(UID, blank("cap_3"), {
      kind: "invite", title: "Leo's party", summary: "", giftFor: "Leo", tasks: [],
      events: [{ title: "Leo's birthday party", date: "2026-12-20", start: "14:00" }],
    }, TODAY);
    const gift = f.extras!.proposals.find(p => p.tool === "add_task")!;
    expect(gift.title).toBe("Task: Get a gift for Leo");
    expect(gift.details[0]).toMatch(/^Optional/);
  });

  it("a photo with nothing to file is still kept", async () => {
    const f = await fileReading(UID, blank("cap_4"), { kind: "other", title: "Photo", summary: "", events: [], tasks: [] }, TODAY);
    expect(f).toMatchObject({ extras: null, destinations: [], capture: { status: "ready", offered: 0 } });
  });

  it("someone else's capture doesn't hand over its cards", async () => {
    const f = await fileReading(UID, blank(), slip, TODAY);
    expect(await cardsFor("u_partner", f.capture)).toBeNull();
  });
});
