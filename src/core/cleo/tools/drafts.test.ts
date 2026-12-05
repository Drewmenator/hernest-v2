import { describe, it, expect } from "vitest";
import { cleanDraft, draftLink } from "./drafts";

describe("cleanDraft", () => {
  it("keeps a real email address and subject", () => {
    expect(cleanDraft({ channel: "email", to: "Ms. Lee", address: "ms.lee@school.example", subject: "Leo out Friday", body: " Hi Ms. Lee, ... " }))
      .toEqual({ channel: "email", to: "Ms. Lee", address: "ms.lee@school.example", subject: "Leo out Friday", body: "Hi Ms. Lee, ..." });
  });
  it("drops addresses that don't fit the channel, and empty drafts", () => {
    expect(cleanDraft({ channel: "email", address: "Ms Lee", body: "x" })).not.toHaveProperty("address");
    expect(cleanDraft({ channel: "text", address: "call her", body: "x", subject: "s" })).toEqual({ channel: "text", body: "x" });
    expect(cleanDraft({ channel: "text", address: "(555) 123-4567", body: "x" })?.address).toBe("5551234567");
    expect(cleanDraft({ channel: "email", body: "  " })).toBeNull();
  });
});

describe("draftLink", () => {
  it("builds mailto and sms links with the text filled in", () => {
    expect(draftLink({ channel: "email", address: "a@b.co", subject: "Hi there", body: "Line 1\nLine 2" }))
      .toBe("mailto:a@b.co?subject=Hi%20there&body=Line%201%0ALine%202");
    expect(draftLink({ channel: "email", body: "x" })).toBe("mailto:?body=x");
    expect(draftLink({ channel: "text", address: "5551234567", body: "Back by 10 & thanks" })).toBe("sms:5551234567&body=Back%20by%2010%20%26%20thanks");
  });
});
