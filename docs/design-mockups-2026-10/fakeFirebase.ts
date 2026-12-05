// In-memory stand-in for Firestore, seeded with sample memories.
const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60000).toISOString();
const base = (id: string, over: Record<string, unknown>) => ({
  id, householdId: "preview", sourceModule: "cleo", confidence: "high", sensitivity: "low",
  evidence: [], usage: { timesUsed: 0 }, decay: { shouldDecay: false, decayRate: "slow" },
  ownerId: "preview", visibility: "private", ...over,
});
const store = new Map<string, Record<string, unknown>>([
  ["cleo_memory_v2", { memories: [
    base("m1", { type: "routine", title: "Soccer on Tuesdays", content: "Kids have soccer practice every Tuesday at 5pm.", status: "needs_confirmation", origin: "inferred", confirmation: "pending", createdAt: iso(1), updatedAt: iso(1) }),
    base("m2", { type: "preference", title: "Grocery pickup", content: "Prefers grocery pickup instead of delivery.", status: "needs_confirmation", origin: "inferred", confirmation: "pending", createdAt: iso(1), updatedAt: iso(1) }),
    base("m3", { type: "fact", title: "Peanut allergy", content: "Mia is allergic to peanuts.", status: "active", origin: "user_typed", confirmation: "user_typed", createdAt: iso(3000), updatedAt: iso(3000) }),
    base("m4", { type: "routine", title: "Piano Thursdays", content: "Piano lessons happen every Thursday after school.", status: "active", origin: "inferred", confirmation: "confirmed", lastConfirmedAt: iso(2000), createdAt: iso(2500), updatedAt: iso(2000) }),
    base("m5", { type: "preference", title: "Pizza Fridays", content: "Prefers takeout pizza on Friday nights.", status: "rejected", origin: "inferred", confirmation: "declined", createdAt: iso(4000), updatedAt: iso(4000) }),
  ] }],
]);

const today0 = new Date().toISOString().slice(0,10);
const seedDocs: Record<string, Record<string, unknown>> = {
  profile: { name: "Sarah", city: "Austin", kids: [{ id: "k1", name: "Mia", age: 7 }, { id: "k2", name: "Leo", age: 4 }], partner: "Jordan", priorities: ["family", "money"], onboarded: true, onboardingComplete: true },
  tasks: { tasks: [
    { id: "t1", userConfirmed: true, title: "Sign Mia's field trip form", status: "pending", priority: "must", category: "family", dueDate: "2026-10-21", createdAt: now },
    { id: "t2", userConfirmed: true, title: "Order groceries for pickup", status: "pending", priority: "must", category: "home", dueDate: "2026-10-21", createdAt: now },
    { id: "t3", userConfirmed: true, title: "Book Leo's dentist checkup", status: "pending", priority: "should", category: "family", dueDate: "2026-10-23", createdAt: now },
    { id: "t5", userConfirmed: true, title: "School pickup", status: "pending", createdBy: "preview", assigneeUid: "dan", assigneeName: "Daniel", state: "accepted", dueDate: today0, createdAt: now },
    { id: "t7", title: "Buy Mia's soccer cleats", status: "pending", source: "cleo", category: "family", createdAt: now },
    { id: "t8", title: "Renew library cards", status: "pending", source: "cleo", category: "personal", createdAt: now },
    { id: "t6", userConfirmed: true, title: "Take out recycling", status: "pending", createdBy: "dan", createdByName: "Daniel", assigneeUid: "preview", assigneeName: "Sam", state: "proposed", proposedAt: now, createdAt: now },
    { id: "t4", userConfirmed: true, title: "Return library books", status: "done", category: "personal", dueDate: "2026-10-21", createdAt: now },
  ] },
  bills: { bills: [
    { id: "b1", name: "Rent", amount: 2150, cadence: "monthly", dueDay: 23, autopay: false },
    { id: "b2", name: "Electric", amount: 140, amountVaries: true, cadence: "monthly", dueDay: 27, autopay: true },
    { id: "b3", name: "Netflix", amount: 15.49, cadence: "monthly", dueDay: 4, autopay: true },
    { id: "b5", name: "Water", amount: 64.2, cadence: "monthly", dueDay: 18, autopay: true, addedOn: "2026-10-08" },
    { id: "b4", name: "Car insurance", amount: 612, cadence: "semiannual", dueDate: "2026-11-10" },
  ] },
  calendar: { events: [
    { id: "c1", title: "Soccer practice", date: "2026-10-21", time: "17:00" },
    { id: "c2", title: "Parent-teacher conference", date: "2026-10-22", time: "15:30" },
    { id: "c3", title: "Grandma visits", date: "2026-10-24", time: "11:00" },
  ] },
  family: { members: [
    { id: "f1", name: "Jordan", role: "partner", color: "#5BB8E8" },
    { id: "f2", name: "Mia", role: "child", birthDate: "2019-04-12", color: "#F472A0" },
    { id: "f3", name: "Leo", role: "child", birthDate: "2022-02-03", color: "#4CAF7D" },
  ] },
};
const qs = typeof location !== "undefined" ? location.search : "";
for (const [k, v] of Object.entries(seedDocs)) if (!qs.includes("empty") || k === "profile") store.set(k, v);
export const auth = { currentUser: { uid: "preview", email: "sam@example.com", displayName: "Sam" }, onAuthStateChanged: () => () => {} };
export const db = {};
export const googleProvider = {};
export function invalidateDataCache() {}
export async function loadData(_uid: string, col: string) { if (qs.includes("fail") && col !== "profile") throw new Error("offline"); return store.get(col) ?? null; }
export async function saveData(_uid: string, col: string, data: Record<string, unknown>) {
  store.set(col, { ...(store.get(col) ?? {}), ...data });
}
export const saveDataDirect = saveData;
export function ownerFor(uid: string) { return uid; }
