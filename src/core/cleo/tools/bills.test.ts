import { describe, it, expect } from "vitest";
import { matchBills, newBill } from "./bills";
import type { Bill } from "../../bills";

const bills = [
  { id: "b1", name: "Electric (ConEd)", cadence: "monthly", dueDay: 10 },
  { id: "b2", name: "Internet", cadence: "monthly", dueDay: 28 },
  { id: "b3", name: "Car insurance", cadence: "semiannual", dueDate: "2027-01-15" },
  { id: "b4", name: "Home insurance", cadence: "yearly", dueDate: "2027-03-01" },
] as Bill[];

describe("matchBills", () => {
  it("finds a bill by part of its name", () => {
    expect(matchBills(bills, "electric").map(b => b.id)).toEqual(["b1"]);
    expect(matchBills(bills, "the internet").map(b => b.id)).toEqual(["b2"]);
  });
  it("returns every match when it's ambiguous, and none for unknown", () => {
    expect(matchBills(bills, "insurance").map(b => b.id)).toEqual(["b3", "b4"]);
    expect(matchBills(bills, "water")).toEqual([]);
  });
});

describe("newBill", () => {
  it("monthly with a due day", () => {
    const b = newBill({ name: "Daycare", amount: 1250, dueDay: 1 }, "u1", "2026-12-05");
    expect(b).toMatchObject({ name: "Daycare", amount: 1250, cadence: "monthly", dueDay: 1, addedOn: "2026-12-05", source: "text" });
    expect(b.dueUnknown).toBeUndefined();
  });
  it("monthly from a date takes its day; no date means unknown", () => {
    expect(newBill({ name: "Rent", dueDate: "2027-01-03" }, "u1", "2026-12-05").dueDay).toBe(3);
    expect(newBill({ name: "Rent" }, "u1", "2026-12-05").dueUnknown).toBe(true);
  });
  it("other cadences keep the date; payer me is her uid", () => {
    const b = newBill({ name: "Tuition", cadence: "quarterly", dueDate: "2027-01-10", payer: "me", autopay: true }, "u1", "2026-12-05");
    expect(b).toMatchObject({ cadence: "quarterly", dueDate: "2027-01-10", payer: "u1", autopay: true });
    expect(newBill({ name: "Gym", cadence: "yearly" }, "u1", "2026-12-05").dueUnknown).toBe(true);
  });
});
