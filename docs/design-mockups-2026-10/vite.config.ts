// Throwaway preview harness (not committed): renders the real memory UI with
// fake Firebase so it can be seen without signing in.
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const fakes: Record<string, string> = {
  "/src/core/firebase.ts": path.resolve(__dirname, "fakeFirebase.ts"),
  "/src/core/eventLog.ts": path.resolve(__dirname, "fakeEventLog.ts"),
  "/src/core/householdItems.ts": path.resolve(__dirname, "fakeHouseholdItems.ts"),
};

const swap: Plugin = {
  name: "swap-fakes",
  enforce: "pre",
  async resolveId(source, importer, opts) {
    const r = await this.resolve(source, importer, { ...opts, skipSelf: true });
    if (!r) return null;
    for (const [suffix, fake] of Object.entries(fakes)) if (r.id.endsWith(suffix)) return fake;
    return null;
  },
};

export default defineConfig({
  root: __dirname,
  define: { __BUILD_SHA__: JSON.stringify("preview") },
  plugins: [swap, react()],
  server: { fs: { allow: [path.resolve(__dirname, "../..")] } },
});
