import { describe, it, expect } from "vitest";
import { serializeSession, readSavedSession, historyFor, isBlank, sessionKey, type Msg } from "./chatSession";
import { errorKind, errorLine, type ErrorKind } from "./chatErrors";
import { pickVoiceKind, voiceProblemLine } from "./voice";

const chat: Msg[] = [
  { role: "assistant", content: "Good morning, Sam." },
  { role: "user", content: "What's on today?" },
  { role: "assistant", content: "Two things.", steps: [{ id: "a", tool: "get_events", label: "Checked your calendar", state: "done" }], saved: ["Sam is allergic to peanuts"] },
];

describe("today's chat, kept on the device", () => {
  it("comes back on the same day", () => {
    const raw = serializeSession(chat, "2026-12-05");
    expect(readSavedSession(raw, "2026-12-05")).toEqual(chat);
  });

  it("starts fresh on a new day", () => {
    const raw = serializeSession(chat, "2026-12-05");
    expect(readSavedSession(raw, "2026-12-06")).toBeNull();
  });

  it("treats nothing, junk and the old list shape as no chat", () => {
    expect(readSavedSession(null)).toBeNull();
    expect(readSavedSession("{not json")).toBeNull();
    expect(readSavedSession(JSON.stringify(chat))).toBeNull();
    expect(readSavedSession(JSON.stringify({ date: "2026-12-05", msgs: [] }), "2026-12-05")).toBeNull();
  });

  it("never saves or restores an empty bubble", () => {
    const withGhost: Msg[] = [...chat, { role: "assistant", content: "" }, { role: "assistant", content: "  " }];
    const back = readSavedSession(serializeSession(withGhost, "2026-12-05"), "2026-12-05");
    expect(back).toEqual(chat);
    // A hand-edited or older save with an empty reply is cleaned on the way in too.
    const raw = JSON.stringify({ date: "2026-12-05", msgs: withGhost });
    expect(readSavedSession(raw, "2026-12-05")).toEqual(chat);
  });

  it("keeps a reply that is only cards or steps", () => {
    const cards: Msg = { role: "assistant", content: "", agent: { runId: "r1", proposals: [], done: [{ id: "d", tool: "add_task", summary: "Added" }] } };
    expect(isBlank(cards)).toBe(false);
    expect(isBlank({ role: "assistant", content: "", agent: { runId: "r1", proposals: [], done: [] } })).toBe(true);
  });

  it("leaves no step spinning after a restart", () => {
    const mid: Msg[] = [chat[0], chat[1], { role: "assistant", content: "Working", steps: [{ id: "a", tool: "web_search", label: "Searching the web…", state: "running" }] }];
    const back = readSavedSession(serializeSession(mid, "2026-12-05"), "2026-12-05")!;
    expect(back[2].steps![0]).toMatchObject({ state: "done", label: "Searched the web" });
  });

  it("keeps only the most recent messages", () => {
    const long: Msg[] = Array.from({ length: 200 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` } as Msg));
    const back = readSavedSession(serializeSession(long, "2026-12-05"), "2026-12-05")!;
    expect(back).toHaveLength(80);
    expect(back[back.length - 1].content).toBe("m199");
  });

  it("is stored per person", () => {
    expect(sessionKey("u1")).not.toBe(sessionKey("u2"));
    expect(sessionKey("u1").startsWith("cleo_chat_")).toBe(true);
  });
});

describe("what Cleo is sent as the conversation so far", () => {
  it("leaves out failed replies and empty turns", () => {
    const msgs: Msg[] = [
      ...chat,
      { role: "user", content: "Add milk" },
      { role: "assistant", content: "Something got in my way just then.", error: { code: "timeout" } },
      { role: "assistant", content: "" },
    ];
    expect(historyFor(msgs)).toEqual([
      { role: "assistant", content: "Good morning, Sam." },
      { role: "user", content: "What's on today?" },
      { role: "assistant", content: "Two things." },
      { role: "user", content: "Add milk" },
    ]);
  });

  it("sends only the last few turns", () => {
    const long: Msg[] = Array.from({ length: 40 }, (_, i) => ({ role: "user", content: `m${i}` } as Msg));
    const h = historyFor(long, 16);
    expect(h).toHaveLength(16);
    expect(h[15].content).toBe("m39");
  });
});

describe("when a reply doesn't arrive", () => {
  it("names the reason from the request's code", () => {
    expect(errorKind("timeout", { online: true })).toBe("timeout");
    expect(errorKind("network_error", { online: true })).toBe("offline");
    expect(errorKind("http_502", { online: false })).toBe("offline");
    expect(errorKind("http_502", { online: true })).toBe("unknown");
    expect(errorKind(undefined, { online: true })).toBe("unknown");
    expect(errorKind("burst_limit_reached", { online: true })).toBe("busy");
    expect(errorKind("daily_limit_reached", { online: true })).toBe("daily_limit");
    expect(errorKind("unauthenticated", { online: true })).toBe("signed_out");
  });

  it("doesn't offer to resend a turn that already changed something", () => {
    expect(errorKind("timeout", { online: true, changed: true })).toBe("partial");
    expect(errorLine("partial").canRetry).toBe(false);
    expect(errorLine("daily_limit").canRetry).toBe(false);
    expect(errorLine("timeout").canRetry).toBe(true);
    expect(errorLine("offline").canRetry).toBe(true);
  });

  it("speaks plainly, with no em dashes", () => {
    const kinds: ErrorKind[] = ["offline", "timeout", "busy", "daily_limit", "signed_out", "partial", "unknown"];
    for (const k of kinds) {
      expect(errorLine(k).text.length).toBeGreaterThan(10);
      expect(errorLine(k).text).not.toContain("—");
    }
  });
});

describe("the mic", () => {
  it("uses the phone's own speech recognition in the app", () => {
    expect(pickVoiceKind({ native: true, nativeAvailable: true, hasWebSpeech: false })).toBe("native");
    expect(pickVoiceKind({ native: true, nativeAvailable: true, hasWebSpeech: true })).toBe("native");
  });
  it("uses the browser's in a browser", () => {
    expect(pickVoiceKind({ native: false, hasWebSpeech: true })).toBe("web");
  });
  it("is hidden where there's no way to listen", () => {
    expect(pickVoiceKind({ native: false, hasWebSpeech: false })).toBe("none");
    expect(pickVoiceKind({ native: true, nativeAvailable: false, hasWebSpeech: true })).toBe("none");
  });
  it("says where to turn the microphone on", () => {
    expect(voiceProblemLine("denied", "native")).toContain("iPhone Settings");
    expect(voiceProblemLine("denied", "web")).toContain("browser");
    expect(voiceProblemLine("failed", "native")).not.toContain("—");
  });
});
