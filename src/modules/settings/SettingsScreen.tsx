import { loadMemoriesV2, deleteMemory, type HouseholdMemory } from '../../core/memoryServiceV2';
import React, { useState } from "react";
import { CleoSetupScreen } from "../onboarding/OnboardingScreen";
import { T, F, S, TYPE, rem } from "../../config/theme";
import { useStore, type UserProfile } from "../../core/store";
import { Capacitor } from "@capacitor/core";
import { Card, PageTitle, Emoji, Segmented, ListRow, Button, Pill, Input, GlowCard, Headline, Detail } from "../../shared/components";
import { getAppearance, setAppearance, type Appearance } from "../../shared/appearance";
import { Bookmark, Repeat, Wallet, Brain, X, Mail, Info, ChevronRight } from "lucide-react";
import { saveData, loadData } from "../../core/firebase";
import { SUPPORTED_CURRENCIES } from "../../shared/utils/money";
import { auth } from "../../core/firebase";
import toast from "react-hot-toast";

type Section = "privacy" | "legal" | "account";

// Opened from the You menu: "Notifications & account" starts on Account,
// "Account & privacy" on Privacy.
export function SettingsScreen({ initialSection = "account" }: { initialSection?: Section }) {
  const { user, profile, reset, setProfile } = useStore();
  const [section, setSection] = useState<Section>(initialSection);

  // Delete account
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [showDeleteFlow, setShowDeleteFlow] = useState(false);
  const [showCleoSetup, setShowCleoSetup] = useState(false);
  const [memoryV2List, setMemoryV2List] = useState<HouseholdMemory[]>([]);
  const [showMemoryV2, setShowMemoryV2] = useState(false);

  const loadMemories = async () => {
    if (!user?.uid) return;
    try {
      // Only what Cleo actually uses; suggestions wait in What Cleo knows.
      const mems = await loadMemoriesV2(user.uid);
      setMemoryV2List(mems.filter(m => m.status === "active"));
      setShowMemoryV2(true);
    } catch { setMemoryV2List([]); setShowMemoryV2(true); }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirm !== "DELETE" || !user?.uid) return;
    setDeleting(true);
    try {
      // Apple requires cutting off Sign in with Apple on deletion. This shows
      // the Apple sheet once more; cancelling it stops the deletion. If the
      // revoke itself fails we still delete, since erasing the data matters more.
      const { revokeAppleSignIn } = await import("../../core/appleRevoke");
      const { Capacitor } = await import("@capacitor/core");
      const apple = await revokeAppleSignIn(auth, Capacitor.isNativePlatform());
      if (apple === "cancelled") { setDeleting(false); return; }

      // The server erases everything (data, connected accounts, household
      // links, push devices), cancels any subscription, then deletes the login.
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("not_signed_in");
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      if (!res.ok) throw new Error(`delete_failed_${res.status}`);
      const { signOutCompletely } = await import("../../core/signOut");
      toast.success("Account deleted. We're sorry to see you go.");
      // Clears this device and restarts the app on the sign-in screen.
      await signOutCompletely().catch(() => reset());
    } catch {
      toast.error("Couldn't delete account. Please try again or contact support@gethernest.com");
    }
    setDeleting(false);
  };

  if (showCleoSetup) return <CleoSetupScreen onComplete={() => setShowCleoSetup(false)} />;

  const exportData = async()=>{
    if (!user?.uid) return;
    const collections = ["profile","bills","tasks","calendar","calendar_synced","school","meals","family","thrive","trips","circle","style","cleo_memory","cleo_memory_v2","cleo_feedback","budget","budget_v2"];
    const allData: Record<string,unknown> = {};
    await Promise.all(collections.map(async c => { allData[c] = await loadData(user.uid!, c); }));
    // Chores are one record each now (tasks and bills come back through loadData).
    allData.chores = await (await import("../../core/householdItems")).listItems(user.uid!, "chores").catch(() => null);
    const blob = new Blob([JSON.stringify(allData, null, 2)], { type:"application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href=url; a.download=`hernest-data-${new Date().toISOString().split("T")[0]}.json`;
    a.click(); URL.revokeObjectURL(url);
    toast.success("Data exported");
  };

  const label = (t: string, hint?: string) => (
    <div style={{ marginBottom: S.sm }}>
      <p style={{ fontFamily:F.sans, fontSize:TYPE.card, fontWeight:600, color:T.text, margin:0 }}>{t}</p>
      {hint && <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:"2px 0 0", lineHeight:1.4 }}>{hint}</p>}
    </div>
  );
  const small: React.CSSProperties = { fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:`${S.md}px 0 0`, lineHeight:1.5 };

  return (
    <div style={{ animation:"fadeUp .45s ease both" }}>
      <PageTitle eyebrow="Account" title="Settings"/>

      <Segmented label="Settings sections" value={section} onChange={setSection}
        options={[
          { id:"privacy", label:"Privacy" },
          { id:"legal",   label:"Legal" },
          { id:"account", label:"Account" },
        ]} />

      {/* ── PRIVACY ─────────────────────────────────────────────── */}
      {section==="privacy" && <>
        <GlowCard tint="cleo" style={{ marginBottom: S.md }}>
          <Headline size={22}>Your privacy at HerNest</Headline>
          <Detail>
            HerNest uses your information only to run the app for you and your household. Here's the short version.
          </Detail>
        </GlowCard>

        <Card>
          {PRIVACY_ITEMS.map((item, idx)=>(
            <ListRow key={item.title} divider={idx>0}
              leading={<Emoji e={item.icon} tile size={16} />}
              title={item.title}
              detail={item.body} />
          ))}
        </Card>

        <Card>
          <LegalLinks />
          <p style={{ ...small, textAlign:"center" }}>
            Questions? Email support@gethernest.com
          </p>
        </Card>

        {/* What Cleo Knows — Memory V2 */}
        <Card>
          <ListRow divider={false}
            title="What Cleo knows"
            detail="Facts, preferences and patterns Cleo has learned about your household"
            trailing={<Button size="sm" variant="gentle" onClick={loadMemories} style={{ width:"auto", flexShrink:0 }}>View</Button>} />
          {showMemoryV2 && (
            <div>
              {memoryV2List.length === 0 && (
                <p style={{ ...small, textAlign:"center", padding:"8px 0" }}>Cleo is still getting to know you. Keep using the app and she'll learn your patterns.</p>
              )}
              {memoryV2List.length > 0 && memoryV2List.slice(0, 20).map((mem, i) => (
                <ListRow key={mem.id ?? i}
                  leading={
                    <span aria-hidden="true" style={{ flexShrink:0, display:"inline-flex", color:T.action }}>
                      {mem.type === "preference" ? <Bookmark size={18} strokeWidth={1.9} /> : mem.type === "pattern" ? <Repeat size={18} strokeWidth={1.9} /> : mem.type === "financial_context" ? <Wallet size={18} strokeWidth={1.9} /> : <Brain size={18} strokeWidth={1.9} />}
                    </span>
                  }
                  title={<span style={{ fontWeight:500, fontSize:TYPE.body }}>{mem.content}</span>}
                  detail={<span style={{ textTransform:"capitalize" }}>{mem.type} · {mem.sourceModule} · {mem.confidence} confidence</span>}
                  trailing={
                    <button aria-label="Forget this memory" onClick={async () => { await deleteMemory(user!.uid, mem.id); setMemoryV2List(p => p.filter(m => m.id !== mem.id)); }}
                      style={{ background:"none", border:"none", color:T.text2, cursor:"pointer", width:44, height:44, margin:"-8px -10px -8px 0", display:"grid", placeItems:"center", flexShrink:0, touchAction:"manipulation" }}><X size={18} strokeWidth={1.9} aria-hidden="true" /></button>
                  } />
              ))}
              {memoryV2List.length > 20 && (
                <p style={{ ...small, textAlign:"center" }}>+{memoryV2List.length - 20} more memories</p>
              )}
            </div>
          )}
        </Card>

        {/* Data export */}
        <Card>
          {label("Export your data", "You can download a copy of all the data HerNest holds about you.")}
          <Button variant="secondary" onClick={exportData}>
            <Emoji e="📥" /> Export my data (JSON)
          </Button>
        </Card>
      </>}

      {/* ── LEGAL ───────────────────────────────────────────────── */}
      {section==="legal" && <>
        <Card>
          {label("Terms and privacy", "The full documents are on our website, so they're always the latest version.")}
          <LegalLinks />
        </Card>
        <Card>
          {label("Cookies", "HerNest uses only what it needs to keep you signed in. There are no advertising cookies.")}
        </Card>
      </>}

      {/* ── ACCOUNT ─────────────────────────────────────────────── */}
      {section==="account" && <>
        {/* Was in the old Partner tab; the partner invite moved to Your family. */}
        <GlowCard tint="cleo" style={{ marginBottom: S.md }}>
          <ListRow divider={false}
            title={<span style={{ fontFamily:F.display, fontSize:rem(20), fontWeight:500 }}>Set up with Cleo</span>}
            detail="Update your household info in a conversation with Cleo"
            trailing={<Button size="sm" onClick={() => setShowCleoSetup(true)} style={{ width:"auto", flexShrink:0 }}>Start</Button>} />
        </GlowCard>
        <Card>
          {label("Currency", "Cleo and every screen will show money in this currency.")}
          <div style={{ display:"flex", gap:S.sm, flexWrap:"wrap" }}>
            {SUPPORTED_CURRENCIES.map(c => {
              const active = (profile?.currency || "USD") === c.code;
              return (
                <Pill key={c.code} label={c.label} active={active} onClick={async()=>{
                  setProfile({ ...(profile ?? {}), currency: c.code } as UserProfile);
                  if (user?.uid) { try { await saveData(user.uid, "profile", { currency: c.code }); } catch { /* non-fatal */ } }
                  toast.success(`Currency set to ${c.code}`);
                }} />
              );
            })}
          </div>
        </Card>
        <AppearanceCard />
        <Card>
          <div style={{ display:"flex", alignItems:"center", gap:S.lg, marginBottom:S.lg }}>
            <div style={{ width:52, height:52, flexShrink:0, borderRadius:"50%", background:`linear-gradient(135deg,${T.action},${T.actionPress})`, display:"flex", alignItems:"center", justifyContent:"center", color:T.onAction }}>
              {/^https?:\/\//.test((profile as { avatar?: string } | null)?.avatar || "") ? <img src={(profile as { avatar?: string }).avatar} alt="" style={{ width:"100%", height:"100%", borderRadius:"50%", objectFit:"cover" }} /> : <Emoji e={(profile as { avatar?: string } | null)?.avatar || "👩"} size={24} color={T.onAction} />}
            </div>
            <div style={{ minWidth:0 }}>
              <p style={{ fontFamily:F.display, fontSize:rem(20), fontWeight:500, color:T.text, margin:0 }}>{profile?.name || "Your name"}</p>
              <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:"2px 0 0", overflowWrap:"anywhere" }}>{user?.email}</p>
            </div>
          </div>
          <div style={{ display:"flex", flexDirection:"column", gap:S.sm }}>
            {Capacitor.isNativePlatform() && (
              <>
                <Button onClick={async()=>{
                  const { enablePush } = await import("../../core/pushNotifications");
                  const ok = await enablePush(user!.uid);
                  if (ok) toast.success("Notifications on");
                  else toast("Enable notifications in iOS Settings to get reminders", { icon: <Emoji e="🔔" /> });
                }}>
                  <Emoji e="🔔" color={T.onAction} /> Turn on notifications
                </Button>
                <Button variant="secondary" onClick={async()=>{
                  const { sendTestPush } = await import("../../core/pushNotifications");
                  const r = await sendTestPush("briefing");
                  if (r && r.sent > 0) toast.success("Morning briefing sent");
                  else if (r) toast("Turn on notifications first", { icon: <Emoji e="🔔" /> });
                  else toast.error("Couldn't send notification");
                }}>
                  Preview morning briefing
                </Button>
              </>
            )}
            <Button variant="secondary" onClick={async()=>{ const { signOutCompletely } = await import("../../core/signOut"); await signOutCompletely(); }}>
              Sign out of HerNest
            </Button>
          </div>
        </Card>

        <Card>
          {label("Notifications")}
          {/* What HerNest actually sends. (Replaced five switches that looked
              real but did nothing; per-type on/off can come back once the
              server reads a preference.) */}
          {[
            { label:"Morning briefing", desc:"Between 7 and 10am your time" },
            { label:"Bill reminders",   desc:"Before each bill is due. Change them on each bill in the Bills tab" },
            { label:"Birthdays",        desc:"On the day" },
          ].map((n, idx)=>(
            <ListRow key={n.label} divider={idx>0} title={n.label} detail={n.desc} />
          ))}
          {/* The two the server reads a preference for (api/_lib/push.js
              pushPrefs): saved on the profile, evening off until chosen. */}
          {([
            { key:"eveningPush",     label:"Tomorrow, sorted", desc:"Around 7pm: tomorrow in short, plus anything still open today", fallback:false },
            { key:"weeklyRecapPush", label:"Weekly recap",     desc:"Sunday evening: what got handled this week", fallback:true },
          ] as const).map(n => {
            const on = ((profile as Record<string, unknown> | null)?.[n.key] ?? n.fallback) === true;
            return (
              <ListRow key={n.key} title={n.label} detail={n.desc} trailing={
                <button role="switch" aria-checked={on} aria-label={n.label} onClick={async()=>{
                  setProfile({ ...(profile ?? {}), [n.key]: !on } as UserProfile);
                  if (user?.uid) { try { await saveData(user.uid, "profile", { [n.key]: !on }); } catch { toast.error("Couldn't save that. Try again."); } }
                }} style={{ width:48, height:28, borderRadius:28, border:"none", padding:3, cursor:"pointer", background: on ? T.sage : T.linen, transition:"background .2s", flexShrink:0 }}>
                  <span style={{ display:"block", width:22, height:22, borderRadius:"50%", background:T.surface, transform: on ? "translateX(20px)" : "none", transition:"transform .2s", boxShadow:"0 1px 3px rgba(0,0,0,.2)" }} />
                </button>
              } />
            );
          })}
          <p style={small}>To turn notifications off, go to iPhone Settings, then Notifications, then HerNest.</p>
        </Card>

        <Card>
          {label("Support", "We're here to help.")}
          <a
            href={`mailto:support@gethernest.com?subject=${encodeURIComponent("HerNest feedback")}&body=${encodeURIComponent(`What happened:\n\nWhat I expected:\n\n---\nBuild: 2.0.0 · ${typeof __BUILD_SHA__ !== "undefined" ? __BUILD_SHA__ : "dev"}\nScreen: ${window.innerWidth}×${window.innerHeight}\nDevice: ${navigator.userAgent}`)}`}
            style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:6, background:T.action, color:T.onAction, borderRadius:12, padding:"0 20px", fontFamily:F.sans, fontSize:TYPE.body, fontWeight:600, textDecoration:"none", marginBottom:S.xs, minHeight:50, boxSizing:"border-box" }}>
            <Emoji e="✦" size={16} color={T.onAction} /> Send feedback
          </a>
          <ListRow title="Email support" detail="support@gethernest.com"
            leading={<Mail size={20} strokeWidth={1.9} color={T.action} aria-hidden="true" />} />
          <ListRow title="Privacy requests" detail="support@gethernest.com"
            leading={<Emoji e="🔒" size={20} color={T.action} />} />
          <ListRow title="Version" detail={`2.0.0 · ${typeof __BUILD_SHA__ !== "undefined" ? __BUILD_SHA__ : "dev"}`}
            leading={<Info size={20} strokeWidth={1.9} color={T.action} aria-hidden="true" />} />
        </Card>

        {/* Delete Account */}
        <Card>
          <p style={{ fontFamily:F.display, fontSize:TYPE.section, fontWeight:500, color:T.text, margin:`0 0 ${S.sm}px` }}>
            <span style={{ color:T.danger }}>Delete</span> account
          </p>
          <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:`0 0 ${S.lg}px`, lineHeight:1.6 }}>
            This permanently deletes your account and everything in it: your profile and family details, tasks, bills, calendar and school dates, meal plans, trips, wellness and style notes, your chats with Cleo and what she remembers. Your connected accounts are disconnected and any subscription is cancelled. This cannot be undone.
          </p>
          {!showDeleteFlow ? (
            <Button variant="secondary" onClick={()=>setShowDeleteFlow(true)} style={{ color:T.danger, border:`1.5px solid ${T.danger}`, background:"transparent" }}>
              Delete my account
            </Button>
          ) : (
            <>
              {auth.currentUser?.providerData.some(p => p.providerId === "apple.com") && (
                <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:`0 0 ${S.md}px` }}>Apple will ask you to confirm once more so we can disconnect your Apple ID.</p>
              )}
              <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:`0 0 ${S.md}px` }}>Type <strong style={{ color:T.text }}>DELETE</strong> to confirm:</p>
              <Input value={deleteConfirm} onChange={setDeleteConfirm} placeholder="Type DELETE" style={{ marginBottom:S.md, borderColor:T.danger }} />
              <div style={{ display:"flex", gap:S.sm }}>
                <Button variant="secondary" onClick={()=>{ setShowDeleteFlow(false); setDeleteConfirm(""); }}>Cancel</Button>
                <Button onClick={handleDeleteAccount} disabled={deleteConfirm!=="DELETE"||deleting}
                  style={deleteConfirm==="DELETE" ? { background:T.danger, color:T.onAction } : { background:T.divider, color:T.text2 }}>
                  {deleting?"Deleting...":"Permanently delete"}
                </Button>
              </div>
            </>
          )}
        </Card>
      </>}
    </div>
  );
}

