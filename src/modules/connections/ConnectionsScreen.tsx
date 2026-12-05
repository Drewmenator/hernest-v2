// ─── Connections (Waves 1+2 — Connectors hub with sync health) ────
// One place to see everything feeding the household OS. Each connector is
// an event publisher into the same household stream. Shows real freshness
// (last synced, item counts, errors) from users/{uid}/integrations/{doc},
// written server-side on every sync.
import React, { useState, useEffect } from "react";
import { T, F, alpha, rem } from "../../config/theme";
import { useStore } from "../../core/store";
import { auth } from "../../core/firebase";
import { PageTitle, Emoji } from "../../shared/components";
import { CalendarDays, Calendar, Mail, Landmark, CircleDot, Heart, Receipt, Newspaper, RefreshCw, ChevronDown, Check } from "lucide-react";
import { connectOAuth, disconnectOAuth, getConnectorHealth, syncAllConnectors, type ConnectorHealth } from "../../core/connectorSync";
import toast from "react-hot-toast";
import { appleHealthSupported, connectAppleHealth, appleHealthState, disconnectAppleHealth, syncAppleHealth } from "../../core/appleHealth";
import { PLAN_TAB_KEY } from "../plan/planHelpers";
import { CalendarPicker } from "./CalendarPicker";
import { CleoTargetPicker } from "./CleoTargetPicker";
import { deviceCalendarSupported, deviceCalendarConnected } from "../../core/deviceCalendar";

type ConnectorKind = "oauth" | "deeplink" | "soon" | "health";

interface Connector {
  id: string;
  name: string;
  category: "Calendar" | "Email" | "School" | "Finance" | "Wellness";
  blurb: string;
  icon: React.ReactNode;
  kind: ConnectorKind;
  oauthProvider?: "google" | "gmail" | "outlook" | "oura";
  tab?: string;
  statusDoc?: string;
  statusField?: string;
}

const CONNECTORS: Connector[] = [
  { id: "google_calendar", name: "Google Calendar", category: "Calendar", blurb: "Events flow into your household calendar", icon: <CalendarDays size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "oauth", oauthProvider: "google", statusDoc: "google_calendar", statusField: "accessToken" },
  { id: "outlook_calendar", name: "Outlook Calendar", category: "Calendar", blurb: "Keep your Microsoft calendar up to date", icon: <CalendarDays size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "oauth", oauthProvider: "outlook", statusDoc: "outlook_calendar", statusField: "accessToken" },
  { id: "apple_calendar", name: "Apple Calendar", category: "Calendar", blurb: "Connect via iCloud in the Calendar screen", icon: <Calendar size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "deeplink", tab: "calendar", statusDoc: "apple_calendar", statusField: "email" },
  { id: "gmail", name: "Gmail", category: "Email", blurb: "School, kids' activities, appointments, flights and due dates → calendar and tasks", icon: <Mail size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "oauth", oauthProvider: "gmail", statusDoc: "gmail", statusField: "accessToken" },
  { id: "plaid", name: "Bank accounts", category: "Finance", blurb: "Find your bills automatically. Coming soon.", icon: <Landmark size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "soon", statusDoc: "plaid", statusField: "connected" },
  { id: "oura", name: "Oura Ring", category: "Wellness", blurb: "Sleep, readiness & activity → your wellness score", icon: <CircleDot size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "oauth", oauthProvider: "oura", statusDoc: "oura", statusField: "accessToken" },
  { id: "apple_health", name: "Apple Health", category: "Wellness", blurb: appleHealthSupported() ? "Sleep, steps, heart and exercise → your wellness score" : "Send sleep & steps via an iOS Shortcut", icon: <Heart size={18} strokeWidth={1.9} aria-hidden="true" />, kind: "health", statusDoc: "apple_health", statusField: "token" },
];

