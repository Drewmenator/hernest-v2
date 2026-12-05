// Preview shell: the real screens and tab bar, with fake data and no login.
import React from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "react-hot-toast";
import { useStore } from "../../src/core/store";
import { T, F } from "../../src/config/theme";
import { TabBar } from "../../src/shared/components/TabBar";
import { ErrorBoundary } from "../../src/shared/components/ErrorBoundary";
import { loadData } from "../../src/core/firebase";

const Today = React.lazy(() => import("../../src/modules/home/TodayScreen").then(m => ({ default: m.TodayScreen })));
const Plan = React.lazy(() => import("../../src/modules/plan/PlanScreen").then(m => ({ default: m.PlanScreen })));
const Cleo = React.lazy(() => import("../../src/modules/cleo/CleoScreen").then(m => ({ default: m.CleoScreen })));
const Bills = React.lazy(() => import("../../src/modules/bills/BillsScreen").then(m => ({ default: m.BillsScreen })));
const Me = React.lazy(() => import("../../src/modules/me/MeScreen").then(m => ({ default: m.MeScreen })));
const Briefing = React.lazy(() => import("../../src/modules/briefing/BriefingScreen").then(m => ({ default: m.BriefingScreen })));
const Memory = React.lazy(() => import("../../src/modules/memory/MemoryScreen").then(m => ({ default: m.MemoryScreen })));

const globalCss = `*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}body{background:${T.cream}}
@keyframes fadeUp{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes spin{to{transform:rotate(360deg)}} .hn-skeleton{background:linear-gradient(90deg,#ECE5D6 0%,#F6F1E6 50%,#ECE5D6 100%);background-size:200% 100%;animation:hnShimmer 1.4s ease-in-out infinite} @keyframes hnShimmer{from{background-position:200% 0}to{background-position:-200% 0}} button:active:not(:disabled){transform:scale(.98)} body{font-family:'DM Sans',sans-serif} @keyframes breathe{0%,100%{opacity:.3}50%{opacity:1}}`;

function Shell() {
  const activeTab = useStore(s => s.activeTab);
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    loadData("preview", "profile").then(profile => {
      (useStore as any).setState({ user: { uid: "preview", email: "sam@example.com" }, profile });
      setReady(true);
    });
  }, []);
  if (!ready) return null;
  const screen = (() => {
    switch (activeTab) {
      case "plan": return <Plan />;
      case "cleo": return <Cleo />;
      case "budget": return <Bills />;
      case "me": case "thrive": return <Me segment="wellness" />;
      case "style": return <Me segment="style" />;
      case "briefing": return <Briefing />;
      case "memory": return <Memory />;
      default: return <Today />;
    }
  })();
  return (
    <div style={{ maxWidth: 430, margin: "0 auto", minHeight: "100svh", background: T.cream, position: "relative" }}>
      <div style={{ padding: "16px 20px 120px" }} key={activeTab}>
        <ErrorBoundary><React.Suspense fallback={null}>{screen}</React.Suspense></ErrorBoundary>
      </div>
      <TabBar />
      <Toaster position="bottom-center" toastOptions={{ style: { fontFamily: F.sans, fontSize: 13, background: T.esp, color: "#fff", borderRadius: 20 } }} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<><style>{globalCss}</style><Shell /></>);