// Light (Wisteria Glow), dark (Midnight Wisteria), or follow the iPhone.
function AppearanceCard() {
  const [pref, setPref] = useState<Appearance>(getAppearance);
  return (
    <Card>
      <p style={{ fontFamily:F.sans, fontSize:TYPE.card, fontWeight:600, color:T.text, margin:`0 0 ${S.md}px` }}>Appearance</p>
      <Segmented label="Appearance" value={pref} onChange={v => { setPref(v); setAppearance(v); }} options={[
        { id: "auto", label: "Automatic" },
        { id: "light", label: "Light" },
        { id: "dark", label: "Dark" },
      ]} />
      <p style={{ fontFamily:F.sans, fontSize:TYPE.support, color:T.text2, margin:`-${S.xs}px 0 0` }}>Automatic follows your iPhone's light and dark setting.</p>
    </Card>
  );
}

// A short summary of gethernest.com/privacy. Keep the two in step.
const PRIVACY_ITEMS = [
  { icon:"🔒", title:"No selling, no ads", body:"We never sell your information, and HerNest shows no ads." },
  { icon:"✦", title:"How Cleo works", body:"When you talk to Cleo, the parts of your household's information she needs go to Anthropic, the AI behind Cleo, to write the reply. Anthropic doesn't use it to train its models." },
  { icon:"📅", title:"Google Calendar and Gmail", body:"Used only for the features you turn on, and never for ads or AI training. Gmail is read-only: HerNest keeps the dates and to-dos it finds, not your emails." },
  { icon:"📍", title:"Location", body:"Used only when you ask Cleo to find a place near you, and only for that search." },
  { icon:"👧", title:"Your children", body:"Names, birthdays and school details stay in your household and are never used for advertising." },
  { icon:"🗑", title:"You're in control", body:"Disconnect any service in Me, Connections. Delete your account and all its data in Me, Notifications & account." },
];

const LEGAL_LINKS = [
  { title:"Privacy policy", url:"https://gethernest.com/privacy" },
  { title:"Terms of service", url:"https://gethernest.com/terms" },
];

async function openLink(url: string) {
  if (Capacitor.isNativePlatform()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
  } else {
    window.open(url, "_blank", "noopener");
  }
}

function LegalLinks() {
  return <>
    {LEGAL_LINKS.map((l, idx) => (
      <ListRow key={l.url} divider={idx>0} title={l.title} detail={l.url.replace("https://", "")}
        onClick={() => { openLink(l.url).catch(() => toast.error("Couldn't open the page")); }}
        trailing={<ChevronRight size={18} strokeWidth={1.9} color={T.text2} aria-hidden="true" />} />
    ))}
  </>;
}