// Manual data sources already built into other screens — surfaced here so this
// screen is the complete inventory of what feeds Cleo.
const MANUAL_SOURCES = [
  { id: "bill_screenshot", name: "Bill screenshot", blurb: "Snap a bill or subscription list, HerNest adds the bills", icon: <Receipt size={18} strokeWidth={1.9} aria-hidden="true" />, tab: "budget", planTab: "" },
  { id: "newsletter", name: "School newsletter paste", blurb: "Paste any newsletter, events extracted per child", icon: <Newspaper size={18} strokeWidth={1.9} aria-hidden="true" />, tab: "plan", planTab: "school" },
];

const CATEGORIES: Connector["category"][] = ["Calendar", "Email", "School", "Finance", "Wellness"];

function timeAgo(ts?: number): string {
  if (!ts) return "";
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function ConnectionsScreen() {
  const { user } = useStore();
  const setActiveTab = useStore(s => s.setActiveTab);
  const [health, setHealth] = useState<Record<string, ConnectorHealth>>({});
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [scanningGmail, setScanningGmail] = useState(false);
  const [healthSetup, setHealthSetup] = useState<{ token: string; endpoint: string } | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  // Which connected row has its Reconnect / Disconnect choices open
  const [managing, setManaging] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // iPhone calendars allowed (native app): shows Choose calendars under Apple Calendar.
  const [deviceCal, setDeviceCal] = useState(false);
  useEffect(() => { if (deviceCalendarSupported()) deviceCalendarConnected().then(setDeviceCal).catch(() => {}); }, []);

  const loadHealth = async (uid: string) => {
    const checks = CONNECTORS.filter(c => c.statusDoc);
    const results = await Promise.all(checks.map(async c =>
      [c.id, await getConnectorHealth(uid, c.statusDoc!, c.statusField || "accessToken")] as const
    ));
    const map: Record<string, ConnectorHealth> = Object.fromEntries(results);
    // On the iPhone, Apple Health is read directly (no Shortcut), and its
    // status lives in the user's own data rather than integrations/.
    if (appleHealthSupported()) {
      const st = await appleHealthState(uid);
      map.apple_health = st === "off" ? { connected: false } : { connected: true, lastError: null, noData: st === "no_data" };
    }
    setHealth(map);
  };

  useEffect(() => {
    if (!user?.uid) return;
    let alive = true;
    (async () => {
      try { await loadHealth(user.uid); } catch (e) { console.warn("[Connections] health check failed:", e); }
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [user?.uid]);

  const onConnect = async (c: Connector) => {
    if (c.kind === "oauth" && c.oauthProvider) {
      const ok = await connectOAuth(c.oauthProvider);
      if (!ok) toast.error("Couldn't start the connection. Try again.");
      // On native, connectOAuth resolves after the in-app sheet closes — refresh
      // so a just-completed connection shows immediately. (On web the page has
      // already navigated away, so this only runs in the native flow.)
      else if (user?.uid) { await loadHealth(user.uid); syncAllConnectors(user.uid).catch(() => {}); }
    } else if (c.kind === "deeplink" && c.tab) {
      setActiveTab(c.tab);
    } else if (c.kind === "health") {
      if (appleHealthSupported() && user?.uid) {
        setBusy(c.id);
        const r = await connectAppleHealth(user.uid).finally(() => setBusy(null));
        await loadHealth(user.uid);
        if (r !== "connected") {
          const { lastAppleHealthError } = await import("../../core/appleHealth");
          toast.error(r === "timeout"
            ? "Apple Health didn't answer. Close HerNest fully, open it again and try once more."
            : `Couldn't connect Apple Health. ${lastAppleHealthError || "Try again in a moment."}`, { duration: 7000 });
        }
        else if (await appleHealthState(user.uid) === "no_data") toast("Connected, but no Health data has come through yet. See the steps below.", { icon: <Emoji e="♡" />, duration: 6000 });
        else toast.success("Apple Health connected");
      } else {
        await setupHealth();
      }
    } else {
      toast("Coming in a future wave", { icon: <Emoji e="🔌" /> });
    }
  };

  const setupHealth = async () => {
    if (!user?.uid || healthLoading) return;
    setHealthLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch("/api/connectors?action=health_token", { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (data.token) setHealthSetup({ token: data.token, endpoint: data.endpoint });
      else toast.error("Couldn't set up. Try again.");
    } catch {
      toast.error("Couldn't set up. Try again.");
    }
    setHealthLoading(false);
  };

  const reconnect = async (c: Connector) => {
    setManaging(null); setConfirmOff(null);
    await onConnect(c);
  };

  const disconnect = async (c: Connector) => {
    if (!user?.uid || busy) return;
    setBusy(c.id);
    try {
      const ok = c.kind === "health"
        ? (await disconnectAppleHealth(user.uid), true)
        : c.oauthProvider ? await disconnectOAuth(c.oauthProvider) : false;
      if (ok) toast.success(`${c.name} disconnected`);
      else toast.error(`Couldn't disconnect ${c.name}. Try again.`);
      await loadHealth(user.uid);
    } finally {
      setBusy(null); setManaging(null); setConfirmOff(null);
    }
  };

  const checkHealthAgain = async () => {
    if (!user?.uid) return;
    setBusy("apple_health");
    await syncAppleHealth(user.uid).catch(() => false);
    await loadHealth(user.uid);
    setBusy(null);
    if (await appleHealthState(user.uid) === "ok") toast.success("Apple Health data is coming in");
    else toast("Still nothing from Apple Health. Check the steps above.", { icon: <Emoji e="♡" /> });
  };

  const onSyncNow = async () => {
    if (!user?.uid || syncing) return;
    setSyncing(true);
    try {
      await syncAllConnectors(user.uid);
      await loadHealth(user.uid);
      toast.success("Sources refreshed");
    } catch {
      toast.error("Couldn't update just now. Try again.");
    }
    setSyncing(false);
  };

  const onScanGmail = async () => {
    if (!user?.uid || scanningGmail) return;
    setScanningGmail(true);
    try {
      const { scanMailNow } = await import("../../core/mailInbox");
      const r = await scanMailNow();
      const found = r.eventsAdded + r.tasksFound;
      if (r.error === "reauth_required") toast.error("Gmail needs reconnecting. Tap Connect to sign in again.");
      else if (r.error === "limit_reached") toast("Cleo has done a lot today. She'll scan again tonight.", { icon: <Emoji e="✉" /> });
      else if (r.error) toast.error("Scan didn't finish. Try again in a moment.");
      else if (found) toast.success(`Found ${r.eventsAdded} date${r.eventsAdded === 1 ? "" : "s"} for your calendar and ${r.tasksFound} to-do${r.tasksFound === 1 ? "" : "s"} (see Today)`);
      else toast(r.scanned ? `Read ${r.scanned} new email${r.scanned === 1 ? "" : "s"}. Nothing to add.` : "No new family email since the last scan.", { icon: <Emoji e="✉" /> });
      await loadHealth(user.uid);
    } catch {
      toast.error("Scan didn't finish. Try again in a moment.");
    }
    setScanningGmail(false);
  };

  const liveCount = Object.values(health).filter(h => h.connected).length;

  return (
    <div style={{ paddingBottom: 80 }}>
      <PageTitle eyebrow="What Cleo keeps up to date" title="Connections" />
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, margin: "4px 0 18px" }}>
        <p style={{ fontFamily: F.sans, fontSize: rem(13), color: T.taupe, margin: 0, lineHeight: 1.6, flex: 1 }}>
          Connect what your household already runs on, so Cleo can see it and help.
          {liveCount > 0 && <> <span style={{ color: T.sage, fontWeight: 700 }}>{liveCount} connected.</span></>}
        </p>
        {liveCount > 0 && (
          <button onClick={onSyncNow} disabled={syncing}
            style={{ fontFamily: F.sans, fontSize: rem(12), fontWeight: 700, color: T.esp, background: "none", border: `1.5px solid ${T.linen}`, borderRadius: 10, padding: "7px 12px", cursor: "pointer", flexShrink: 0, minHeight: 32 }}>
            {syncing ? "Updating..." : <><RefreshCw size={13} strokeWidth={2} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> Update now</>}
          </button>
        )}
      </div>

      {CATEGORIES.map(cat => {
        const items = CONNECTORS.filter(c => c.category === cat);
        if (!items.length) return null;
        return (
          <div key={cat} style={{ marginBottom: 20 }}>
            <p style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 600, color: T.taupe, margin: "0 0 10px" }}>{cat}</p>
            {items.map(c => {
              const h = health[c.id];
              const isConnected = !loading && !!h?.connected;
              const hasError = isConnected && !!h?.lastError;
              const border = hasError ? `${alpha(T.blush, 0.31)}` : isConnected ? `${alpha(T.sage, 0.25)}` : T.linen;
              return (
                <div key={c.id} style={{ background: T.surface, border: `1.5px solid ${border}`, borderRadius: 16, padding: "13px 14px", marginBottom: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 12, background: isConnected ? `${alpha(T.sage, 0.08)}` : `${alpha(T.taupe, 0.06)}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, color: isConnected ? T.sage : T.stone, flexShrink: 0 }}>{c.icon}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <p style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 700, color: T.esp, margin: "0 0 2px" }}>{c.name}</p>
                      <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: 0, lineHeight: 1.4 }}>
                        {hasError
                          ? <span style={{ color: T.blush }}>Needs reconnecting. Tap Reconnect.</span>
                          : isConnected && h?.noData
                          ? <span style={{ color: T.blush }}>Connected, but no Health data has come through yet</span>
                          : isConnected && h?.lastSyncedAt
                          ? <><Check size={13} strokeWidth={2.4} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> {h.itemCount ?? 0} item{(h.itemCount ?? 0) === 1 ? "" : "s"} · updated {timeAgo(h.lastSyncedAt)}</>
                          : c.blurb}
                      </p>
                    </div>
                    {c.kind === "health" && !appleHealthSupported() ? (
                      <button onClick={() => onConnect(c)} disabled={healthLoading} style={{ fontFamily: F.sans, fontSize: rem(12.5), fontWeight: 700, color: isConnected ? T.esp : T.onAction, background: isConnected ? "none" : T.esp, border: isConnected ? `1.5px solid ${T.linen}` : "none", borderRadius: 10, padding: "8px 16px", cursor: "pointer", flexShrink: 0, minHeight: 36 }}>
                        {healthLoading ? "..." : isConnected ? "Setup" : "Set up"}
                      </button>
                    ) : isConnected && !hasError ? (
                      <button onClick={() => { setManaging(m => (m === c.id ? null : c.id)); setConfirmOff(null); }} aria-expanded={managing === c.id} aria-label={`${c.name} options`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4, fontFamily: F.sans, fontSize: rem(12.5), fontWeight: 700, color: h?.noData ? T.blush : T.sage, background: "none", border: `1.5px solid ${h?.noData ? `${alpha(T.blush, 0.31)}` : `${alpha(T.sage, 0.25)}`}`, borderRadius: 10, padding: "7px 12px", cursor: "pointer", flexShrink: 0, minHeight: 36 }}>
                        {h?.noData ? "Fix" : <><Check size={14} strokeWidth={2.4} aria-hidden="true" /> On</>} <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
                      </button>
                    ) : c.kind === "soon" ? (
                      <span style={{ fontFamily: F.sans, fontSize: rem(12), fontWeight: 600, color: T.stone, background: `${alpha(T.taupe, 0.07)}`, padding: "5px 10px", borderRadius: 10, flexShrink: 0 }}>Soon</span>
                    ) : (
                      <button onClick={() => onConnect(c)} style={{ fontFamily: F.sans, fontSize: rem(12.5), fontWeight: 700, color: T.onAction, background: hasError ? T.blush : T.esp, border: "none", borderRadius: 10, padding: "8px 16px", cursor: "pointer", flexShrink: 0, minHeight: 36 }}>
                        {busy === c.id ? "Connecting..." : hasError ? "Reconnect" : "Connect"}
                      </button>
                    )}
                  </div>
                  {managing === c.id && isConnected && (
                    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                      {confirmOff === c.id ? (
                        <>
                          <button onClick={() => disconnect(c)} disabled={busy === c.id}
                            style={{ flex: 1, padding: "10px", borderRadius: 12, border: "none", background: T.blush, color: T.onAction, fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, cursor: "pointer", minHeight: 40 }}>
                            {busy === c.id ? "..." : `Yes, disconnect ${c.name}`}
                          </button>
                          <button onClick={() => setConfirmOff(null)}
                            style={{ flex: "0 0 auto", padding: "10px 14px", borderRadius: 12, border: `1.5px solid ${T.linen}`, background: T.surface, color: T.esp, fontFamily: F.sans, fontSize: rem(13), fontWeight: 600, cursor: "pointer", minHeight: 40 }}>Cancel</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => reconnect(c)}
                            style={{ flex: 1, padding: "10px", borderRadius: 12, border: "none", background: T.esp, color: T.onAction, fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, cursor: "pointer", minHeight: 40 }}>Reconnect</button>
                          <button onClick={() => setConfirmOff(c.id)}
                            style={{ flex: 1, padding: "10px", borderRadius: 12, border: `1.5px solid ${T.linen}`, background: T.surface, color: T.esp, fontFamily: F.sans, fontSize: rem(13), fontWeight: 600, cursor: "pointer", minHeight: 40 }}>Disconnect</button>
                        </>
                      )}
                    </div>
                  )}
                  {c.id === "apple_health" && isConnected && h?.noData && (
                    <div style={{ marginTop: 10, padding: "12px 14px", background: T.sand, borderRadius: 12, border: `1px solid ${T.linen}` }}>
                      <p style={{ fontFamily: F.sans, fontSize: rem(13), color: T.esp, margin: "0 0 6px", fontWeight: 700 }}>No data yet? Check Health sharing</p>
                      <p style={{ fontFamily: F.sans, fontSize: rem(12.5), color: T.esp, margin: "0 0 6px", lineHeight: 1.5 }}>iPhone only asks once, so if the question was skipped, switch it on here:</p>
                      <ol style={{ fontFamily: F.sans, fontSize: rem(12.5), color: T.esp, margin: "0 0 10px", paddingLeft: 18, lineHeight: 1.6 }}>
                        <li>Open the <strong>Settings</strong> app and tap <strong>Health</strong></li>
                        <li>Tap <strong>Data Access & Devices</strong>, then <strong>HerNest</strong></li>
                        <li>Tap <strong>Turn On All</strong>, then come back here</li>
                      </ol>
                      <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "0 0 10px", lineHeight: 1.5 }}>Or in the Health app: tap your picture, then Apps, then HerNest. No Apple Watch? Steps and sleep from your iPhone still count.</p>
                      <button onClick={checkHealthAgain} disabled={busy === "apple_health"}
                        style={{ width: "100%", padding: "10px", borderRadius: 12, border: "none", background: T.esp, color: T.onAction, fontFamily: F.sans, fontSize: rem(13), fontWeight: 700, cursor: "pointer", minHeight: 40 }}>
                        {busy === "apple_health" ? "Checking..." : "Check again"}
                      </button>
                    </div>
                  )}
                  {c.id === "google_calendar" && isConnected && !hasError && user?.uid && <CalendarPicker uid={user.uid} source="google" />}
                  {c.id === "apple_calendar" && deviceCal && user?.uid && <CalendarPicker uid={user.uid} source="device" />}
                  {c.id === "gmail" && isConnected && !hasError && (
                    <button onClick={onScanGmail} disabled={scanningGmail}
                      style={{ width: "100%", marginTop: 10, padding: "10px", background: `${alpha(T.gold, 0.07)}`, border: `1.5px solid ${alpha(T.gold, 0.19)}`, borderRadius: 12, fontFamily: F.sans, fontSize: rem(12.5), fontWeight: 700, color: T.esp, cursor: "pointer", minHeight: 40 }}>
                      <Emoji e="✦" size={14} /> {scanningGmail ? "Cleo is reading your inbox..." : "Scan inbox for receipts & events"}
                    </button>
                  )}
                  {c.id === "apple_health" && healthSetup && (
                    <div style={{ marginTop: 10, padding: "12px 14px", background: T.sand, borderRadius: 12, border: `1px solid ${T.linen}` }}>
                      <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.esp, margin: "0 0 8px", lineHeight: 1.5, fontWeight: 700 }}>iOS Shortcut setup</p>
                      <ol style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "0 0 10px", paddingLeft: 16, lineHeight: 1.7 }}>
                        <li>Open the <strong>Shortcuts</strong> app → new Automation → <strong>Time of Day</strong> (e.g. 8am daily)</li>
                        <li>Add <strong>Find Health Samples</strong> → Sleep → today; repeat for Steps</li>
                        <li>Add <strong>Get Contents of URL</strong>: method POST, JSON body below</li>
                      </ol>
                      <div style={{ background: T.surface, border: `1px solid ${T.linen}`, borderRadius: 8, padding: "8px 10px", marginBottom: 8 }}>
                        <p style={{ fontFamily: "monospace", fontSize: rem(12), color: T.taupe, margin: "0 0 2px", wordBreak: "break-all" }}>{healthSetup.endpoint}</p>
                      </div>
                      <div style={{ background: T.surface, border: `1px solid ${T.linen}`, borderRadius: 8, padding: "8px 10px" }}>
                        <p style={{ fontFamily: "monospace", fontSize: rem(12), color: T.esp, margin: 0, wordBreak: "break-all", lineHeight: 1.5 }}>{`{ "token": "${healthSetup.token}", "sleepHours": [Sleep], "steps": [Steps], "tz": "${Intl.DateTimeFormat().resolvedOptions().timeZone}" }`}</p>
                      </div>
                      <button onClick={() => { navigator.clipboard?.writeText(healthSetup.token); toast.success("Token copied"); }}
                        style={{ marginTop: 8, fontFamily: F.sans, fontSize: rem(12), fontWeight: 700, color: T.esp, background: "none", border: `1.5px solid ${T.linen}`, borderRadius: 8, padding: "6px 12px", cursor: "pointer" }}>Copy token</button>
                    </div>
                  )}
                </div>
              );
            })}
            {cat === "Calendar" && user?.uid && <CleoTargetPicker uid={user.uid} deviceCal={deviceCal} />}
          </div>
        );
      })}

      {/* Manual sources — already built, part of the same picture */}
      <div style={{ marginBottom: 20 }}>
        <p style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 600, color: T.taupe, margin: "0 0 10px" }}>Manual Sources</p>
        {MANUAL_SOURCES.map(s => (
          <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 12, background: T.surface, border: `1.5px solid ${T.linen}`, borderRadius: 16, padding: "13px 14px", marginBottom: 8 }}>
            <div style={{ width: 40, height: 40, borderRadius: 12, background: `${alpha(T.gold, 0.07)}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, color: T.gold, flexShrink: 0 }}>{s.icon}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 700, color: T.esp, margin: "0 0 2px" }}>{s.name}</p>
              <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: 0, lineHeight: 1.4 }}>{s.blurb}</p>
            </div>
            <button onClick={() => { if (s.planTab) { try { sessionStorage.setItem(PLAN_TAB_KEY, s.planTab); } catch { /* private mode */ } } setActiveTab(s.tab); }} style={{ fontFamily: F.sans, fontSize: rem(12.5), fontWeight: 700, color: T.esp, background: "none", border: `1.5px solid ${T.linen}`, borderRadius: 10, padding: "8px 16px", cursor: "pointer", flexShrink: 0, minHeight: 36 }}>Open</button>
          </div>
        ))}
      </div>

      <p style={{ fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "8px 0 0", lineHeight: 1.6, fontStyle: "italic", textAlign: "center" }}>
        Everything you connect is kept up to date each time you open HerNest. Bank and school connections are coming soon.
      </p>
    </div>
  );
}

export default ConnectionsScreen;
