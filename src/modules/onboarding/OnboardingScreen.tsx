import React, { useState, useEffect, useRef } from "react";
import { T, F, rem } from "../../config/theme";
import { useStore, type UserProfile } from "../../core/store";
import { saveData } from "../../core/firebase";
import { crisisReply } from "../../core/crisis";
import { Emoji } from "../../shared/components";
import { ArrowRight, Check } from "lucide-react";
import { parseKids, type ParsedKid } from "./parseKids";
import { isOnboarded } from "../../core/onboarding";
import { withTimeout } from "../../core/timeout";
import { pickFirstThings, type FirstThingOption, type Receipt } from "./firstThing";
import { recordFirstThing, type FirstThingResult } from "./firstThingActions";
import { FirstThing } from "./FirstThingPanel";

const ONBOARDING_INTRO = `Hi, I'm Cleo, here to help run your household.\n\nI'm going to ask you a few quick questions so I can set up your household properly. The more you tell me, the more useful I'll be from day one.\n\nThis takes about 2 minutes.`;

// A Cleo message can carry the card for the thing she just did.
interface Msg { role: "cleo" | "user"; text: string; receipt?: Receipt; undone?: boolean; }

interface SetupData {
  name?: string;
  income?: number;
  kids?: string;
  goal?: string;
  debt?: number;
  challenge?: string;
}

// Money questions (income, goal, debt) were removed in the Oct 2026 Bills
// redesign: the Bills screen runs its own tap-only setup on first open.
type SetupStep = "intro" | "name" | "kids" | "kidDates" | "challenge" | "done";

const NORA_QUESTIONS: Record<SetupStep, (data: SetupData) => string> = {
  intro:     () => "",
  name:      () => "First things first: what's your name?",
  kids:      (d) => `Lovely to meet you, ${d.name}.\n\nDo you have children? If yes, tell me their names, and their ages if you like, so I can make this feel like your family. If not, just say 'no kids'.`,
  kidDates:  () => "Lovely. Want to add their birthdays? I'll keep their ages up to date and remember to celebrate them. Totally optional, tap Continue to skip.",
  challenge: () => "Almost done.\n\nWhat's the biggest thing weighing on you right now? The thing that takes up most of your mental energy.",
  done:      (d) => `${d.name}, I have everything I need.\n\nI'm going to set up your household now. From today, I'll help you keep on top of your bills, your schedule, your family, and anything else life throws at you.\n\nLet's go.`,
};

// Said instead of the "done" line when Cleo is about to offer the first thing.
const FIRST_THING_INTRO = (name?: string) => `${name ? `${name}, ` : ""}I have everything I need.\n\nBefore we go in, let me take one thing off your plate right now. Which would help most?`;

const STEP_ORDER: SetupStep[] = ["name", "kids", "kidDates", "challenge", "done"];

