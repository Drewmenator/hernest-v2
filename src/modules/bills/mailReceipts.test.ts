import { describe, it, expect } from "vitest";
import { pendingReceipts, withStatus, draftFromReceipt, receiptKey, type MailReceipt } from "./mailReceipts";

const r = (merchant: string, date: string, amount?: number, status?: MailReceipt["status"]): MailReceipt =>
  ({ merchant, date, amount, status });

describe("pendingReceipts", () => {
  it("keeps pending ones, newest first", () => {
    const list = [r("Netflix", "2026-11-02", 15.49), r("Spotify", "2026-11-20", 11.99), r("Target", "2026-11-10", 40, "dismissed")];
    expect(pendingReceipts(list, []).map(x => x.merchant)).toEqual(["Spotify", "Netflix"]);
  });

  it("treats a missing status as pending", () => {
    expect(pendingReceipts([{ merchant: "Hulu", date: "2026-11-01" }], [])).toHaveLength(1);
  });

  it("leaves out merchants that are already bills", () => {
    const list = [r("Netflix, Inc.", "2026-11-02", 15.49), r("Spotify", "2026-11-20", 11.99)];
    expect(pendingReceipts(list, [{ name: "netflix inc" }]).map(x => x.merchant)).toEqual(["Spotify"]);
  });

  it("ignores junk", () => {
    expect(pendingReceipts(null, [])).toEqual([]);
    expect(pendingReceipts([{ merchant: "" }, null, { amount: 3 }], [])).toEqual([]);
  });
});

describe("withStatus", () => {
  it("changes only the matching receipt", () => {
    const list = [r("A", "2026-11-01", 1), r("B", "2026-11-02", 2)];
    const out = withStatus(list, receiptKey(list[1]), "dismissed");
    expect(out.map(x => x.status)).toEqual([undefined, "dismissed"]);
  });
});

describe("draftFromReceipt", () => {
  it("makes a monthly bill on the receipt's day", () => {
    expect(draftFromReceipt(r(" Netflix ", "2026-11-07", 15.49))).toEqual({ name: "Netflix", amount: 15.49, cadence: "monthly", dueDay: 7 });
  });

  it("skips a missing amount or date", () => {
    expect(draftFromReceipt({ merchant: "Gym" })).toEqual({ name: "Gym", cadence: "monthly" });
  });
});
