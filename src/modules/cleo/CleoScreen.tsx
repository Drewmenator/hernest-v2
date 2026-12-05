import { useState, useEffect, useRef, useMemo } from "react";
import { trackEvent } from "../../core/analytics";
import { T, F, TYPE, ATMOS, ATMOS_TEXT2, SHADOWS, alpha, rem } from "../../config/theme";
import { useStore, type HouseholdSnapshot } from "../../core/store";
import { todayLocal } from "../../core/dateAwareness";
import { Spinner, CleoActionCard, GlowCard, Headline, Detail } from "../../shared/components";
import { Target, HeartHandshake, Wallet, CalendarDays, MessageCircleHeart, SquarePen, ThumbsUp, ThumbsDown, Moon, Receipt, Cake, Plane, Sofa, RotateCw, Refrigerator, type LucideIcon } from "lucide-react";
import { SparkleIcon, MicIcon, ArrowUpIcon, StopIcon, CameraIcon } from "../../shared/components/Icons";
import { askCleoTurn } from "../../core/aiOrchestrator";
import type { AgentTurnExtras } from "../../core/cleo/types";
import { CleoAgentCards } from "./CleoAgentCards";
import { FLAGS } from "../../config";
import { bus } from "../../core/events";
import { saveData, loadData } from "../../core/firebase";
import { buildHouseholdSnapshot } from "../../core/household/householdSnapshot";
import toast from "react-hot-toast";
import { CLEO_PREFILL_KEY, CLEO_PREFILL_EVENT } from "../../shared/utils/openCleo";
import { openFridge } from "../capture/openFridge";
import { MemorySuggestionCard } from "./MemorySuggestionCard";
import type { HouseholdMemory } from "../../core/memoryServiceV2";
import { crisisReply } from "../../core/crisis";
import { withTimeout } from "../../core/timeout";
import { loadUpcomingEvents } from "../../core/upcomingEvents";
import type { Bill } from "../../core/bills";
import { CleoSteps } from "./CleoSteps";
import { applyStep, settleSteps, changedSomething, type ChatStep } from "./steps";
import { type Msg, type ExtractedTask, sessionKey, legacySessionKey, serializeSession, readSavedSession, historyFor, isBlank } from "./chatSession";
import { errorKind, errorLine } from "./chatErrors";
import { pickStarters, billsToMention, birthdaysToMention, type StarterIcon } from "./starters";
import { initialVoiceKind, detectVoice, startListening, voiceProblemLine, type VoiceKind, type VoiceSession } from "./voice";

function getTimeOfDay() {
  const h = new Date().getHours();
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  if (h < 21) return "evening";
  return "night";
}

const STARTER_ICONS: Record<StarterIcon, LucideIcon> = {
  today: Target, tomorrow: Moon, bill: Receipt, birthday: Cake, trip: Plane,
  evening: Sofa, week: CalendarDays, heart: HeartHandshake, vent: MessageCircleHeart, money: Wallet,
};

// The household snapshot (trip countdown, calendar load) is reused for 10
// minutes on the same local day, then rebuilt.
const SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;
function snapshotIsFresh(snap: HouseholdSnapshot, now: Date = new Date()): boolean {
  const built = new Date(snap.lastRefreshed);
  if (Number.isNaN(built.getTime())) return false;
  const age = now.getTime() - built.getTime();
  return age >= 0 && age < SNAPSHOT_MAX_AGE_MS && todayLocal(built) === todayLocal(now);
}

// One turn sent to Cleo: her words, what the model is told, and the chat
// before it.
interface Turn {
  msg: string;
  modelText?: string;
  runId?: string;
  image?: { mediaType: string; data: string } | null;
  prior: Msg[];
  userMsg: Msg;
}

// Cleo's mark: the sparkle inside a soft halo of light. Large in the
// opening hero, small beside her messages.
function CleoMark({ size = 32 }: { size?: number }) {
  return (
    <span aria-hidden="true" style={{
      width: size, height: size, borderRadius: "50%", flexShrink: 0, display: "grid", placeItems: "center",
      background: `radial-gradient(circle at 35% 30%, ${T.glassStrong} 0%, ${alpha(ATMOS.cleo.chart, 0.28)} 55%, ${alpha(ATMOS.cleo.chart, 0.12)} 100%)`,
      boxShadow: `0 0 0 1px ${alpha(ATMOS.cleo.chart, 0.25)}, 0 ${Math.round(size / 6)}px ${Math.round(size / 2)}px ${alpha(ATMOS.cleo.chart, 0.30)}`,
    }}>
      <SparkleIcon size={Math.round(size * 0.5)} color={ATMOS.cleo.ink} filled />
    </span>
  );
}

// One speech bubble. Bold (**like this**) is the only formatting she uses.
function Bubble({ text, mine = false, crisis = false }: { text: string; mine?: boolean; crisis?: boolean }) {
  return (
    <div style={{
      background: mine ? T.action : crisis ? T.personalBg : T.surface,
      border: mine ? "none" : `1px solid ${crisis ? alpha(T.personalInk, 0.2) : T.hairline}`,
      borderRadius: mine ? "22px 22px 8px 22px" : "8px 22px 22px 22px",
      padding: "12px 16px",
      boxShadow: mine ? `0 6px 16px -8px ${alpha(T.action, 0.6)}` : SHADOWS.sm,
    }}>
      {text.split("\n").filter(l=>l.trim()).map((line,j,arr)=>{
        const parts = line.split(/\*\*(.*?)\*\*/g);
        return (
          <p key={j} style={{ fontFamily:F.sans, fontSize:TYPE.body, color:mine?T.onAction:T.text, margin:j===arr.length-1?0:"0 0 8px", lineHeight:1.5 }}>
            {parts.map((part,pi) => pi%2===1 ? <strong key={pi}>{part}</strong> : part)}
          </p>
        );
      })}
    </div>
  );
}