export function CleoSetupScreen({ onComplete }: { onComplete?: () => void }) {
  const { user, setProfile } = useStore();
  // Only a first run ends with Cleo doing something. Anyone who already has
  // a profile (or re-runs setup from Settings) goes straight in, as before.
  const [firstRun] = useState(() => {
    const p = useStore.getState().profile as (UserProfile & { firstThing?: unknown }) | null | undefined;
    return !isOnboarded(p) && !p?.firstThing;
  });
  const [offers, setOffers] = useState<FirstThingOption[] | null>(null);
  const [result, setResult] = useState<FirstThingResult | null>(null);
  const [round, setRound] = useState(0);
  const [msgs, setMsgs] = useState<Msg[]>(() => [{ role: "cleo", text: ONBOARDING_INTRO }]);
  const [input, setInput] = useState("");
  const [step, setStep] = useState<SetupStep>("name");
  const [data, setData] = useState<SetupData>({});
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  // Parsed kids held between the "kids" text step and the "kidDates" picker step.
  const [kidsList, setKidsList] = useState<ParsedKid[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Escape hatch — never trap a user in the questions. Writes a flag so the
  // gate doesn't re-prompt on the next sign-in; the contextual setup on Home
  // is the backup path.
  const skip = async () => {
    if (user?.uid) {
      try { await saveData(user.uid, "profile", { onboardingSkipped: true }); } catch { /* non-fatal */ }
    }
    if (onComplete) onComplete();
  };

  // Opening message
  // The first question follows the intro after a short pause. The timer is
  // cleared on unmount so it can't add the question twice.
  useEffect(() => {
    const t = setTimeout(() => {
      setMsgs(prev => [...prev, { role: "cleo", text: NORA_QUESTIONS.name(data) }]);
      inputRef.current?.focus();
    }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once, when onboarding opens.
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, offers, round]);

  // Advance from the birthday-picker step to the last question.
  const finishKidDates = () => {
    setStep("challenge");
    setTimeout(() => {
      setMsgs(prev => [...prev, { role: "cleo", text: NORA_QUESTIONS.challenge(data) }]);
      inputRef.current?.focus();
    }, 300);
  };

  const send = async () => {
    if (!input.trim() || loading || done) return;
    const userMsg = input.trim();
    setInput("");

    // Add user message
    setMsgs(prev => [...prev, { role: "user", text: userMsg }]);

    // Distress language gets helplines, not the next setup question. The
    // answer isn't saved; setup carries on whenever she's ready.
    const crisisText = crisisReply(userMsg);
    if (crisisText) {
      setMsgs(prev => [...prev, { role: "cleo", text: crisisText.replace(/\*\*/g, "") }]);
      return;
    }

    // Process answer
    const newData = { ...data };
    let nextStep: SetupStep;

    if (step === "name") {
      newData.name = userMsg.split(" ")[0]; // First name only
      nextStep = "kids";
    } else if (step === "kids") {
      newData.kids = userMsg;
      const parsed = parseKids(userMsg);
      setKidsList(parsed);
      // Offer the optional birthday picker only if we actually found kids.
      nextStep = parsed.length > 0 ? "kidDates" : "challenge";
    } else if (step === "challenge") {
      newData.challenge = userMsg;
      nextStep = "done";
    } else {
      return;
    }

    setData(newData);
    setStep(nextStep);

    // Show Cleo response after brief delay
    setTimeout(async () => {
      // Prefer the picker list (carries birthDate); fall back to re-parsing.
      const kids = kidsList.length ? kidsList : parseKids(newData.kids || "");
      const offer = nextStep === "done" && firstRun && !!user?.uid
        ? pickFirstThings({ kids, challenge: newData.challenge, online: navigator.onLine })
        : null;
      const cleoResponse = offer ? FIRST_THING_INTRO(newData.name) : NORA_QUESTIONS[nextStep](newData);
      setMsgs(prev => [...prev, { role: "cleo", text: cleoResponse }]);

      if (nextStep === "done") {
        setDone(true);
        setLoading(true);

        // Save everything
        try {
          const profile = {
            uid:           user?.uid || "",
            name:          newData.name || "",
            email:         user?.email || "",
            avatar:        "👩",
            city: "", role: "",
            kids,
            parents: [], inlaws: [],
            priorities: [],
            tripGoal: "", fitnessGoal: "",
            savingsGoal:   newData.goal || "",
            challenge:     newData.challenge || "",
            soloParent:    false,
            energyPattern: "morning" as const,
            diet:          "",
            onboardedAt:   Date.now(),
          };

          setProfile(profile as UserProfile);
          // She is onboarded from here on. The offer is a bonus she can leave.
          if (offer) setOffers(offer);
          if (user?.uid) {
            // Never wait forever: offline, the save is kept on the phone and
            // sent later, and setup still finishes.
            await withTimeout(saveData(user.uid, "profile", profile), 4000);
          }

          if (!offer) {
            // Enter app after showing done message
            setTimeout(() => {
              if (onComplete) onComplete();
            }, 2500);
          }
        } catch (e) {
          console.error("[Setup] failed:", e);
        }
        setLoading(false);
      }
    }, 600);
  };

  // ── The first thing (see firstThing.ts) ──────────────────────────
  const say = (role: "cleo" | "user", text: string) => setMsgs(prev => [...prev, { role, text }]);

  const firstThingDone = (r: FirstThingResult) => {
    setResult(r);
    setMsgs(prev => [...prev, { role: "cleo", text: r.receipt.say, receipt: r.receipt }]);
    if (user?.uid) void recordFirstThing(user.uid, r.kind);
  };

  const undoFirstThing = async () => {
    const r = result;
    if (!r) return;
    setResult(null);
    setMsgs(prev => [...prev.map(m => (m.receipt ? { ...m, undone: true } : m)), { role: "cleo", text: "No problem, I've taken that off again. Want me to do one of the others instead?" }]);
    setRound(n => n + 1);
    try { await r.undo(); } catch (e) { console.error("[Setup] undo failed:", e); }
    if (user?.uid) void recordFirstThing(user.uid, "skipped");
  };

  const leave = () => {
    if (user?.uid && !result) void recordFirstThing(user.uid, "skipped");
    if (onComplete) onComplete();
  };

  return (
    <div style={{ minHeight: "100svh", background: T.cream, display: "flex", flexDirection: "column" }}>
      {/* Header */}
      <div style={{ padding: "calc(52px + env(safe-area-inset-top, 0px)) 24px 16px", borderBottom: `1px solid ${T.linen}`, display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <p style={{ fontFamily: F.serif, letterSpacing: "-0.02em", fontWeight: 700, fontSize: rem(22), color: T.esp, margin: 0 }}>Meet Cleo</p>
          <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "4px 0 0" }}>Here to help run your household</p>
        </div>
        {!done && (
          <button onClick={skip} style={{ background: "none", border: "none", fontFamily: F.sans, fontSize: rem(12), color: T.taupe, cursor: "pointer", padding: "4px 0", textDecoration: "underline", flexShrink: 0 }}>
            Skip for now
          </button>
        )}
      </div>

      {/* Chat */}
      <div style={{ flex: 1, overflowY: "auto", padding: "20px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
        {msgs.map((msg, i) => (
          <React.Fragment key={i}>
          <div style={{ display: "flex", justifyContent: msg.role === "user" ? "flex-end" : "flex-start" }}>
            {msg.role === "cleo" && (
              <div style={{ width: 32, height: 32, borderRadius: "50%", background: T.esp, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginRight: 10, marginTop: 4 }}>
                <Emoji e="✦" size={15} color={T.onAction} />
              </div>
            )}
            <div style={{
              maxWidth: "78%",
              background: msg.role === "user" ? T.esp : T.surface,
              color: msg.role === "user" ? T.onAction : T.esp,
              borderRadius: msg.role === "user" ? "18px 18px 4px 18px" : "18px 18px 18px 4px",
              padding: "12px 16px",
              fontFamily: F.sans,
              fontSize: rem(14),
              lineHeight: 1.6,
              border: msg.role === "cleo" ? `1px solid ${T.linen}` : "none",
              whiteSpace: "pre-wrap",
            }}>
              {msg.text}
            </div>
          </div>
          {/* What she got: the thing itself, with a way to take it back. */}
          {msg.receipt && (
            <div style={{ marginLeft: 42, fontFamily: F.sans, color: T.esp, background: T.surface, border: `1px solid ${T.linen}`, borderRadius: 14, padding: "10px 12px", display: "flex", alignItems: "center", gap: 10, opacity: msg.undone ? 0.6 : 1 }}>
              <span style={{ width: 28, height: 28, borderRadius: "50%", background: msg.undone ? T.linen : T.sage, color: T.onAction, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <Check size={16} strokeWidth={2.4} aria-hidden="true" />
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontWeight: 600, fontSize: rem(14), lineHeight: 1.3, textDecoration: msg.undone ? "line-through" : "none" }}>{msg.receipt.title}</span>
                <span style={{ display: "block", fontSize: rem(12), color: T.taupe, lineHeight: 1.4, marginTop: 2 }}>{msg.undone ? "Removed" : msg.receipt.detail}</span>
              </span>
              {!msg.undone && result && (
                <button onClick={undoFirstThing} style={{ background: "none", border: `1.5px solid ${T.linen}`, borderRadius: 99, padding: "8px 14px", fontFamily: F.sans, fontSize: rem(13), fontWeight: 600, color: T.esp, cursor: "pointer", flexShrink: 0, minHeight: 36 }}>
                  Undo
                </button>
              )}
            </div>
          )}
          </React.Fragment>
        ))}

        {/* Progress indicator */}
        {!done && msgs.length > 1 && (
          <div style={{ display: "flex", gap: 4, justifyContent: "center", padding: "4px 0" }}>
            {STEP_ORDER.slice(0, -1).map((s, i) => (
              <div key={s} style={{ width: 6, height: 6, borderRadius: "50%", background: STEP_ORDER.indexOf(step) > i ? T.gold : T.linen, transition: "background .3s" }} />
            ))}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* The first thing Cleo does for her (first run only, always skippable) */}
      {offers && user?.uid && (
        <FirstThing key={round} uid={user.uid} options={offers} kids={kidsList} finished={!!result}
          onSay={say} onDone={firstThingDone} onLeave={leave} />
      )}

      {/* Birthday picker (optional structured step) */}
      {!done && step === "kidDates" && (
        <div style={{ padding: "12px 16px 32px", borderTop: `1px solid ${T.linen}`, background: T.cream }}>
          {kidsList.map((k, i) => (
            <div key={k.id} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
              <span style={{ flex: 1, fontFamily: F.sans, fontSize: rem(14), fontWeight: 600, color: T.esp }}>{k.name}</span>
              <input
                type="date"
                max={new Date().toISOString().split("T")[0]}
                value={k.birthDate || ""}
                onChange={e => setKidsList(list => list.map((x, j) => j === i ? { ...x, birthDate: e.target.value } : x))}
                style={{ background: T.surface, border: `1.5px solid ${T.linen}`, borderRadius: 12, padding: "10px 12px", fontFamily: F.sans, fontSize: rem(16), color: T.esp, outline: "none" }}
              />
            </div>
          ))}
          <button onClick={finishKidDates} style={{ width: "100%", marginTop: 8, padding: "13px", background: T.esp, border: "none", color: T.onAction, borderRadius: 14, fontFamily: F.sans, fontSize: rem(15), fontWeight: 600, cursor: "pointer", minHeight: 48 }}>
            Continue
          </button>
        </div>
      )}

      {/* Input */}
      {!done && step !== "kidDates" && (
        <div style={{ padding: "12px 16px 32px", borderTop: `1px solid ${T.linen}`, background: T.cream, display: "flex", gap: 10 }}>
          <input
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === "Enter" && send()}
            placeholder={
              step === "name" ? "Your first name..." :
              step === "kids" ? "e.g. Emma 8, Jake 5, or 'no kids'" :
              "What's weighing on you most..."
            }
            autoFocus
            style={{
              flex: 1, background: T.surface, border: `1.5px solid ${T.linen}`,
              borderRadius: 14, padding: "12px 16px", fontFamily: F.sans,
              fontSize: rem(16), color: T.esp, outline: "none",
            }}
          />
          <button onClick={send} disabled={!input.trim()} aria-label="Send"
            style={{
              width: 48, height: 48, borderRadius: 14,
              background: input.trim() ? T.esp : T.linen,
              border: "none", color: T.onAction, fontSize: rem(18), display: "inline-flex", alignItems: "center", justifyContent: "center",
              cursor: input.trim() ? "pointer" : "not-allowed", flexShrink: 0,
            }}>
            <ArrowRight size={20} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

// Default export wraps with store navigation
export function OnboardingScreen() {
  const { setScreen } = useStore();
  return <CleoSetupScreen onComplete={() => setScreen("app")} />;
}
