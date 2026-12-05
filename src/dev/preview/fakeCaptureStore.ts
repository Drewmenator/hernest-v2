// Preview stand-in for the Fridge Door's storage: a few made-up captures
// kept in memory, so /preview.html?tab=fridge renders without Firebase.
import type { Capture, CaptureResult } from "../../modules/capture/captureTypes";

const paper = (bg: string, ink: string) => `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="560"><rect width="440" height="560" fill="${bg}"/><rect x="40" y="48" width="240" height="26" rx="6" fill="${ink}"/>${[110, 150, 190, 230, 300, 340, 380].map((y, i) => `<rect x="40" y="${y}" width="${[340, 300, 320, 220, 340, 280, 180][i]}" height="12" rx="6" fill="${ink}" opacity=".45"/>`).join("")}</svg>`)}`;

const DAY = 86400000;
const now = Date.now();
let list: Capture[] = [
  { id: "cap_demo_1", createdAt: now - 2 * 3600000, createdBy: "preview-user", source: "camera", status: "ready", kind: "permission_slip",
    title: "Zoo trip permission slip", summary: "Maya's class is visiting the City Zoo on December 16. The slip is due back by December 11.",
    thumb: paper("#F4EDE4", "#62417A"), offered: 2,
    results: [
      { kind: "event", id: "ev_demo_1", title: "Class trip to the zoo", where: "HerNest calendar", at: now - 2 * 3600000 },
      { kind: "task", id: "task_demo_1", title: "Return the zoo trip permission slip", where: "Plan", at: now - 2 * 3600000 },
    ] },
  { id: "cap_demo_2", createdAt: now - DAY, createdBy: "preview-user", source: "library", status: "ready", kind: "bill",
    title: "City Water bill", summary: "A water bill for $84.20, due December 15.",
    thumb: paper("#E8F0EA", "#3F6B55"), offered: 1, bill: { name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" }, results: [] },
  { id: "cap_demo_3", createdAt: now - 6 * DAY, createdBy: "preview-user", source: "quick-action", status: "ready", kind: "invite",
    title: "Leo's birthday invite", summary: "Leo is turning 7. The party is on December 20 at 2pm.",
    thumb: paper("#FBE9EC", "#9B4A62"), offered: 2,
    results: [{ kind: "event", id: "ev_demo_3", title: "Leo's 7th birthday party", where: "Google Calendar", at: now - 6 * DAY }] },
];
const subs = new Set<(l: Capture[]) => void>();
const tell = () => subs.forEach(cb => cb([...list]));

export const RECENT = 40;
export const photoPathFor = (_uid: string, id: string) => `preview/${id}.jpg`;
export function saveCapture(_uid: string, c: Capture) { list = [c, ...list.filter(x => x.id !== c.id)]; tell(); }
export function patchCapture(_uid: string, id: string, patch: Record<string, unknown>) {
  list = list.map(c => (c.id === id ? ({ ...c, ...patch, ...(patch.bill === null ? { bill: undefined } : {}) } as Capture) : c)); tell();
}
export async function getCapture(_uid: string, id: string) { return list.find(c => c.id === id) || null; }
export async function listCaptures() { return [...list]; }
export function subscribeCaptures(_uid: string, cb: (l: Capture[]) => void) { subs.add(cb); setTimeout(() => cb([...list]), 0); return () => { subs.delete(cb); }; }
export async function uploadPhoto() { return null; }
export async function photoUrl() { return null; }
export async function removeCapture(_uid: string, c: { id: string }) { list = list.filter(x => x.id !== c.id); tell(); }
export async function linkItems() { /* nothing to link in the preview */ }
export async function linkBill(_uid: string, id: string, bill: { id: string; name: string }) {
  const r: CaptureResult = { kind: "bill", id: bill.id, title: bill.name, where: "Bills", at: Date.now() };
  list = list.map(c => (c.id === id ? { ...c, bill: undefined, results: [...c.results, r] } : c)); tell();
}
