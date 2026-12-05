import { describe, it, expect } from "vitest";
import { textScale, rootFontSize, TEXT_SCALE_MIN, TEXT_SCALE_MAX } from "./dynamicType";
import { rem, TYPE } from "../config/theme";

describe("text size follows the phone's setting", () => {
  it("is exactly 1 at the standard setting (17px body), so nothing moves", () => {
    expect(textScale(17)).toBe(1);
    expect(rootFontSize(1)).toBe("");
  });
  it("grows with the larger standard sizes", () => {
    expect(textScale(19)).toBeCloseTo(1.118, 3);
    expect(textScale(23)).toBeCloseTo(1.353, 3);
    expect(rootFontSize(textScale(23))).toBe("21.65px");
  });
  it("stops at the clamps for the extremes", () => {
    expect(textScale(53)).toBe(TEXT_SCALE_MAX);
    expect(textScale(14)).toBe(TEXT_SCALE_MIN);
    expect(TEXT_SCALE_MAX).toBeGreaterThanOrEqual(1.35);
  });
  it("ignores a reading it can't use", () => {
    expect(textScale(NaN)).toBe(1);
    expect(textScale(0)).toBe(1);
  });
});

describe("rem()", () => {
  it("gives the same size as before at a 16px root", () => {
    expect(rem(16)).toBe("1rem");
    expect(rem(14)).toBe("0.875rem");
    expect(rem(12.5)).toBe("0.78125rem");
    expect(TYPE.support).toBe("0.875rem");
  });
  it("lets headings grow, but only so far", () => {
    expect(rem(28)).toBe("min(1.75rem, 33.6px)");
    expect(TYPE.screen).toBe(rem(28));
  });
});

// A bare number is px and would not follow the text size setting. The only
// place for one is a glyph inside a fixed-size box (width and height on the
// same line): an initial in an avatar, an icon tile, a close button.
describe("no fixed px text", () => {
  it("every numeric fontSize in src sits in a fixed-size box", () => {
    const files = import.meta.glob<string>("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
    const bad: string[] = [];
    for (const [file, text] of Object.entries(files)) {
      if (/\.test\./.test(file)) continue;
      text.split("\n").forEach((line, i) => {
        if (!/fontSize\s*:\s*\d/.test(line)) return;
        if (/[wW]idth\s*:\s*\d+/.test(line) && /[hH]eight\s*:\s*\d+/.test(line)) return;
        bad.push(`${file}:${i + 1}`);
      });
    }
    expect(Object.keys(files).length).toBeGreaterThan(100);
    expect(bad, "use rem(px) from config/theme for text sizes").toEqual([]);
  });
});
