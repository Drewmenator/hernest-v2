// ─── The Fridge Door ─────────────────────────────────────────────────
// One place for the family's paper. Snap or pick a photo; Cleo works out
// what it is and offers to file it (calendar, Plan, Bills). Nothing is
// added until she taps, and everything that is added keeps its photo.
import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { CalendarDays, ListChecks, Receipt, ChevronRight, Images, X } from "lucide-react";
import { T, F, TYPE, S, R, SHADOWS, ATMOS } from "../../config/theme";
import { useStore } from "../../core/store";
import { PageTitle, GlowCard, Headline, Detail, Card, ListRow, Button, TextButton, SectionHeader, EmptyState, Spinner, CleoActionCard, Skeleton } from "../../shared/components";
import { CameraIcon } from "../../shared/components/Icons";
import { formatMoney } from "../../shared/utils/money";
import { openPlan } from "../../shared/utils/openPlan";
import type { AgentTurnExtras } from "../../core/cleo/types";
import { CleoAgentCards } from "../cleo/CleoAgentCards";
import { KIND_LABEL, type Capture, type CaptureResult, type CaptureSource, type BillDraft } from "./captureTypes";
import { becameLine, kindLine } from "./captureRouting";
import { shrinkFile, shrinkDataUrl, type ShrunkPhoto } from "./captureImage";
import { subscribeCaptures, getCapture, patchCapture, photoUrl, removeCapture } from "./captureStore";
import { beginCapture, readAndFile, syncResults, cardsFor } from "./captureFlow";
import { takeFridgeIntent, onFridgeIntent, openBillDraft, intentPhotos } from "./openFridge";

// What this screen knows about a capture beyond its saved record: the
// photo just taken, and how the reading went.
interface Session {
  url?: string;
  photo?: ShrunkPhoto;
  busy?: boolean;
  extras?: AgentTurnExtras | null;
  needsReconnect?: boolean;
  error?: string;
}

