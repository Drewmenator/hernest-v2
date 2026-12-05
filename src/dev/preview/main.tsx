// ─── Design preview ────────────────────────────────────────────────
// Open /preview.html?tab=home|budget|thrive|plan|cleo (add &flat=1 for no texture, &partner=1 for a second adult,
// &textsize=1.35 for a larger phone text size) with
// `npx vite --config vite.preview.config.ts` to see the real screens with a
// made-up household, no sign-in needed (also from the iOS Simulator's
// Safari). Dev only: the app build never includes this file.
import { createRoot } from "react-dom/client";
import { useStore } from "../../core/store";
import { globalStyles } from "../../shared/globalStyles";
import { AppShell } from "../../AppShell";
import { LoginScreen } from "../../modules/auth/LoginScreen";
import { CleoSetupScreen } from "../../modules/onboarding/OnboardingScreen";
import { PREVIEW_UID, PARTNER, PARTNER_UID } from "./sampleData";
import { startAppearance, setAppearance } from "../../shared/appearance";
import { startDynamicType, rootFontSize } from "../../shared/dynamicType";

const params = new URLSearchParams(location.search);
const tab = params.get("tab") || "home";
// ?flat=1 turns the paper texture off, to compare textured and flat.
if (params.get("flat")) document.documentElement.classList.add("hn-flat");
// ?theme=dark|light pins the appearance for screenshots.
// &plan=week|school|meals opens that Plan segment.
if (params.get("plan")) { try { sessionStorage.setItem("hn_plan_tab", params.get("plan")!); } catch { /* private mode */ } }
// &textsize=1.35 shows the screens as they look at a larger phone text size.
const textSize = Number(params.get("textsize"));
if (textSize > 0) document.documentElement.style.fontSize = rootFontSize(textSize); else startDynamicType();
const theme = params.get("theme");
if (theme === "dark" || theme === "light") setAppearance(theme); else startAppearance();
const s = useStore.getState();
s.setUser({ uid: PREVIEW_UID, email: "preview@example.com", displayName: "Jess Rivera" });
s.setProfile({ name: "Jess Rivera", kids: [{ name: "Maya" }, { name: "Leo" }] } as never);
// ?screen=onboarding shows the first-run setup chat (no profile yet).
const firstRun = params.get("screen") === "onboarding";
if (firstRun) s.setProfile(null);
// ?partner=1: a two-adult household (Jess and Sam), to see asks and hand-offs.
if (PARTNER) s.setHousehold({ householdId: PREVIEW_UID, role: "owner", members: [
  { uid: PREVIEW_UID, role: "owner", displayName: "Jess Rivera", joinedAt: 0 },
  { uid: PARTNER_UID, role: "partner", displayName: "Sam Rivera", joinedAt: 0 },
] } as never);
s.setScreen("app");
s.setActiveTab(tab);

createRoot(document.getElementById("root")!).render(
  <>
    <style>{globalStyles}</style>
    {/* ?screen=login shows the sign-in screen instead of the app. */}
    {params.get("screen") === "login" ? <LoginScreen />
      : firstRun ? <CleoSetupScreen onComplete={() => { location.search = "?tab=home"; }} />
      : <AppShell />}
  </>,
);
