// Preview stand-in for live household items, backed by the fake store.
import { loadData, saveData } from "./fakeFirebase";
type Item = { id: string } & Record<string, unknown>;
const subs = new Map<string, Set<(items: Item[]) => void>>();
async function list(kind: string): Promise<Item[]> {
  const d = await loadData("preview", kind) as Record<string, unknown> | null;
  return ((d?.[kind] as Item[]) || []);
}
async function write(kind: string, items: Item[]) {
  await saveData("preview", kind, { [kind]: items });
  subs.get(kind)?.forEach(cb => cb(items));
}
export function subscribeItems(_uid: string, kind: string, cb: (items: Item[]) => void) {
  if (!subs.has(kind)) subs.set(kind, new Set());
  subs.get(kind)!.add(cb);
  list(kind).then(cb);
  return () => { subs.get(kind)?.delete(cb); };
}
export async function readItemsOnce(_uid: string, kind: string) { return list(kind); }
export async function createItem(_uid: string, kind: string, item: Item) { await write(kind, [...await list(kind), item]); }
export async function updateItem(_uid: string, kind: string, id: string, patch: Record<string, unknown>) {
  await write(kind, (await list(kind)).map(i => i.id === id ? { ...i, ...patch } : i));
}
export async function removeItem(_uid: string, kind: string, id: string) { await write(kind, (await list(kind)).filter(i => i.id !== id)); }
export async function mutateItem(_uid: string, kind: string, id: string, fn: (cur: Item) => Item | null) {
  const items = await list(kind); const cur = items.find(i => i.id === id); if (!cur) return null;
  const next = fn(cur); if (next) await write(kind, items.map(i => i.id === id ? next : i)); return next;
}
export function changedFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  const out: Record<string, unknown> = {}; for (const k of Object.keys(b)) if (a[k] !== b[k]) out[k] = b[k]; return out;
}
export async function ensureMigrated() { return true; }
export async function migrateAllItems() {}
export async function listItems(_uid: string, kind: string) { return list(kind); }
export async function loadItemsAsDoc(_uid: string, kind: string) { return { [kind]: await list(kind) }; }