function dayLabel(ms: number, now = new Date()): string {
  const d = new Date(ms);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

function errorText(code?: string): string {
  if (code === "daily_limit_reached") return "Cleo has done a lot for your family today. She'll be ready again tomorrow.";
  if (code === "burst_limit_reached") return "Give Cleo a minute, then try again.";
  if (code === "network_error" || code === "timeout") return "Cleo couldn't be reached. Check your connection and try again.";
  if (code === "unauthenticated") return "Please sign in again.";
  return "Cleo couldn't read this one. A flatter, brighter photo usually helps.";
}

function billLine(b: BillDraft): string {
  const due = b.dueDate
    ? `due ${new Date(`${b.dueDate}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
    : b.dueDay ? `due on day ${b.dueDay} each month` : "";
  return [b.amount ? formatMoney(b.amount) : "", due].filter(Boolean).join(", ");
}

export function FridgeDoorScreen() {
  const uid = useStore(s => s.user?.uid);
  const [saved, setSaved] = useState<Capture[]>([]);
  const [loaded, setLoaded] = useState(false);
  // Captures made or changed on this screen, shown at once (the live list
  // catches up a moment later).
  const [local, setLocal] = useState<Record<string, Capture>>({});
  const [gone, setGone] = useState<Record<string, true>>({});
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);

  const upsert = (c: Capture) => setLocal(l => ({ ...l, [c.id]: c }));
  const setSession = (id: string, patch: Session) => setSessions(s => ({ ...s, [id]: { ...s[id], ...patch } }));

  useEffect(() => {
    if (!uid) return;
    // No answer (offline on first open, or not allowed yet): show what this
    // phone has rather than a skeleton forever.
    const t = setTimeout(() => setLoaded(true), 5000);
    const stop = subscribeCaptures(uid, list => { setSaved(list); setLoaded(true); }, () => setLoaded(true));
    return () => { clearTimeout(t); stop(); };
  }, [uid]);

  const captures = useMemo(() => {
    const ids = new Set(saved.map(c => c.id));
    const mine = Object.values(local).filter(c => !ids.has(c.id));
    return [...mine, ...saved.map(c => local[c.id] || c)]
      .filter(c => !gone[c.id])
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [saved, local, gone]);

  const read = async (capture: Capture, photo: ShrunkPhoto) => {
    if (!uid) return;
    setSession(capture.id, { busy: true, error: undefined });
    const f = await readAndFile(uid, capture, photo);
    upsert(f.capture);
    setSession(capture.id, { busy: false, extras: f.extras, needsReconnect: f.needsReconnect, error: f.error });
  };

  const start = async (src: File | string, source: CaptureSource) => {
    if (!uid) return;
    if (typeof src !== "string" && !src.type.startsWith("image/")) { toast.error("That isn't a photo. Take one or pick one from your photos."); return; }
    let photo: ShrunkPhoto;
    try { photo = typeof src === "string" ? await shrinkDataUrl(src) : await shrinkFile(src); }
    catch { toast.error("Couldn't open that photo. Try another one."); return; }
    const capture = beginCapture(uid, photo, source);
    upsert(capture);
    setSession(capture.id, { url: photo.url, photo, busy: true });
    setMissing(null);
    setOpenId(capture.id);
    await read(capture, photo);
  };
  // Several photos at once (Share > HerNest): every one goes on the door
  // straight away, then Cleo reads them one after another.
  const startMany = async (srcs: string[], source: CaptureSource) => {
    if (!uid) return;
    if (srcs.length === 1) return start(srcs[0], source);
    const begun: { capture: Capture; photo: ShrunkPhoto }[] = [];
    for (const src of srcs) {
      try {
        const photo = await shrinkDataUrl(src);
        const capture = beginCapture(uid, photo, source);
        upsert(capture);
        setSession(capture.id, { url: photo.url, photo, busy: true });
        begun.push({ capture, photo });
      } catch { /* counted below */ }
    }
    if (begun.length < srcs.length) toast.error(begun.length === 0 ? "Couldn't open those photos. Try again from your photos." : "One of those photos couldn't be opened. The rest are here.");
    setMissing(null);
    setOpenId(null);
    for (const b of begun) await read(b.capture, b.photo);
  };
  const startRef = useRef(startMany);
  useEffect(() => { startRef.current = startMany; });

  // Opened with something to do: a photo from Cleo's camera button, photos
  // from the share sheet, a "From a photo" link, or the iPhone quick action
  // (which lands on the list, camera button first).
  useEffect(() => {
    const handle = () => {
      const i = takeFridgeIntent();
      if (!i) return;
      setMissing(null);
      if (i.captureId) setOpenId(i.captureId);
      else if (intentPhotos(i).length > 0) void startRef.current(intentPhotos(i), i.source || "cleo");
      else setOpenId(null);
    };
    handle();
    return onFridgeIntent(handle);
  }, []);

  // A "From a photo" link to a capture older than the recent list.
  const open = openId ? captures.find(c => c.id === openId) : undefined;
  useEffect(() => {
    if (!uid || !openId || open || !loaded) return;
    let on = true;
    getCapture(uid, openId).then(c => {
      if (!on) return;
      if (c) setLocal(l => ({ ...l, [c.id]: c })); else setMissing(openId);
    });
    return () => { on = false; };
  }, [uid, openId, open, loaded]);

  if (!uid) return null;

  if (openId) {
    if (open) {
      const session = sessions[open.id];
      return (
        <CaptureDetail key={`${open.id}:${session?.busy ? "reading" : "ready"}`} uid={uid} capture={open} session={session}
          onChange={upsert}
          onRetry={session?.photo ? () => void read(open, session.photo!) : undefined}
          onBack={() => setOpenId(null)}
          onRemoved={() => { setGone(g => ({ ...g, [open.id]: true })); setOpenId(null); }} />
      );
    }
    return (
      <div>
        <PageTitle eyebrow="Fridge Door" title={missing ? "Photo not here" : "One moment"} right={<TextButton onClick={() => setOpenId(null)}>All photos</TextButton>} />
        {missing
          ? <EmptyState icon={<Images size={26} aria-hidden="true" />} title="This photo was taken down" body="It's no longer on the Fridge Door. Anything it added is still where it was." actionLabel="See the Fridge Door" onAction={() => setOpenId(null)} />
          : <Skeleton height={260} radius={24} />}
      </div>
    );
  }

  return (
    <div style={{ animation: "fadeUp .3s ease both" }}>
      <PageTitle title="Fridge Door" subtitle="Snap any family paper. Cleo files it." />
      <SnapCard onPick={(file, source) => void start(file, source)} />

      <SectionHeader title="Recent" />
      {!loaded ? (
        <Skeleton height={140} radius={18} />
      ) : captures.length === 0 ? (
        <EmptyState icon={<Images size={26} aria-hidden="true" />} title="Nothing on the fridge yet"
          body="Your photos show up here with what each one became, so you can always find the original." />
      ) : (
        <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
          {captures.map((c, i) => (
            <ListRow key={c.id} divider={i > 0} onClick={() => { setMissing(null); setOpenId(c.id); }}
              ariaLabel={`${c.title}. ${becameLine(c)}. ${dayLabel(c.createdAt)}`}
              leading={<Thumb src={c.thumb} size={52} />}
              title={c.title}
              detail={`${becameLine(c)} · ${dayLabel(c.createdAt)}`}
              trailing={<ChevronRight size={18} color={T.text2} aria-hidden="true" />} />
          ))}
        </Card>
      )}
      <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: `${S.md}px 4px 0`, lineHeight: 1.5 }}>
        Everyone in your household can see these photos.
      </p>
    </div>
  );
}

