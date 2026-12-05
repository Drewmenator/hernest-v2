// ─── "You" menu ────────────────────────────────────────────────────
// Lives inside the Me tab (the "You" view); the picture in Today's header
// is a shortcut to it. Everything that is set up once and rarely browsed:
// profile, family, connections, settings, Extras.
import React from "react";
import { Card } from "../../shared/components";
import { T, F, rem } from "../../config/theme";
import { useStore } from "../../core/store";
import { setTripsEnabled, useTripsEnabled } from "./extras";
import { trackEvent } from "../../core/analytics";
import { CircleUser, House, Link2, Bell, Sparkle, Plane, Lock } from "lucide-react";

const ROWS: { tab: string; label: string; sub: string; icon: React.ReactNode }[] = [
  { tab: "profile",     label: "About you",               sub: "Your details and what matters to you", icon: <CircleUser size={18} strokeWidth={1.9} aria-hidden="true" /> },
  { tab: "family",      label: "Your family",             sub: "Partner, kids and the people you care for", icon: <House size={18} strokeWidth={1.9} aria-hidden="true" /> },
  { tab: "connections", label: "Connections",             sub: "Calendars, ring, email", icon: <Link2 size={18} strokeWidth={1.9} aria-hidden="true" /> },
  { tab: "settings",    label: "Notifications & account", sub: "Reminders, currency, sign out, delete account", icon: <Bell size={18} strokeWidth={1.9} aria-hidden="true" /> },
  { tab: "memory",      label: "What Cleo knows",         sub: "See or remove what she remembers", icon: <Sparkle size={18} strokeWidth={1.9} aria-hidden="true" /> },
];

export function Avatar({ size = 40 }: { size?: number }) {
  const profile = useStore(s => s.profile);
  const name = profile?.name?.trim() || "";
  const pic = profile?.avatar && /^https?:\/\//.test(profile.avatar) ? profile.avatar : null;
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: "50%", flexShrink: 0, overflow: "hidden",
      display: "flex", alignItems: "center", justifyContent: "center",
      background: `linear-gradient(135deg,${T.gold},${T.goldText})`, color: T.onAction,
      fontFamily: F.serif, letterSpacing: "-0.02em", fontWeight: 700, fontSize: size * 0.45 }}>
      {pic ? <img src={pic} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : (name[0]?.toUpperCase() || <Sparkle size={size * 0.45} strokeWidth={1.9} aria-hidden="true" />)}
    </span>
  );
}

export function YouMenu() {
  const uid = useStore(s => s.user?.uid);
  const name = useStore(s => s.profile?.name);
  const setActiveTab = useStore(s => s.setActiveTab);
  const tripsOn = useTripsEnabled();

  const go = (tab: string) => setActiveTab(tab);
  const toggleTrips = () => {
    if (!uid) return;
    const next = !tripsOn;
    trackEvent("extras_trips_toggled", { on: next });
    setTripsEnabled(uid, next).catch(() => {});
  };

  const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "12px 4px", background: "none", border: "none", borderBottom: `1px solid ${T.linen}`, cursor: "pointer", textAlign: "left", minHeight: 52, touchAction: "manipulation" };
  const label: React.CSSProperties = { fontFamily: F.sans, fontSize: rem(14), fontWeight: 600, color: T.esp, margin: 0 };
  const sub: React.CSSProperties = { fontFamily: F.sans, fontSize: rem(12), color: T.taupe, margin: "1px 0 0" };
  const icon: React.CSSProperties = { width: 32, height: 32, borderRadius: 10, background: T.goldP, color: T.goldText, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, flexShrink: 0 };

  return (
    <div style={{ animation: "fadeUp .35s ease both" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "4px 0 12px" }}>
        <Avatar size={48} />
        <p style={{ fontFamily: F.serif, letterSpacing: "-0.02em", fontWeight: 700, fontSize: rem(24), color: T.esp, margin: 0, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{name || "You"}</p>
      </div>

      <Card style={{ padding: "4px 16px" }}>
        {ROWS.map((r, i) => (
          <button key={r.tab} style={{ ...row, borderBottom: i < ROWS.length - 1 ? row.borderBottom : "none" }} onClick={() => go(r.tab)}>
            <span style={icon}>{r.icon}</span>
            <span style={{ flex: 1 }}><p style={label}>{r.label}</p><p style={sub}>{r.sub}</p></span>
            <span aria-hidden="true" style={{ color: T.taupe, fontSize: rem(16) }}>›</span>
          </button>
        ))}
      </Card>

      <p style={{ fontFamily: F.sans, fontSize: rem(14), fontWeight: 600, color: T.taupe, margin: "18px 4px 8px" }}>Extras</p>
      <Card style={{ padding: "4px 16px" }}>
        <div style={{ ...row, cursor: "default" }}>
          <span style={icon}><Plane size={18} strokeWidth={1.9} aria-hidden="true" /></span>
          <span style={{ flex: 1 }}>
            <p style={label}>Trips</p>
            <p style={sub}>{tripsOn ? <>Shows upcoming trips on Today · <button onClick={() => go("trips")} style={{ background: "none", border: "none", padding: 0, color: T.goldText, fontWeight: 700, fontSize: rem(12), cursor: "pointer" }}>Open Trips</button></> : "Plan trips, packing lists and travel days"}</p>
          </span>
          <button role="switch" aria-checked={tripsOn} aria-label="Trips" onClick={toggleTrips}
            style={{ width: 48, height: 28, borderRadius: 28, border: "none", padding: 3, cursor: "pointer", background: tripsOn ? T.sage : T.linen, transition: "background .2s", flexShrink: 0 }}>
            <span style={{ display: "block", width: 22, height: 22, borderRadius: "50%", background: T.surface, transform: tripsOn ? "translateX(20px)" : "none", transition: "transform .2s", boxShadow: "0 1px 3px rgba(0,0,0,.2)" }} />
          </button>
        </div>

        <button style={{ ...row, borderBottom: "none" }} onClick={() => go("privacy")}>
          <span style={icon}><Lock size={18} strokeWidth={1.9} aria-hidden="true" /></span>
          <span style={{ flex: 1 }}><p style={label}>Account & privacy</p><p style={sub}>Partner sharing, export your data, legal</p></span>
          <span aria-hidden="true" style={{ color: T.taupe, fontSize: rem(16) }}>›</span>
        </button>
      </Card>
    </div>
  );
}
