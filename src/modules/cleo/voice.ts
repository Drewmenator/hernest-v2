// ─── Speaking to Cleo ───────────────────────────────────────────────
// On the iPhone the web view has no speech recognition of its own, so the
// native speech plugin listens there (it asks for the microphone and speech
// recognition the first time). In a browser the built-in recognition is
// used. Where neither exists the mic button is hidden.
import { Capacitor } from "@capacitor/core";

export type VoiceKind = "native" | "web" | "none";
export type VoiceProblem = "denied" | "failed";

export interface VoiceHandlers {
  onStart: () => void;
  onPartial?: (text: string) => void;   // words so far, as she speaks
  onFinal: (text: string) => void;      // what she said, once she stops
  onEnd: () => void;                    // listening is over, with or without words
  onError: (problem: VoiceProblem) => void;
}
export interface VoiceSession {
  stop: () => void;     // done talking: take what was heard
  cancel: () => void;   // she left the screen: stop and send nothing
}

// Pure: which kind of listening this device can do.
export function pickVoiceKind(env: { native: boolean; nativeAvailable?: boolean; hasWebSpeech: boolean }): VoiceKind {
  if (env.native) return env.nativeAvailable ? "native" : "none";
  return env.hasWebSpeech ? "web" : "none";
}

type WebRecognition = {
  continuous: boolean; interimResults: boolean; lang: string;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  start: () => void; stop: () => void;
};
type WebRecognitionCtor = new () => WebRecognition;

function webRecognition(): WebRecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: WebRecognitionCtor; webkitSpeechRecognition?: WebRecognitionCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition;
}

const isNative = () => { try { return Capacitor.isNativePlatform(); } catch { return false; } };
const language = () => (typeof navigator !== "undefined" && navigator.language) || "en-US";

// Known straight away in a browser. On the phone it stays "none" until
// detectVoice has asked the plugin, so the mic never flashes in and out.
export function initialVoiceKind(): VoiceKind {
  return pickVoiceKind({ native: isNative(), nativeAvailable: false, hasWebSpeech: !!webRecognition() });
}

export async function detectVoice(): Promise<VoiceKind> {
  if (!isNative()) return pickVoiceKind({ native: false, hasWebSpeech: !!webRecognition() });
  try {
    const { SpeechRecognition } = await import("@capacitor-community/speech-recognition");
    const { available } = await SpeechRecognition.available();
    return pickVoiceKind({ native: true, nativeAvailable: !!available, hasWebSpeech: false });
  } catch {
    return "none";
  }
}

// She stops talking: wait this long, then take what was heard.
const SILENCE_MS = 1800;
// Nothing heard at all: stop listening after this long.
const NO_SPEECH_MS = 8000;
// Never listen longer than this in one go.
const MAX_LISTEN_MS = 60_000;

const NO_SESSION: VoiceSession = { stop: () => {}, cancel: () => {} };

async function listenNative(h: VoiceHandlers): Promise<VoiceSession> {
  const { SpeechRecognition } = await import("@capacitor-community/speech-recognition");
  let perm = await SpeechRecognition.checkPermissions();
  if (perm.speechRecognition !== "granted") perm = await SpeechRecognition.requestPermissions();
  if (perm.speechRecognition !== "granted") { h.onError("denied"); return NO_SESSION; }

  let heard = "";
  let over = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const handles: { remove: () => Promise<void> }[] = [];

  const finish = async (keep = true) => {
    if (over) return;
    over = true;
    clearTimeout(quiet);
    clearTimeout(limit);
    try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
    for (const l of handles) { try { await l.remove(); } catch { /* gone */ } }
    if (!keep) return;
    h.onEnd();
    if (heard.trim()) h.onFinal(heard.trim());
  };
  const limit = setTimeout(() => { void finish(); }, MAX_LISTEN_MS);

  handles.push(await SpeechRecognition.addListener("partialResults", (d) => {
    const text = d?.matches?.[0];
    if (!text) return;
    heard = text;
    h.onPartial?.(text);
    clearTimeout(quiet);
    quiet = setTimeout(() => { void finish(); }, SILENCE_MS);
  }));
  handles.push(await SpeechRecognition.addListener("listeningState", (d) => {
    if (d?.status === "stopped") void finish();
  }));

  try {
    await SpeechRecognition.start({ language: language(), maxResults: 1, partialResults: true, popup: false });
  } catch {
    over = true;
    clearTimeout(limit);
    for (const l of handles) { try { await l.remove(); } catch { /* gone */ } }
    h.onError("failed");
    return NO_SESSION;
  }
  h.onStart();
  quiet = setTimeout(() => { void finish(); }, NO_SPEECH_MS);
  return { stop: () => { void finish(); }, cancel: () => { void finish(false); } };
}

function listenWeb(h: VoiceHandlers): VoiceSession {
  const Recognition = webRecognition();
  if (!Recognition) { h.onError("failed"); return NO_SESSION; }
  const r = new Recognition();
  r.continuous = false;
  r.interimResults = false;
  r.lang = language();
  r.onstart = () => h.onStart();
  r.onend = () => h.onEnd();
  r.onerror = (e) => {
    h.onEnd();
    // Stopping, or saying nothing, isn't a problem worth a message.
    if (e?.error === "aborted" || e?.error === "no-speech") return;
    h.onError(e?.error === "not-allowed" || e?.error === "service-not-allowed" ? "denied" : "failed");
  };
  r.onresult = (e) => {
    const text = e.results?.[0]?.[0]?.transcript?.trim();
    if (text) h.onFinal(text);
  };
  try { r.start(); } catch { h.onError("failed"); return NO_SESSION; }
  return {
    stop: () => { try { r.stop(); } catch { /* already stopped */ } },
    cancel: () => {
      r.onresult = null; r.onend = null; r.onerror = null; r.onstart = null;
      try { r.stop(); } catch { /* already stopped */ }
    },
  };
}

export async function startListening(kind: VoiceKind, h: VoiceHandlers): Promise<VoiceSession> {
  if (kind === "native") {
    try { return await listenNative(h); } catch { h.onEnd(); h.onError("failed"); return NO_SESSION; }
  }
  if (kind === "web") return listenWeb(h);
  return NO_SESSION;
}

// What Cleo says when she can't listen.
export function voiceProblemLine(problem: VoiceProblem, kind: VoiceKind): string {
  if (problem === "denied") {
    return kind === "native"
      ? "I can't hear you yet. Turn on Microphone and Speech Recognition for HerNest in iPhone Settings."
      : "I can't hear you yet. Allow the microphone for HerNest in your browser, then try again.";
  }
  return "I couldn't catch that. Try once more, or type it instead.";
}
