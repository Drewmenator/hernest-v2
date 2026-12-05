import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { currencySymbol, formatMoney } from "./money.js";

describe("server money formatting", () => {
  it("uses the symbol of the chosen currency", () => {
    expect(formatMoney(120000, "NGN")).toBe("₦120,000");
    expect(formatMoney(89.6, "GBP")).toBe("£90");
    expect(formatMoney(15, "cad")).toBe("C$15");
  });
  it("falls back to dollars for a missing or unknown code", () => {
    expect(formatMoney(1200)).toBe("$1,200");
    expect(formatMoney(5, "XXX")).toBe("$5");
    expect(currencySymbol(null)).toBe("$");
  });
  it("knows every currency the app offers, with the same symbol", () => {
    const app = readFileSync(resolve(process.cwd(), "src/shared/utils/money.ts"), "utf8");
    const table = /SYMBOLS[^=]*=\s*\{([^}]*)\}/.exec(app)[1];
    const pairs = [...table.matchAll(/([A-Z]{3}):\s*"([^"]+)"/g)];
    expect(pairs.length).toBeGreaterThan(5);
    for (const [, code, symbol] of pairs) expect(currencySymbol(code), code).toBe(symbol);
  });
});
