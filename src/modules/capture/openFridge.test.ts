import { describe, it, expect, beforeEach } from "vitest";
import { nativeIntent, openBillDraft, takeBillPrefill, openFridge, takeFridgeIntent, BILL_PREFILL_KEY } from "./openFridge";
import { useStore } from "../../core/store";
import { fitWithin } from "./captureImage";

describe("the iPhone quick action", () => {
  const now = 1_000_000_000;
  it("opens the capture flow for a fresh 'capture' note", () => {
    expect(nativeIntent({ type: "capture", at: now - 5000 }, now)).toEqual({ source: "quick-action" });
    expect(nativeIntent({ type: "capture" }, now)).toEqual({ source: "quick-action" });
  });
  it("ignores a stale note (left from before sign-in) and anything else", () => {
    expect(nativeIntent({ type: "capture", at: now - 10 * 60 * 1000 }, now)).toBeNull();
    expect(nativeIntent({ type: "delete-everything", at: now }, now)).toBeNull();
    expect(nativeIntent("capture", now)).toBeNull();
    expect(nativeIntent(null, now)).toBeNull();
  });
});

describe("opening the Fridge Door", () => {
  beforeEach(() => { useStore.getState().setActiveTab("home"); takeFridgeIntent(); sessionStorage.clear(); });

  it("switches to the Fridge Door and hands the intent over once", () => {
    openFridge({ captureId: "cap_1" });
    expect(useStore.getState().activeTab).toBe("fridge");
    expect(takeFridgeIntent()).toEqual({ captureId: "cap_1" });
    expect(takeFridgeIntent()).toBeNull();
  });

  it("a bill read off a photo opens Bills with the form filled in, linked to its photo, once", () => {
    openBillDraft({ name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" }, "cap_9");
    expect(useStore.getState().activeTab).toBe("budget");
    expect(takeBillPrefill()).toEqual({ captureId: "cap_9", draft: { name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" } });
    expect(takeBillPrefill()).toBeNull();
  });

  it("a damaged prefill is dropped, not opened", () => {
    sessionStorage.setItem(BILL_PREFILL_KEY, "{not json");
    expect(takeBillPrefill()).toBeNull();
    sessionStorage.setItem(BILL_PREFILL_KEY, JSON.stringify({ draft: { amount: 5 } }));
    expect(takeBillPrefill()).toBeNull();
  });
});

describe("photo size", () => {
  it("shrinks to the long side and never enlarges", () => {
    expect(fitWithin(4032, 3024, 1600)).toEqual({ w: 1600, h: 1200 });
    expect(fitWithin(3024, 4032, 1600)).toEqual({ w: 1200, h: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ w: 800, h: 600 });
    expect(fitWithin(0, 0, 220)).toEqual({ w: 1, h: 1 });
  });
});
