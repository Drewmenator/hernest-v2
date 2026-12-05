// Live lists are shared: Today, Plan, Bills and the reminder sync watching
// the same household list use ONE Firestore listener between them.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type Snap = { docs: { id: string; data: () => Record<string, unknown> }[] };
const listeners: { path: string; next: (s: Snap) => void; error: (e: unknown) => void; off: ReturnType<typeof vi.fn> }[] = [];
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, ...parts: string[]) => parts.join("/"),
  doc: vi.fn(), setDoc: vi.fn(() => Promise.resolve()),
  onSnapshot: (path: string, next: (s: Snap) => void, error: (e: unknown) => void) => {
    const l = { path, next, error, off: vi.fn() };
    listeners.push(l);
    return l.off;
  },
}));
vi.mock("./firebase", () => ({ db: {}, ownerFor: () => "house" }));
const readItems = vi.fn(async () => [{ id: "fromServer" }]);
vi.mock("./householdItemsCore", () => ({
  LEGACY: { tasks: { field: "tasks" }, bills: { field: "bills" }, chores: { field: "chores" } },
  migrateKind: vi.fn(async () => ({ migrated: false, count: 0 })),
  readItems: (...a: unknown[]) => readItems(...(a as [])),
  readLegacyItems: vi.fn(async () => []),
  createItemDoc: vi.fn(async () => {}), updateItemDoc: vi.fn(async () => {}), deleteItemDoc: vi.fn(async () => {}),
  mutateItemDoc: vi.fn(), mutateItemDocs: vi.fn(), changedFields: vi.fn(), toFirestorePatch: vi.fn(), clean: (x: unknown) => x,
}));

const snap = (...ids: string[]): Snap => ({ docs: ids.map(id => ({ id, data: () => ({ title: id }) })) });
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

let items: typeof import("./householdItems");
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  listeners.length = 0;
  readItems.mockClear();
  items = await import("./householdItems");
});
afterEach(() => { vi.useRealTimers(); });

describe("subscribeItems", () => {
  it("two screens watching the same list share one listener, and both hear every change", async () => {
    const a = vi.fn(), b = vi.fn();
    items.subscribeItems("u1", "tasks", a);
    items.subscribeItems("u1", "tasks", b);
    await settle();
    expect(listeners).toHaveLength(1);
    expect(listeners[0].path).toBe("users/house/tasks");
    listeners[0].next(snap("t1"));
    expect(a).toHaveBeenLastCalledWith([{ title: "t1", id: "t1" }]);
    expect(b).toHaveBeenLastCalledWith([{ title: "t1", id: "t1" }]);
    listeners[0].next(snap("t1", "t2"));
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("tasks and bills are separate lists", async () => {
    items.subscribeItems("u1", "tasks", vi.fn());
    items.subscribeItems("u1", "bills", vi.fn());
    await settle();
    expect(listeners.map(l => l.path).sort()).toEqual(["users/house/bills", "users/house/tasks"]);
  });

  it("a screen that joins later is handed the current list at once, with no new listener", async () => {
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    listeners[0].next(snap("t1"));
    const late = vi.fn();
    items.subscribeItems("u1", "tasks", late);
    await settle();
    expect(late).toHaveBeenCalledWith([{ title: "t1", id: "t1" }]);
    expect(listeners).toHaveLength(1);
  });

  it("stops listening shortly after the last screen leaves, not while one is still watching", async () => {
    const offA = items.subscribeItems("u1", "tasks", vi.fn());
    const b = vi.fn();
    const offB = items.subscribeItems("u1", "tasks", b);
    await settle();
    offA();
    vi.advanceTimersByTime(60_000);
    expect(listeners[0].off).not.toHaveBeenCalled();
    listeners[0].next(snap("t1"));
    expect(b).toHaveBeenCalledTimes(1);
    offB();
    expect(listeners[0].off).not.toHaveBeenCalled();   // lingers a little
    vi.advanceTimersByTime(60_000);
    expect(listeners[0].off).toHaveBeenCalledTimes(1);
  });

  it("moving between tabs (leave, then join again soon) keeps the same listener", async () => {
    const off = items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    listeners[0].next(snap("t1"));
    off();
    vi.advanceTimersByTime(2_000);
    const next = vi.fn();
    items.subscribeItems("u1", "tasks", next);
    await settle();
    vi.advanceTimersByTime(60_000);
    expect(listeners).toHaveLength(1);
    expect(listeners[0].off).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith([{ title: "t1", id: "t1" }]);
  });

  it("someone who left hears nothing more", async () => {
    const a = vi.fn();
    const off = items.subscribeItems("u1", "tasks", a);
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    off();
    listeners[0].next(snap("t1"));
    expect(a).not.toHaveBeenCalled();
  });

  it("starts a new listener if the old one failed", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    listeners[0].error({ code: "permission-denied" });
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    expect(listeners).toHaveLength(2);
    quiet.mockRestore();
  });
});

describe("listItems while a list is live", () => {
  it("uses the live list instead of reading it again", async () => {
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    const pending = items.listItems("u1", "tasks");   // asked before the first snapshot
    listeners[0].next(snap("t1"));
    expect(await pending).toEqual([{ title: "t1", id: "t1" }]);
    vi.advanceTimersByTime(120_000);                   // long past the short cache
    expect(await items.listItems("u1", "tasks")).toEqual([{ title: "t1", id: "t1" }]);
    expect(readItems).not.toHaveBeenCalled();
  });

  it("after a write, reads the server until the live list has caught up", async () => {
    items.subscribeItems("u1", "tasks", vi.fn());
    await settle();
    listeners[0].next(snap("t1"));
    await items.updateItem("u1", "tasks", "t1", { title: "new" });
    expect(await items.listItems("u1", "tasks")).toEqual([{ id: "fromServer" }]);
    expect(readItems).toHaveBeenCalledTimes(1);
    listeners[0].next(snap("t1", "t2"));
    expect(await items.listItems("u1", "tasks")).toEqual([{ title: "t1", id: "t1" }, { title: "t2", id: "t2" }]);
    expect(readItems).toHaveBeenCalledTimes(1);
  });
});
