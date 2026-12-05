// Calls the server half of a tool (/api/connectors actions) and always comes
// back with a typed outcome, never a throw.
import { auth } from "../../firebase";
import { timeoutSignal } from "../../timeout";
import type { OutcomeStatus } from "../types";

export interface ServerOutcome { status: OutcomeStatus; message?: string; [k: string]: unknown }

export async function connectorAction(action: string, body: Record<string, unknown>, timeoutMs = 20_000): Promise<ServerOutcome> {
  let token: string | null;
  try { token = (await auth.currentUser?.getIdToken()) || null; } catch { token = null; }
  if (!token) return { status: "permission_required", message: "Not signed in." };
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { status: "provider_unavailable", message: "The phone is offline." };
  }
  try {
    const res = await fetch(`/api/connectors?action=${encodeURIComponent(action)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: timeoutSignal(timeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (data && typeof data.status === "string") return data as ServerOutcome;
    return { status: "provider_unavailable", message: `Server answered ${res.status}.` };
  } catch {
    return { status: "provider_unavailable", message: "Couldn't reach the server." };
  }
}