const chip: React.CSSProperties = {
  display:"inline-flex", alignItems:"center", gap:6, maxWidth:"100%", minHeight:32, padding:"4px 12px", borderRadius:99,
  border:`1px solid ${T.glass}`, background:T.cleoBg, fontFamily:F.sans, fontSize:rem(13), fontWeight:600, color:T.text,
  cursor:"pointer", touchAction:"manipulation", textAlign:"left",
};

export function CleoScreen() {
  const { user, profile, familyMembers, householdSnapshot, setHouseholdSnapshot } = useStore();
  const [msgs, setMsgs]       = useState<Msg[]>([]);
  const [input, setInput]     = useState("");
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  // What she's waiting on: Cleo's steps so far and her words as they arrive.
  // Kept apart from the messages, so an empty bubble is never drawn.
  const [live, setLive] = useState<{ text: string; steps: ChatStep[] } | null>(null);
  // The photo sent with the last message. Held in memory only, so Try again
  // can send it again; it is never saved with the chat.
  const [lastPhoto, setLastPhoto] = useState<{ mediaType: string; data: string } | null>(null);
  const [pendingTasks, setPendingTasks] = useState<ExtractedTask[]>([]);
  const [feedback, setFeedback] = useState<Record<number, "up"|"down">>({});
  const [householdCtxStr, setHouseholdCtxStr] = useState<string>("");
  // "Want me to remember that?" suggestions from this chat (one or two at a time).
  const [memSuggestions, setMemSuggestions] = useState<HouseholdMemory[]>([]);
  const memSuggestionsRef = useRef<HouseholdMemory[]>([]);
  const chatStartedAt = useRef(new Date().toISOString());
  // The day this chat belongs to. It is saved under that day, so a chat left
  // open past midnight still starts fresh on the next visit.
  const chatDay = useRef(todayLocal());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef  = useRef<HTMLTextAreaElement>(null);

  const name = String((profile as { name?: string } | null)?.name || "").trim().split(/\s+/)[0] || "there";

  // Another screen's "Ask Cleo" button can leave a message ready to send.
  // Put it in the box (don't auto-send) and clear it so it only shows once.
  useEffect(() => {
    const take = () => {
      let prefill: string | null = null;
      try {
        prefill = sessionStorage.getItem(CLEO_PREFILL_KEY);
        if (prefill) sessionStorage.removeItem(CLEO_PREFILL_KEY);
      } catch { /* private mode */ }
      if (!prefill) return;
      const text = prefill;
      setInput(text);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = Math.min(el.scrollHeight, 120) + "px";
        el.focus();
        el.setSelectionRange(text.length, text.length);
      });
    };
    // Read once from storage on mount (so this can't loop), and again if
    // something is shared while Cleo is already on screen.
    take();
    window.addEventListener(CLEO_PREFILL_EVENT, take);
    return () => window.removeEventListener(CLEO_PREFILL_EVENT, take);
  }, []);

  // The saved snapshot is reused only while fresh (see snapshotIsFresh), so
  // a trip countdown or a busy week doesn't go stale over days. Both effects
  // below share one rebuild.
  const snapBuild = useRef<Promise<HouseholdSnapshot> | null>(null);
  const freshSnapshot = (uid: string): Promise<HouseholdSnapshot> => {
    if (householdSnapshot && snapshotIsFresh(householdSnapshot)) return Promise.resolve(householdSnapshot);
    if (!snapBuild.current) {
      snapBuild.current = buildHouseholdSnapshot(uid)
        .then(snap => { setHouseholdSnapshot(snap); return snap; })
        .finally(() => { snapBuild.current = null; });
    }
    return snapBuild.current;
  };

  // ── Load household context on mount ──────────────────────────────
  useEffect(() => {
    if (!user?.uid) return;

    // Use the saved snapshot while it's fresh, otherwise build a new one
    const buildCtx = async () => {
      try {
        const snap = await freshSnapshot(user.uid);

        // Only used for the "Household-aware" label; Cleo's real context is
        // built per message by the orchestrator.
        setHouseholdCtxStr(snap.lastRefreshed);
      } catch (e) {
        console.warn("[Cleo] household context build failed:", e);
      }
    };
    buildCtx();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per signed-in user; freshSnapshot is re-created every render.
  }, [user?.uid]);

  // ── Today's chat ──────────────────────────────────────────────────
  // Kept on this device for the day (see chatSession), so it's still here
  // after a tab switch or reopening the app. Yesterday's (and its "Good
  // morning") is dropped.
  useEffect(() => {
    const key = sessionKey(user?.uid || "");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(key);
      sessionStorage.removeItem(legacySessionKey(user?.uid || ""));   // where it lived before
    } catch { /* private mode */ }
    const restored = readSavedSession(saved);
    // Restored once per user from storage, so this can't loop.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (restored) { setMsgs(restored); return; }
    if (saved) { try { localStorage.removeItem(key); } catch { /* private mode */ } }
    // Build proactive opening based on household state
    const buildProactiveOpening = async () => {
      try {
        const snap = await freshSnapshot(user?.uid || "");
        const observations: string[] = [];

        // Check stress level
        if (snap?.householdStressLevel === "high") {
          observations.push("Things look pretty full right now. I want to make sure you're not carrying too much alone.");
        }

        // Check calendar load
        if (snap?.calendarLoad === "critical" || snap?.calendarLoad === "heavy") {
          observations.push(`Your calendar looks ${snap.calendarLoad} this week. Want me to help you simplify or prioritize?`);
        }

        // Check upcoming trip
        if (snap?.upcomingTrip) {
          const { name: dest, daysUntil } = snap.upcomingTrip;
          observations.push(`${dest} is ${daysUntil} day${daysUntil === 1 ? "" : "s"} away. Anything left to sort before you go?`);
        }

        const proactiveNote = observations.length > 0
          ? `\n\n${observations[0]}`
          : "";

        const greeting = snap?.householdStressLevel === "high"
          ? `Hey ${name}, how are you actually doing?${proactiveNote}`
          : snap?.calendarLoad === "critical"
          ? `Good ${getTimeOfDay()}, ${name}. Looks like a big week ahead.${proactiveNote}`
          : `Good ${getTimeOfDay()}, ${name}.${proactiveNote || "\n\nWhat's on your mind today?"}`;

        setMsgs([{ role: "assistant", content: greeting, type: "text" }]);
      } catch {
        setMsgs([{
          role: "assistant",
          content: `Good ${getTimeOfDay()}, ${name}.\n\nWhat's on your mind today?`,
          type: "text",
        }]);
      }
    };

    buildProactiveOpening();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the greeting is built once per signed-in user, not on every render.
  }, [user?.uid]);

  // ── Memory suggestions ───────────────────────────────────────────
  // After a reply, Cleo may have picked up something worth remembering. It is
  // saved as a suggestion that waits for a yes; ask about new ones here. A
  // card already showing is never topped up, so she doesn't nag.
  useEffect(() => { memSuggestionsRef.current = memSuggestions; }, [memSuggestions]);
  useEffect(() => {
    if (!user?.uid) return;
    const uid = user.uid;
    return bus.subscribe("cleo.memory.updated", async () => {
      if (memSuggestionsRef.current.length) return;
      try {
        const { takeChatSuggestions } = await import("../../core/memoryServiceV2");
        const picked = await takeChatSuggestions(uid, chatStartedAt.current, 2);
        if (picked.length) setMemSuggestions(picked);
      } catch (e) { console.warn("[Cleo] memory suggestions failed:", e); }
    });
  }, [user?.uid]);

  // A small "Saved: ..." chip under her latest reply, linking to What Cleo knows.
  const noteSaved = (text: string) => {
    if (!text) return;
    setMsgs(p => {
      for (let i = p.length - 1; i >= 0; i--) {
        if (p[i].role === "assistant" && !p[i].error) {
          const copy = p.slice();
          copy[i] = { ...p[i], saved: [...(p[i].saved || []), text] };
          return copy;
        }
      }
      return p;
    });
  };

  const answerMemory = async (m: HouseholdMemory, remember: boolean) => {
    if (!user?.uid) return;
    setMemSuggestions(p => p.filter(x => x.id !== m.id));
    try {
      const { confirmMemory, rejectMemory } = await import("../../core/memoryServiceV2");
      if (remember) {
        await confirmMemory(user.uid, m.id);
        noteSaved(String(m.content ?? "").trim());
      } else {
        await rejectMemory(user.uid, m.id);
      }
    } catch {
      toast.error("Couldn't save that. You can answer in What Cleo knows.");
    }
  };

  // Follow the conversation; the opening hero stays at the top. Scrolls
  // only the message list (scrollIntoView would also move the page).
  useEffect(() => {
    if (msgs.length <= 1 && !loading) return;
    const log = bottomRef.current?.parentElement;
    if (log) log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
  }, [msgs, loading, live, memSuggestions.length]);

  useEffect(() => {
    if (user?.uid && msgs.length > 1) {
      try { localStorage.setItem(sessionKey(user.uid), serializeSession(msgs, chatDay.current)); } catch { /* private mode or full */ }
    }
  }, [msgs, user?.uid]);

  // ── Opening chips ────────────────────────────────────────────────
  // Picked from the time of day and what's coming up (see starters). The
  // time and defaults show at once; a bill due or a free evening joins when
  // the household has loaded.
  const [hour] = useState(() => new Date().getHours());
  const [home, setHome] = useState<{ bills?: { name: string; days: number }[]; eventsToday?: { time?: string }[] }>({});
  useEffect(() => {
    if (!user?.uid) return;
    const uid = user.uid;
    let on = true;
    Promise.all([
      withTimeout(loadData(uid, "bills"), 4000, null),
      withTimeout(loadUpcomingEvents(uid, 1), 4000, null),
    ]).then(([billsDoc, events]) => {
      if (!on) return;
      setHome({
        ...(billsDoc ? { bills: billsToMention(((billsDoc.bills as Bill[]) || []).filter(b => b && b.name), uid) } : {}),
        ...(events ? { eventsToday: events.map(e => ({ time: e.time })) } : {}),
      });
    }).catch(() => { /* the defaults are already showing */ });
    return () => { on = false; };
  }, [user?.uid]);
  const starters = useMemo(() => pickStarters({
    hour,
    bills: home.bills,
    eventsToday: home.eventsToday,
    birthdays: birthdaysToMention(familyMembers || []),
    trip: householdSnapshot?.upcomingTrip,
    stress: householdSnapshot?.householdStressLevel,
  }), [hour, home, familyMembers, householdSnapshot]);

  // ── Voice ────────────────────────────────────────────────────────
  // The phone's own speech recognition in the app, the browser's on the web;
  // the mic is hidden where there is neither (see voice).
  const [voice, setVoice] = useState<VoiceKind>(initialVoiceKind);
  const voiceSession = useRef<VoiceSession | null>(null);
  const sendRef = useRef<(text?: string) => void>(() => {});
  useEffect(() => {
    let on = true;
    detectVoice().then(k => { if (on) setVoice(k); }).catch(() => {});
    // Leaving the screen mid-sentence sends nothing.
    return () => { on = false; voiceSession.current?.cancel(); };
  }, []);

  const toggleVoice = async () => {
    if (recording) { voiceSession.current?.stop(); return; }
    voiceSession.current = await startListening(voice, {
      onStart:   () => setRecording(true),
      onPartial: (text) => setInput(text),
      onEnd:     () => setRecording(false),
      onFinal:   (text) => { setInput(""); sendRef.current(text); },
      onError:   (problem) => { setRecording(false); toast.error(voiceProblemLine(problem, voice)); },
    });
  };

  const saveFeedback = async (index: number, type: "up"|"down", content: string) => {
    setFeedback(p => ({ ...p, [index]: type }));
    if (!user?.uid) return;
    try {
      const existing = await loadData(user.uid, "cleo_feedback");
      const items = (existing?.items as Record<string, unknown>[]) || [];
      // Runs on a thumbs tap, not during render.
      // eslint-disable-next-line react-hooks/purity
      items.unshift({ type, content: content.slice(0, 200), timestamp: Date.now() });
      await saveData(user.uid, "cleo_feedback", { items: items.slice(0, 50) });
    } catch (e) { console.warn("[Cleo] session save failed:", e); }
  };

  // A run still waiting on her (a choice not yet tapped, a card not yet
  // answered) continues with her next message instead of starting over.
  const openRunId = (): string | undefined => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const a = msgs[i].agent;
      if (!a) continue;
      const waiting = (a.choices && !a.choices.chosenId) || a.proposals.some(p => p.state === "pending" || p.state === "failed");
      return waiting ? a.runId : undefined;
    }
    return undefined;
  };

  const updateAgent = (index: number, next: AgentTurnExtras) =>
    setMsgs(p => p.map((m, i) => (i === index ? { ...m, agent: next } : m)));

  // A photo she shows Cleo (a school flyer, a letter). Shrunk on the phone
  // to keep the upload small; sent once with the next message.
  const [photo, setPhoto] = useState<{ url: string; data: string; mediaType: string } | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const pickPhoto = async (file?: File | null) => {
    if (!file || !file.type.startsWith("image/")) return;
    try { setPhoto(await shrinkPhoto(file)); } catch { toast.error("Couldn't read that photo."); }
  };
  // "File it": hand the photo to the Fridge Door, where Cleo works out what
  // it is, offers to file it and keeps the photo with whatever it becomes.
  const filePhoto = () => {
    if (!photo) return;
    trackEvent("cleo_photo_filed");
    openFridge({ photo: photo.url, source: "cleo" });
    setPhoto(null);
  };

  // One turn with Cleo. While it runs, `live` shows her steps and the words
  // as they arrive; the finished reply (or a line saying it didn't arrive)
  // is added to the chat only at the end.
  const runTurn = async (t: Turn) => {
    if (!user?.uid) return;
    const uid = user.uid;
    setLoading(true);
    setLive({ text: "", steps: [] });
    let steps: ChatStep[] = [];

    // Add Cleo's line to the chat. If she left the tab while Cleo was still
    // working, the screen is gone, so the chat is saved directly and the
    // reply is there when she comes back.
    const keep = (line: Msg) => {
      setMsgs(p => [...p, line]);
      if (mounted.current) return;
      try { localStorage.setItem(sessionKey(uid), serializeSession([...t.prior, t.userMsg, line], chatDay.current)); } catch { /* private mode or full */ }
    };

    // The reply didn't arrive: say so in Cleo's voice, with Try again when
    // sending it again can help.
    const failed = (code?: string) => {
      steps = settleSteps(steps);
      const kind = errorKind(code, { online: typeof navigator === "undefined" || navigator.onLine !== false, changed: changedSomething(steps) });
      const { text, canRetry } = errorLine(kind);
      trackEvent("cleo_reply_failed", { kind });
      const errMsg: Msg = {
        role: "assistant", content: text,
        ...(steps.length ? { steps } : {}),
        error: {
          code: code || "error",
          ...(canRetry ? { retry: { text: t.msg, ...(t.modelText ? { modelText: t.modelText } : {}), ...(t.runId ? { runId: t.runId } : {}), ...(t.image ? { hadPhoto: true } : {}) } } : {}),
        },
      };
      keep(errMsg);
    };

    try {
      // The orchestrator builds the prompt and context, routes the model and
      // writes memories back; this screen sends the turn and shows the result.
      const streaming = FLAGS.CLEO_STREAMING;
      let buf = "";
      const r = await askCleoTurn(uid, (profile || {}) as Record<string, unknown>, t.modelText || t.msg, historyFor(t.prior), {
        runId: t.runId,
        images: t.image ? [t.image] : undefined,
        onStep: (ev) => {
          steps = applyStep(steps, ev);
          const now = steps;
          setLive(l => (l ? { ...l, steps: now } : l));
        },
        // Never show raw TASKS_JSON while the words flow in.
        ...(streaming ? { onToken: (tok: string) => { buf += tok; const text = buf.split("TASKS_JSON:")[0]; setLive(l => (l ? { ...l, text } : l)); } } : {}),
      });
      steps = settleSteps(steps);

      if (r.error) { failed(r.error); return; }
      const cleoText = r.text || buf;
      if (!cleoText.trim()) { failed("empty_response"); return; }
      const agent = r.agent;

      // ── Parse task extraction ────────────────────────────────────
      // Strip TASKS_JSON whatever this screen guessed the intent was (the
      // orchestrator classifies on its own, so the two can disagree).
      let responseText = cleoText;
      let extracted: ExtractedTask[] = [];
      if (cleoText.includes("TASKS_JSON:")) {
        const parts = cleoText.split("TASKS_JSON:");
        responseText = parts[0].trim();
        try {
          const rawTasks = JSON.parse(parts[1].trim());
          extracted = (rawTasks as Omit<ExtractedTask, "id">[]).map(x => ({ ...x, id: crypto.randomUUID() }));
        } catch (e) { console.warn("[Cleo] task list in the reply couldn't be read:", e); }
      }

      const assistantMsg: Msg = {
        role: "assistant",
        type: extracted.length > 0 ? "task-suggestion" : "text",
        content: extracted.length > 0
          ? `${responseText}\n\nI found ${extracted.length} task${extracted.length>1?"s":""} in that:\n${extracted.map((x,i)=>`${i+1}. ${x.title}${x.dueDate?` (by ${x.dueDate})`:""}${x.category?` · ${x.category}`:""}`).join("\n")}\n\nShall I add ${extracted.length>1?"these":"this"} to your plan?`
          : responseText,
        tasks: extracted.length > 0 ? extracted : undefined,
        ...(agent ? { agent } : {}),
        ...(steps.length ? { steps } : {}),
      };
      if (isBlank(assistantMsg)) { failed("empty_response"); return; }

      keep(assistantMsg);
      if (extracted.length > 0) setPendingTasks(extracted);

      // Memory writeback happens in the orchestrator (V2 governance). This
      // only tells the rest of the app the exchange happened; it never holds
      // up or breaks the reply.
      bus.publish("cleo.conversation.ended", { messages: [...t.prior, t.userMsg, assistantMsg] }, { userId: uid, source: "cleo" })
        .catch((e: unknown) => console.warn("[Cleo] post-message hook failed:", e));
    } catch {
      failed();
    } finally {
      setLive(null);
      setLoading(false);
    }
  };

  const send = async (text?: string, opts: { modelText?: string; runId?: string } = {}) => {
    const typed = (text || input).trim();
    const sending = text ? null : photo;   // a tapped choice never carries the photo
    const msg = typed || (sending ? "Here's a photo. Add anything with a date to my calendar." : "");
    if (!msg || loading || !user?.uid) return;
    if (sending) setPhoto(null);

    const userMsg: Msg = { role: "user", content: sending ? `📷 ${msg}` : msg };
    setMsgs(p => [...p, userMsg]);
    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";

    // ── Crisis check: helplines instead of the AI (core/crisis.ts) ──
    const crisisText = crisisReply(msg);
    if (crisisText) {
      setMsgs(p => [...p, { role: "assistant", type: "crisis", content: crisisText }]);
      trackEvent("cleo_crisis_detected");
      bus.publish("cleo.crisis.detected", { message: msg }, { userId: user.uid, source: "cleo" }).catch(() => {});
      return;
    }

    const image = sending ? { mediaType: sending.mediaType, data: sending.data } : null;
    setLastPhoto(image);
    await runTurn({ msg, modelText: opts.modelText, runId: opts.runId || openRunId(), image, prior: msgs, userMsg });
  };
  useEffect(() => { sendRef.current = (text) => { void send(text); }; });

  // Try again: the line that said it failed goes, and the same message is
  // sent once more (her bubble stays where it is).
  const retry = async (index: number) => {
    const again = msgs[index]?.error?.retry;
    if (!again || loading || index !== msgs.length - 1) return;
    const kept = msgs.slice(0, index);
    const hers = kept[kept.length - 1];
    const lastIsHers = hers?.role === "user";
    setMsgs(kept);
    trackEvent("cleo_reply_retried");
    await runTurn({
      msg: again.text, modelText: again.modelText, runId: again.runId,
      image: again.hadPhoto ? lastPhoto : null,
      prior: lastIsHers ? kept.slice(0, -1) : kept,
      userMsg: lastIsHers ? hers : { role: "user", content: again.text },
    });
  };

  const confirmTasks = async () => {
    if (!pendingTasks.length || !user?.uid) return;
    const newTasks = pendingTasks.map(t => ({
      id: t.id, title: t.title, category: t.category,
      status: "pending", priority: "must", source: "cleo",
      energyRequired: "medium", userConfirmed: true,
      ...(t.dueDate ? { dueDate: t.dueDate } : {}), createdAt: Date.now(),
    }));
    const { createItem } = await import("../../core/householdItems");
    await Promise.all(newTasks.map(t => createItem(user.uid!, "tasks", t)));
    for (const task of newTasks) {
      await bus.publish("plan.task.created", task, { userId: user.uid, source: "cleo" });
    }
    setPendingTasks([]);
    toast.success(`${newTasks.length} task${newTasks.length>1?"s":""} added to your plan`);
    setMsgs(p => [...p, { role:"assistant", content:`Done! I've added ${newTasks.length > 1 ? "all of them" : "it"} to your plan. You'll find ${newTasks.length > 1 ? "them" : "it"} in the Plan tab.` }]);
  };

  const dismissTasks = () => {
    setPendingTasks([]);
    setMsgs(p => [...p, { role:"assistant", content:"No worries. I'll keep this in mind though." }]);
  };

  // The opening: Cleo's greeting as a hero until the conversation starts.
  const opening = msgs.length <= 1 && !loading && msgs.every(m => m.role === "assistant");
  const openingText = msgs[0]?.content || `Good ${getTimeOfDay()}, ${name}.\n\nWhat's on your mind today?`;
  const [openLine, ...openRest] = openingText.split("\n").filter(l => l.trim());
  const newChat = () => {
    setMsgs([]); setMemSuggestions([]); setLastPhoto(null);
    chatDay.current = todayLocal();
    try { localStorage.removeItem(sessionKey(user?.uid || "")); } catch { /* private mode */ }
  };

  return (
    <div style={{ display:"flex", flexDirection:"column", height:"calc(100svh - 152px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))", animation:"fadeUp .3s ease both" }}>

      {/* Header */}
      <header style={{ display:"flex", alignItems:"center", gap:12, marginBottom:14, flexShrink:0 }}>
        <CleoMark size={40} />
        <div style={{ flex:1, minWidth:0 }}>
          <h1 style={{ fontFamily:F.display, fontSize:rem(26), fontWeight:500, letterSpacing:"-0.015em", color:T.text, margin:0, lineHeight:1.1 }}>Cleo</h1>
          <p style={{ fontFamily:F.sans, fontSize:rem(13), color:T.text2, margin:"2px 0 0" }}>
            {householdCtxStr ? "Knows your household" : "Your assistant"}
          </p>
        </div>
        <button onClick={() => openFridge()} aria-label="Fridge Door: your photos of family paper"
          style={{ display:"inline-flex", alignItems:"center", gap:6, minHeight:40, padding: opening ? "0 14px" : "0 11px", borderRadius:99, border:`1px solid ${T.glass}`, background:T.frost, backdropFilter:"blur(16px)", WebkitBackdropFilter:"blur(16px)", fontFamily:F.sans, fontSize:rem(14), fontWeight:600, color:T.text, cursor:"pointer", touchAction:"manipulation", boxShadow:SHADOWS.sm, flexShrink:0 }}>
          <Refrigerator size={16} strokeWidth={1.9} aria-hidden="true" />{opening && " Fridge Door"}
        </button>
        {!opening && (
          <button onClick={newChat}
            style={{ display:"inline-flex", alignItems:"center", gap:6, minHeight:40, padding:"0 14px", borderRadius:99, border:`1px solid ${T.glass}`, background:T.frost, backdropFilter:"blur(16px)", WebkitBackdropFilter:"blur(16px)", fontFamily:F.sans, fontSize:rem(14), fontWeight:600, color:T.text, cursor:"pointer", touchAction:"manipulation", boxShadow:SHADOWS.sm }}>
            <SquarePen size={16} strokeWidth={1.9} aria-hidden="true" /> New chat
          </button>
        )}
      </header>

      {/* Messages */}
      <div role="log" aria-live="polite" style={{ flex:1, overflowY:"auto", WebkitOverflowScrolling:"touch" as never, padding:"2px 2px 0" }}>
        {opening ? (
          <GlowCard tint="cleo" reveal={false} style={{ padding:"24px 20px 20px" }}>
            <CleoMark size={56} />
            <Headline size={27} style={{ marginTop:16 }}>{openLine}</Headline>
            {openRest.map((l, i) => <Detail key={i} style={{ fontSize:TYPE.body, marginTop:8 }}>{l}</Detail>)}
            <p style={{ fontFamily:F.sans, fontSize:TYPE.support, fontWeight:600, color:ATMOS_TEXT2, margin:"20px 0 10px" }}>Try asking</p>
            <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
              {starters.map(({ id, text, icon })=>{
                const Icon = STARTER_ICONS[icon];
                return (
                <button key={id} onClick={()=>{ trackEvent("cleo_starter_tapped", { id }); send(text); }}
                  style={{ display:"inline-flex", alignItems:"center", gap:8, padding:"8px 14px", borderRadius:99, border:`1px solid ${T.glass}`, background:T.glassStrong, fontFamily:F.sans, fontSize:rem(14), fontWeight:600, color:T.text, cursor:"pointer", touchAction:"manipulation", minHeight:44, textAlign:"left" }}>
                  <Icon size={16} color={ATMOS.cleo.ink} strokeWidth={1.9} aria-hidden="true" style={{ flexShrink:0 }} />{text}
                </button>
                );
              })}
            </div>
          </GlowCard>
        ) : msgs.map((m,i)=>{
          // Nothing to show (an old save could hold an empty reply): draw nothing.
          if (isBlank(m)) return null;
          const mine = m.role==="user";
          const crisis = m.type==="crisis";
          const last = i === msgs.length-1;
          // Cleo's mark sits beside the first of her messages in a row.
          const firstOfRun = !mine && (i === 0 || msgs[i-1].role !== "assistant");
          const again = m.error?.retry;
          // A photo is only held while the app stays open; without it, she sends it again herself.
          const canRetry = !!again && last && !loading && (!again.hadPhoto || !!lastPhoto);
          return (
          <div key={i} style={{ display:"flex", justifyContent:mine?"flex-end":"flex-start", alignItems:"flex-end", gap:8, marginBottom:12 }}>
            {!mine && <span style={{ width:28, flexShrink:0, alignSelf:"flex-start", marginTop:2 }}>{firstOfRun && <CleoMark size={28} />}</span>}
            <div style={{ maxWidth:"84%", minWidth:0, display:"flex", flexDirection:"column", gap:6, alignItems:mine?"flex-end":"flex-start" }}>
              {m.steps && m.steps.length > 0 && <CleoSteps steps={m.steps} />}

              {m.content.trim() && <Bubble text={m.content} mine={mine} crisis={crisis} />}

              {canRetry && (
                <button onClick={()=>retry(i)}
                  style={{ display:"inline-flex", alignItems:"center", gap:8, minHeight:44, padding:"0 16px", borderRadius:99, border:`1px solid ${T.glass}`, background:T.glassStrong, fontFamily:F.sans, fontSize:rem(14), fontWeight:700, color:T.action, cursor:"pointer", touchAction:"manipulation", boxShadow:SHADOWS.sm }}>
                  <RotateCw size={15} strokeWidth={2.2} aria-hidden="true" /> Try again
                </button>
              )}
              {again?.hadPhoto && last && !loading && !lastPhoto && (
                <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:0 }}>Send the photo again when you're ready.</p>
              )}

              {m.agent && user?.uid && (
                <CleoAgentCards uid={user.uid} extras={m.agent} disabled={loading}
                  onChange={next => updateAgent(i, next)}
                  onChoose={(o, runId) => send(o.label, {
                    runId,
                    modelText: o.placeId
                      ? `I'll take ${o.label}${o.detail ? ` (${o.detail})` : ""}. placeId: ${o.placeId}`
                      : `I'll take: ${o.label}`,
                  })} />
              )}

              {m.saved?.map((text, k) => (
                <button key={k} onClick={()=>useStore.getState().setActiveTab("memory")}
                  aria-label={`Saved: ${text}. Open What Cleo knows`} style={chip}>
                  <SparkleIcon size={13} color={ATMOS.cleo.ink} filled />
                  <span style={{ overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", minWidth:0 }}>Saved: {text}</span>
                </button>
              ))}

              {m.role==="assistant" && !crisis && !m.error && i < msgs.length-1 && (
                <div style={{ display:"flex", gap:4 }}>
                  {(["up","down"] as const).map(kind=>{
                    const on = feedback[i]===kind;
                    const Icon = kind==="up" ? ThumbsUp : ThumbsDown;
                    return (
                      <button key={kind} onClick={()=>saveFeedback(i,kind,m.content)} aria-pressed={on}
                        style={{ display:"inline-flex", alignItems:"center", gap:5, background:on?T.cleoBg:"none", border:"none", borderRadius:99, padding:"4px 10px", minHeight:32, fontFamily:F.sans, fontSize:rem(12), fontWeight:600, color:on?T.action:T.text2, cursor:"pointer" }}>
                        <Icon size={13} strokeWidth={2} aria-hidden="true" />{kind==="up" ? "Helpful" : "Not helpful"}
                      </button>
                    );
                  })}
                </div>
              )}

              {m.type==="task-suggestion" && m.tasks && pendingTasks.length>0 && i===msgs.length-1 && (
                <div style={{ alignSelf:"stretch" }}>
                  <CleoActionCard state="waiting"
                    title={`Add ${pendingTasks.length > 1 ? `these ${pendingTasks.length} tasks` : "this task"} to Plan?`}
                    confirmLabel={pendingTasks.length > 1 ? "Add all" : "Add it"}
                    onConfirm={confirmTasks} onDecline={dismissTasks} />
                </div>
              )}
            </div>
          </div>
          );
        })}

        {!loading && <MemorySuggestionCard suggestions={memSuggestions} onAnswer={answerMemory} />}

        {/* While Cleo works: her steps, then her words as they arrive. Until
            there are words, three quiet dots; never an empty bubble. */}
        {loading && (
          <div style={{ display:"flex", alignItems:"flex-start", gap:8, marginBottom:12 }}>
            <span style={{ width:28, flexShrink:0, marginTop:2 }}>
              {(msgs.length === 0 || msgs[msgs.length-1].role !== "assistant") && <CleoMark size={28} />}
            </span>
            <div style={{ maxWidth:"84%", minWidth:0, display:"flex", flexDirection:"column", gap:6, alignItems:"flex-start" }}>
              {live && live.steps.length > 0 && <CleoSteps steps={live.steps} live />}
              {live && live.text.trim()
                ? <Bubble text={live.text} />
                : (
                  <div role="status" aria-label={live && live.steps.length ? "Cleo is working on it" : "Cleo is thinking"}
                    style={{ background:T.surface, border:`1px solid ${T.hairline}`, borderRadius:"8px 22px 22px 22px", padding:"14px 18px", boxShadow:SHADOWS.sm }}>
                    <div style={{ display:"flex", gap:6 }}>
                      {[0,1,2].map(i=><div key={i} style={{ width:8, height:8, borderRadius:"50%", background:ATMOS.cleo.chart, opacity:0.75, animation:`breathe 1.4s ease-in-out ${i*0.22}s infinite` }}/>)}
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}

        <div ref={bottomRef}/>
      </div>

      {/* Input */}
      <div style={{ paddingTop:10, flexShrink:0 }}>
        {photo && (
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
            <img src={photo.url} alt="Photo to send to Cleo" style={{ width:56, height:56, objectFit:"cover", borderRadius:12, border:`1px solid ${T.divider}` }} />
            <span style={{ fontFamily:F.sans, fontSize:rem(14), color:T.text2, flex:1, minWidth:0 }}>Send it with a note, or let Cleo file it.</span>
            <button onClick={filePhoto} disabled={loading} aria-label="File it: Cleo works out what it is and keeps the photo"
              style={{ minHeight:44, padding:"0 14px", borderRadius:22, background:T.cleoBg, border:`1px solid ${T.glass}`, cursor:"pointer", color:T.action, fontFamily:F.sans, fontSize:rem(14), fontWeight:700, flexShrink:0, touchAction:"manipulation" }}>File it</button>
            <button onClick={()=>setPhoto(null)} aria-label="Remove photo"
              style={{ minWidth:44, height:44, borderRadius:22, background:"transparent", border:"none", cursor:"pointer", color:T.text2, fontFamily:F.sans, fontSize:rem(14) }}>Remove</button>
          </div>
        )}
        <input ref={photoInput} type="file" accept="image/*" hidden onChange={e=>{ pickPhoto(e.target.files?.[0]); e.target.value=""; }} />
        <div style={{ display:"flex", gap:6, alignItems:"flex-end", background:T.frost, backdropFilter:"blur(22px) saturate(170%)", WebkitBackdropFilter:"blur(22px) saturate(170%)", border:`1px solid ${T.glass}`, borderRadius:28, padding:6, boxShadow:`0 1px 0 ${T.glassStrong} inset, ${SHADOWS.md}` }}>
          <textarea
            ref={inputRef}
            value={input}
            onChange={e=>{ setInput(e.target.value); e.target.style.height="auto"; e.target.style.height=Math.min(e.target.scrollHeight,120)+"px"; }}
            onKeyDown={e=>{ if(e.key==="Enter"&&!e.shiftKey){ e.preventDefault(); send(); } }}
            placeholder={recording ? "Listening…" : "Message Cleo"}
            aria-label="Message Cleo"
            rows={1}
            disabled={loading}
            style={{ flex:1, background:"transparent", border:"none", padding:"10px 8px 10px 14px", fontFamily:F.sans, fontSize:rem(16), color:T.text, outline:"none", resize:"none", lineHeight:1.5, minHeight:44, WebkitOverflowScrolling:"touch" as never }}
          />
          <button onClick={()=>photoInput.current?.click()} disabled={loading} aria-label="Show Cleo a photo"
            style={{ width:44, height:44, borderRadius:22, background:"transparent", border:"none", cursor:"pointer", flexShrink:0, touchAction:"manipulation", display:"grid", placeItems:"center" }}>
            <CameraIcon size={22} color={T.text2} />
          </button>
          {voice !== "none" && (
            <button onClick={toggleVoice} disabled={loading} aria-label={recording ? "Stop listening" : "Speak to Cleo"} aria-pressed={recording}
              style={{ width:44, height:44, borderRadius:22, background:recording?T.dangerBg:"transparent", border:"none", cursor:"pointer", flexShrink:0, touchAction:"manipulation", display:"grid", placeItems:"center" }}>
              {recording ? <StopIcon size={20} color={T.danger} filled /> : <MicIcon size={22} color={T.text2} />}
            </button>
          )}
          <button onClick={()=>send()} disabled={(!input.trim()&&!photo)||loading} aria-label="Send"
            style={{ width:44, height:44, borderRadius:22, background:(input.trim()||photo)?`linear-gradient(160deg, ${T.action}, ${T.actionPress})`:T.divider, border:"none", cursor:(input.trim()||photo)?"pointer":"not-allowed", flexShrink:0, touchAction:"manipulation", display:"grid", placeItems:"center", boxShadow:(input.trim()||photo)?SHADOWS.gold:"none", transition:"background .2s" }}>
            {loading?<Spinner size={16} color={T.onAction}/>:<ArrowUpIcon size={20} color={(input.trim()||photo)?T.onAction:T.text2} strokeWidth={2.4}/>}
          </button>
        </div>
      </div>
    </div>
  );
}

// Longest side 1600px, JPEG: a phone photo of a flyer stays well under the
// server's attachment limit and is still easy to read.
async function shrinkPhoto(file: File): Promise<{ url: string; data: string; mediaType: string }> {
  const src = await new Promise<string>((ok, err) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = err; r.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.82);
  return { url, data: url.split(",")[1], mediaType: "image/jpeg" };
}
