import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("react-hot-toast", () => {
  const toast = Object.assign(vi.fn(), { error: vi.fn() });
  return { default: toast };
});

import toast from "react-hot-toast";
import { planShared, cleoMessage, actOnShared, MAX_SHARED_PHOTOS, MAX_SHARED_TEXT } from "./sharedInbox";
import { takeFridgeIntent, intentPhotos } from "./openFridge";
import { CLEO_PREFILL_KEY } from "../../shared/utils/openCleo";
import { useStore } from "../../core/store";

const jpg = (n: number) => `data:image/jpeg;base64,AAAA${n}`;

describe("what was shared from the iPhone share sheet", () => {
  it("photos go to the Fridge Door in the order they were picked", () => {
    const plan = planShared([{ kind: "image", dataUrl: jpg(1) }, { kind: "image", dataUrl: jpg(2) }]);
    expect(plan).toEqual({ photos: [jpg(1), jpg(2)], firstPageOnly: false, unreadable: 0 });
  });

  it("a PDF arrives as a picture of page one, and says so when there were more pages", () => {
    expect(planShared([{ kind: "image", from: "pdf", pages: 1, dataUrl: jpg(1) }]).firstPageOnly).toBe(false);
    const long = planShared([{ kind: "image", from: "pdf", pages: 4, dataUrl: jpg(1) }]);
    expect(long.photos).toEqual([jpg(1)]);
    expect(long.firstPageOnly).toBe(true);
  });

  it("text becomes a message for Cleo, joined once each", () => {
    const plan = planShared([{ kind: "text", text: " Picture day is Friday. " }, { kind: "text", text: "Picture day is Friday." }, { kind: "text", text: "Wear blue." }]);
    expect(plan.photos).toEqual([]);
    expect(plan.text).toBe("I shared this with you. Tell me anything I should add to our calendar or my list.\n\nPicture day is Friday.\n\nWear blue.");
  });

  it("a link on its own gets its own wording", () => {
    expect(planShared([{ kind: "text", text: "https://school.example/newsletter" }]).text)
      .toBe("Take a look at this link and tell me anything I should add to our calendar or my list:\nhttps://school.example/newsletter");
  });

  it("a photo that came with a caption or link is filed as the photo", () => {
    const plan = planShared([{ kind: "text", text: "From the school" }, { kind: "image", dataUrl: jpg(1) }]);
    expect(plan.photos).toEqual([jpg(1)]);
    expect(plan.text).toBeUndefined();
  });

  it(`keeps at most ${MAX_SHARED_PHOTOS} photos and shortens very long text`, () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ kind: "image", dataUrl: jpg(i) }));
    expect(planShared(many).photos).toHaveLength(MAX_SHARED_PHOTOS);
    const msg = cleoMessage("x".repeat(MAX_SHARED_TEXT + 500));
    expect(msg.endsWith("…")).toBe(true);
    expect(msg.length).toBeLessThan(MAX_SHARED_TEXT + 200);
  });

  it("leaves out anything that isn't a photo or text in the expected form", () => {
    const plan = planShared([
      null, "image", 7,
      { kind: "image", dataUrl: "javascript:alert(1)" },
      { kind: "image", dataUrl: "https://example.com/a.jpg" },
      { kind: "image", dataUrl: "data:text/html;base64,AAAA" },
      { kind: "text", text: 42 },
      { kind: "text", text: "   " },
      { kind: "video", dataUrl: jpg(1) },
      { kind: "unreadable", from: "pdf" },
    ]);
    expect(plan).toEqual({ photos: [], firstPageOnly: false, unreadable: 1 });
    expect(planShared(undefined)).toEqual({ photos: [], firstPageOnly: false, unreadable: 0 });
    expect(planShared({ items: [] })).toEqual({ photos: [], firstPageOnly: false, unreadable: 0 });
  });

  it("the wording has no em dashes", () => {
    expect(cleoMessage("hello")).not.toMatch(/—/);
    expect(cleoMessage("https://a.example")).not.toMatch(/—/);
  });
});

describe("acting on what was shared", () => {
  beforeEach(() => {
    useStore.getState().setActiveTab("home");
    takeFridgeIntent();
    sessionStorage.clear();
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it("photos open the Fridge Door as a share, all of them", () => {
    expect(actOnShared(planShared([{ kind: "image", dataUrl: jpg(1) }, { kind: "image", dataUrl: jpg(2) }]))).toBe("fridge");
    expect(useStore.getState().activeTab).toBe("fridge");
    const intent = takeFridgeIntent()!;
    expect(intent.source).toBe("share");
    expect(intentPhotos(intent)).toEqual([jpg(1), jpg(2)]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("a long PDF says only the first page is read", () => {
    actOnShared(planShared([{ kind: "image", from: "pdf", pages: 3, dataUrl: jpg(1) }]));
    expect(toast).toHaveBeenCalledWith("Cleo is reading the first page of that PDF.");
  });

  it("text opens Cleo with the message waiting, not sent", () => {
    expect(actOnShared(planShared([{ kind: "text", text: "Field trip on May 3" }]))).toBe("cleo");
    expect(useStore.getState().activeTab).toBe("cleo");
    expect(sessionStorage.getItem(CLEO_PREFILL_KEY)).toContain("Field trip on May 3");
    expect(takeFridgeIntent()).toBeNull();
  });

  it("nothing shared changes nothing", () => {
    expect(actOnShared(planShared([]))).toBeNull();
    expect(useStore.getState().activeTab).toBe("home");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a file that couldn't be opened says so plainly", () => {
    expect(actOnShared(planShared([{ kind: "unreadable", from: "pdf" }]))).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("HerNest couldn't open that file. A photo of it works well.");
  });
});

describe("the photos an intent carries", () => {
  it("reads one photo or several", () => {
    expect(intentPhotos({ photo: jpg(1) })).toEqual([jpg(1)]);
    expect(intentPhotos({ photos: [jpg(1), jpg(2)] })).toEqual([jpg(1), jpg(2)]);
    expect(intentPhotos({ photos: [], photo: jpg(3) })).toEqual([jpg(3)]);
    expect(intentPhotos({})).toEqual([]);
  });
});
