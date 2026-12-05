// Cleo adds events to: shows the chosen-for-you default, only offers
// calendars Cleo can write to, and saves a pick.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  savedTarget: vi.fn<(uid: string) => Promise<string | null>>(async () => null),
  googleWriteState: vi.fn(async () => ({ connected: true, canWrite: false })),
  resolveTarget: vi.fn(async () => "hernest"),
  setCleoTarget: vi.fn<(uid: string, t: string) => Promise<void>>(async () => {}),
}));
vi.mock("../../core/cleo/calendarTarget", () => ({
  ...m,
  TARGET_LABEL: { hernest: "HerNest calendar", google: "Google Calendar", apple: "iPhone calendar" },
}));
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
import { CleoTargetPicker } from "./CleoTargetPicker";

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); });

describe("CleoTargetPicker", () => {
  it("shows the default as chosen for you and blocks calendars Cleo can't write to", async () => {
    render(<CleoTargetPicker uid="u1" deviceCal={false} />);
    expect(await screen.findByText(/chosen for you/i)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /hernest calendar/i }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("radio", { name: /google calendar/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/reconnect google/i)).toBeTruthy();
    expect((screen.getByRole("radio", { name: /iphone calendar/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves a pick", async () => {
    m.googleWriteState.mockResolvedValueOnce({ connected: true, canWrite: true });
    render(<CleoTargetPicker uid="u1" deviceCal={true} />);
    const google = await screen.findByRole("radio", { name: /google calendar/i });
    await waitFor(() => expect((google as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(google);
    await waitFor(() => expect(m.setCleoTarget).toHaveBeenCalledWith("u1", "google"));
    await waitFor(() => expect(google.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByText(/chosen for you/i)).toBeNull();
  });

  it("shows a saved pick without the chosen-for-you note", async () => {
    m.savedTarget.mockResolvedValueOnce("apple");
    render(<CleoTargetPicker uid="u1" deviceCal={true} />);
    await waitFor(() => expect(screen.getByRole("radio", { name: /iphone calendar/i }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByText(/chosen for you/i)).toBeNull();
  });
});
