import { describe, it, expect } from "vitest";
import { mergeGroceries, mergeDays, type GroceryItem, type PlannedDay } from "./meals";

const list: GroceryItem[] = [
  { item: "Milk", quantity: "1 gallon", category: "dairy", checked: false },
  { item: "Pizza dough", quantity: "2", category: "pantry", checked: true },
];

describe("mergeGroceries", () => {
  it("adds new items, skips ones still to buy, and re-opens ticked ones", () => {
    const r = mergeGroceries(list, [
      { item: "milk" }, { item: "Pizza Dough" }, { item: "Eggs", quantity: "1 dozen", category: "dairy" }, { item: "Saffron", category: "spices" },
    ]);
    expect(r.skipped).toEqual(["Milk"]);
    expect(r.reopened).toEqual(["Pizza dough"]);
    expect(r.added).toEqual(["Eggs", "Saffron"]);
    expect(r.list.find(i => i.item === "Pizza dough")?.checked).toBe(false);
    expect(r.list.find(i => i.item === "Saffron")?.category).toBe("other");
    expect(r.list).toHaveLength(4);
    expect(list[1].checked).toBe(true); // input not mutated
  });
  it("ignores blank items and duplicates within one call", () => {
    const r = mergeGroceries([], [{ item: " " }, { item: "Bananas" }, { item: "bananas" }]);
    expect(r.added).toEqual(["Bananas"]);
    expect(r.skipped).toEqual(["Bananas"]);
  });
});

describe("mergeDays", () => {
  const days: PlannedDay[] = [{ date: "2026-12-07", dayName: "Monday", dinner: "Tacos", lunch: "Soup" }];
  it("changes only the given dates and keeps other meals that day", () => {
    const out = mergeDays(days, [{ date: "2026-12-07", dinner: "Salmon" }, { date: "2026-12-08", dinner: "Pasta" }]);
    expect(out).toEqual([
      { date: "2026-12-07", dayName: "Monday", dinner: "Salmon", lunch: "Soup" },
      { date: "2026-12-08", dayName: "Tuesday", dinner: "Pasta" },
    ]);
  });
  it("drops a new day with no meals", () => {
    expect(mergeDays([], [{ date: "2026-12-09" }])).toEqual([]);
  });
});