function Thumb({ src, size }: { src: string; size: number }) {
  const box: React.CSSProperties = { width: size, height: size, borderRadius: 12, flexShrink: 0, border: `1px solid ${T.divider}`, background: T.sand };
  return src
    ? <img src={src} alt="" style={{ ...box, objectFit: "cover" }} />
    : <span aria-hidden="true" style={{ ...box, display: "grid", placeItems: "center" }}><CameraIcon size={20} color={T.text2} /></span>;
}

// Take a photo, or choose one. Two plain buttons, so the iPhone quick
// action lands one tap from the camera.
function SnapCard({ onPick }: { onPick: (file: File, source: CaptureSource) => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const picked = (source: CaptureSource) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) onPick(file, source);
  };
  return (
    <GlowCard tint="cleo" reveal={false} ariaLabel="Add to the Fridge Door">
      <Headline size={23}>What's on the fridge?</Headline>
      <Detail style={{ marginTop: 6 }}>
        A school flyer, a permission slip, a party invite, a bill, an appointment card. Cleo reads it and offers to file it. Nothing is added until you say so.
      </Detail>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={picked("camera")} />
      <input ref={library} type="file" accept="image/*" hidden onChange={picked("library")} />
      <div style={{ display: "flex", flexDirection: "column", gap: S.sm, marginTop: S.lg }}>
        <Button onClick={() => camera.current?.click()}><CameraIcon size={18} color={T.onAction} />Take a photo</Button>
        <Button variant="secondary" onClick={() => library.current?.click()}><Images size={18} aria-hidden="true" style={{ flexShrink: 0 }} />Choose a photo</Button>
      </div>
    </GlowCard>
  );
}

const RESULT_ICON = { event: CalendarDays, task: ListChecks, bill: Receipt } as const;

function goTo(r: CaptureResult) {
  if (r.kind === "bill") useStore.getState().setActiveTab("budget");
  else openPlan(r.kind === "task" ? "tasks" : "week");
}

function CaptureDetail({ uid, capture, session, onChange, onRetry, onBack, onRemoved }: {
  uid: string;
  capture: Capture;
  session?: Session;
  onChange: (c: Capture) => void;
  onRetry?: () => void;
  onBack: () => void;
  onRemoved: () => void;
}) {
  const [extras, setExtras] = useState<AgentTurnExtras | null>(session?.extras ?? null);
  const [url, setUrl] = useState<string | null>(session?.url ?? null);
  const [viewing, setViewing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  // A capture still marked "reading" a couple of minutes on was cut short
  // (the app closed); before that, someone's phone is still on it.
  const [openedAt] = useState(() => Date.now());
  const stillReading = capture.status === "reading" && openedAt - capture.createdAt < 2 * 60 * 1000;
  const busy = !!session?.busy || (stillReading && !session?.error);
  const fresh = session?.extras !== undefined;

  // Opened later from the list: bring back its cards (kept on the phone of
  // whoever took the photo) and the full photo.
  useEffect(() => {
    if (fresh || busy) return;
    let on = true;
    cardsFor(uid, capture).then(x => { if (on && x) setExtras(x); }).catch(() => {});
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per capture; the record itself changes as cards are answered.
  }, [uid, capture.id, fresh, busy]);
  useEffect(() => {
    if (url || !capture.photoPath) return;
    let on = true;
    photoUrl(capture.photoPath).then(u => { if (on && u) setUrl(u); }).catch(() => {});
    return () => { on = false; };
  }, [url, capture.photoPath]);

  const change = (next: AgentTurnExtras) => {
    setExtras(next);
    const results = syncResults(uid, capture, next);
    if (results) onChange({ ...capture, results });
  };

  const billWaiting = capture.bill && !capture.results.some(r => r.kind === "bill") ? capture.bill : null;
  const skipBill = () => {
    patchCapture(uid, capture.id, { bill: null });
    onChange({ ...capture, bill: undefined });
  };

  const remove = async () => {
    setRemoving(true);
    try { await removeCapture(uid, capture); toast.success("Taken off the Fridge Door"); onRemoved(); }
    catch { toast.error("Couldn't remove it. Try again."); setRemoving(false); }
  };

  const unread = !busy && (capture.status === "unread" || !!session?.error);
  const stuck = !busy && capture.status === "reading";   // the app closed mid-read
  const waiting = (extras?.proposals.filter(p => p.state === "pending" || p.state === "failed").length || 0) + (billWaiting ? 1 : 0);
  const othersCards = !extras && !billWaiting && capture.createdBy !== uid && capture.offered > capture.results.length;
  const shown = url || capture.thumb;

  return (
    <div style={{ animation: "fadeUp .3s ease both" }}>
      <PageTitle eyebrow="Fridge Door" title={busy ? "Reading your photo" : capture.title}
        subtitle={busy ? undefined : `${KIND_LABEL[capture.kind]} · ${dayLabel(capture.createdAt)}`}
        right={<TextButton onClick={onBack}>All photos</TextButton>} />

      {shown && (
        <button onClick={() => setViewing(true)} aria-label="See the whole photo"
          style={{ display: "block", width: "100%", padding: 0, border: `1px solid ${T.divider}`, borderRadius: R.card + 6, overflow: "hidden", background: T.sand, cursor: "zoom-in", marginBottom: S.md, boxShadow: SHADOWS.sm }}>
          <img src={shown} alt={`Photo: ${capture.title}`} style={{ display: "block", width: "100%", maxHeight: 300, objectFit: "cover" }} />
        </button>
      )}
      {!url && !capture.photoPath && !busy && capture.thumb && (
        <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: `-4px 4px ${S.md}px` }}>Only a small copy of this photo was kept.</p>
      )}

      {busy ? (
        <GlowCard tint="cleo" reveal={false}>
          <div role="status" style={{ display: "flex", alignItems: "center", gap: S.md }}>
            <Spinner size={22} color={ATMOS.cleo.ink} />
            <div>
              <Headline size={21}>Cleo is reading it</Headline>
              <Detail>A few seconds. Your photo is already saved.</Detail>
            </div>
          </div>
        </GlowCard>
      ) : unread || stuck ? (
        <Card>
          <p style={{ fontFamily: F.sans, fontSize: TYPE.card, fontWeight: 600, color: T.text, margin: 0 }}>{stuck ? "Cleo didn't finish reading this one." : errorText(session?.error)}</p>
          <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: "6px 0 0", lineHeight: 1.5 }}>
            The photo is saved here either way.{onRetry ? "" : " To have Cleo read it, add it again."}
          </p>
          {onRetry && <Button size="sm" onClick={onRetry} style={{ width: "auto", marginTop: S.md }}>Try again</Button>}
        </Card>
      ) : (
        <>
          <GlowCard tint="cleo" reveal={false}>
            <Headline size={21}>{kindLine(capture.kind)}</Headline>
            {capture.summary && <Detail style={{ marginTop: 6 }}>{capture.summary}</Detail>}
            <Detail style={{ marginTop: 8 }}>
              {waiting > 0 ? "Pick what you want to keep. Nothing is added until you tap it."
                : capture.results.length ? "All sorted. The photo stays here if you need it."
                : othersCards ? "What Cleo offered is waiting on the phone that took this photo."
                : capture.offered > 0 ? "Nothing was added from this one. The photo stays here."
                : "Nothing here needs filing. The photo stays on your Fridge Door."}
            </Detail>
          </GlowCard>

          {extras && <CleoAgentCards uid={uid} extras={extras} onChange={change} onChoose={() => {}} />}

          {billWaiting && (
            <div style={{ marginTop: S.sm }}>
              <CleoActionCard state="waiting" title={`Bill: ${billWaiting.name}`}
                detail={[billLine(billWaiting), "Opens the bill form filled in, so you can check it first."].filter(Boolean).join(". ")}
                confirmLabel="Check and add" onConfirm={() => openBillDraft(billWaiting, capture.id)}
                declineLabel="Not now" onDecline={skipBill} />
            </div>
          )}

          {session?.needsReconnect && (
            <Card style={{ marginTop: S.sm }}>
              <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text, margin: 0, lineHeight: 1.5 }}>
                Your calendar needs reconnecting before Cleo can add events to it.
              </p>
              <Button size="sm" variant="secondary" onClick={() => useStore.getState().setActiveTab("connections")} style={{ width: "auto", marginTop: S.sm }}>Open Connections</Button>
            </Card>
          )}
        </>
      )}

      {capture.results.length > 0 && (
        <>
          <SectionHeader title="What it became" />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {capture.results.map((r, i) => {
              const Icon = RESULT_ICON[r.kind];
              return (
                <ListRow key={`${r.kind}:${r.id}`} divider={i > 0} onClick={() => goTo(r)}
                  ariaLabel={`${r.title}. In ${r.where || "HerNest"}. Open it`}
                  leading={<span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 12, background: T.cleoBg, display: "grid", placeItems: "center", flexShrink: 0 }}><Icon size={19} color={ATMOS.cleo.ink} strokeWidth={1.9} /></span>}
                  title={r.title}
                  detail={`In ${r.where || "HerNest"}`}
                  trailing={<ChevronRight size={18} color={T.text2} aria-hidden="true" />} />
              );
            })}
          </Card>
        </>
      )}

      {!busy && (
        <div style={{ marginTop: S.xl, display: "flex", alignItems: "center", gap: S.md, flexWrap: "wrap" }}>
          {confirmRemove ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => void remove()} disabled={removing} style={{ width: "auto" }}>{removing ? "Removing" : "Yes, take it down"}</Button>
              <TextButton onClick={() => setConfirmRemove(false)}>Keep it</TextButton>
              <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: 0, flexBasis: "100%", lineHeight: 1.5 }}>
                Only the photo goes. Anything it added stays where it is.
              </p>
            </>
          ) : (
            <TextButton color={T.text2} onClick={() => setConfirmRemove(true)}>Take this photo down</TextButton>
          )}
        </div>
      )}

      {viewing && shown && <PhotoViewer src={shown} title={capture.title} onClose={() => setViewing(false)} />}
    </div>
  );
}

// The whole photo, full screen, scrollable when it is taller than the phone.
function PhotoViewer({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`Photo: ${title}`} onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 200, background: "rgba(12,8,16,0.92)", overflow: "auto", WebkitOverflowScrolling: "touch" as never, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "calc(env(safe-area-inset-top, 0px) + 64px) 12px calc(env(safe-area-inset-bottom, 0px) + 24px)" }}>
      <button onClick={onClose} aria-label="Close photo" autoFocus
        style={{ position: "fixed", top: "calc(env(safe-area-inset-top, 0px) + 12px)", right: 14, width: 44, height: 44, borderRadius: 22, border: "none", background: "rgba(255,255,255,0.16)", display: "grid", placeItems: "center", cursor: "pointer" }}>
        <X size={22} color="#fff" aria-hidden="true" />
      </button>
      <img src={src} alt={`Photo: ${title}`} onClick={e => e.stopPropagation()} style={{ maxWidth: "100%", height: "auto", borderRadius: 12 }} />
    </div>
  );
}
