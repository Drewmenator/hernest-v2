// Setup ends with Cleo doing one real thing: offered, done through the
// app's own writes, shown with Undo, always skippable, first run only.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";

const state = vi.hoisted(() => ({ user: { uid: "u1", email: "a@b.c" }, profile: null as Record<string, unknown> | null, setProfile: () => {}, setActiveTab: vi.fn() }));
vi.mock("../../core/store", () => ({ useStore: Object.assign(() => state, { getState: () => state }) }));
vi.mock("../../core/firebase", () => ({
  saveData: vi.fn(() => Promise.resolve()),
  loadData: vi.fn(() => Promise.resolve({ events: [{ id: "old", title: "Dentist", date: "2026-01-01" }] })),
}));
vi.mock("../../core/householdItems", () => ({ createItem: vi.fn(() => Promise.resolve()), removeItem: vi.fn(() => Promise.resolve()), listItems: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../core/events", () => ({ bus: { publish: vi.fn(() => Promise.resolve()) } }));
vi.mock("../../core/localNotifications", () => ({ ensureReminderPermission: vi.fn(() => Promise.resolve(null)) }));
vi.mock("../../core/upcomingEvents", () => ({ loadUpcomingEvents: vi.fn(() => Promise.resolve([])), eventsInWindow: () => [] }));
vi.mock("../../shared/utils/money", () => ({ getCurrency: () => "USD", currencySymbol: () => "$", formatMoney: (n: number) => `$${n}` }));

import { saveData, loadData } from "../../core/firebase";
import { createItem, removeItem, listItems } from "../../core/householdItems";
import { CleoSetupScreen } from "./OnboardingScreen";

Element.prototype.scrollIntoView = vi.fn();
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); state.profile = null; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const tick = (ms = 1500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function answer(text: string) {
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
  await tick();
}

// Name, kids, what's weighing on her: the questions before the offer.
async function reachOffer(onComplete = vi.fn(), kids = "no kids", challenge = "money") {
  render(<CleoSetupScreen onComplete={onComplete} />);
  await tick();
  await answer("Jess");
  await answer(kids);
  if (kids !== "no kids") { fireEvent.click(screen.getByText("Continue")); await tick(); }
  await answer(challenge);
  return onComplete;
}

const profileWrites = () => vi.mocked(saveData).mock.calls.filter(c => c[1] === "profile").map(c => c[2] as Record<string, unknown>);

const lastProfileWrite = () => { const w = profileWrites(); return w[w.length - 1]; };

const CON_ED = [{ id: "b1", name: "Con Ed", cadence: "monthly", dueDay: 10 }] as unknown as Awaited<ReturnType<typeof listItems>>;

describe("the first thing Cleo does", () => {
  it("offers two or three things once the questions are done, with a way out", async () => {
    const onComplete = await reachOffer();
    expect(screen.getByText(/let me take one thing off your plate/)).toBeTruthy();
    expect(screen.getByText("Keep track of your next bill")).toBeTruthy();
    expect(screen.getByText("Plan tomorrow")).toBeTruthy();
    expect(screen.queryByText("Add the school run to your calendar")).toBeNull(); // no kids
    expect(screen.getByText("Maybe later")).toBeTruthy();
    // Onboarding is already finished: the offer never holds it up.
    expect(profileWrites()[0]).toMatchObject({ name: "Jess", onboardedAt: expect.any(Number) });
    await tick(5000);
    expect(onComplete).not.toHaveBeenCalled(); // waits for her, doesn't yank her away
  });

  it("'Maybe later' goes straight in and is remembered", async () => {
    const onComplete = await reachOffer();
    fireEvent.click(screen.getByText("Maybe later"));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(lastProfileWrite()).toMatchObject({ firstThing: { kind: "skipped" } });
    expect(createItem).not.toHaveBeenCalled();
  });

  it("adds a bill the way Bills does, shows it with Undo, and Undo removes it", async () => {
    const onComplete = await reachOffer();
    fireEvent.click(screen.getByText("Keep track of your next bill"));
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "Rent" } });
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: "1200" } });
    fireEvent.change(screen.getByLabelText("Due day"), { target: { value: "3" } });
    fireEvent.click(screen.getByText("Add this bill"));
    await tick();

    expect(createItem).toHaveBeenCalledWith("u1", "bills", expect.objectContaining({ name: "Rent", amount: 1200, cadence: "monthly", dueDay: 3 }));
    expect(screen.getByText(/^Done\. Rent, \$1200, due on the 3rd of each month\./)).toBeTruthy();
    expect(screen.queryByText(/remind you/)).toBeNull(); // no alerts on this device, so no promise
    expect(lastProfileWrite()).toMatchObject({ firstThing: { kind: "bill" } });
    expect(screen.getByText("Open HerNest")).toBeTruthy();

    const id = (vi.mocked(createItem).mock.calls[0][2] as { id: string }).id;
    fireEvent.click(screen.getByText("Undo"));
    await tick();
    expect(removeItem).toHaveBeenCalledWith("u1", "bills", id);
    expect(screen.getByText("Removed")).toBeTruthy();
    expect(screen.queryByText("Undo")).toBeNull();
    expect(screen.getByText("Plan tomorrow")).toBeTruthy(); // she can pick another, or leave
    expect(lastProfileWrite()).toMatchObject({ firstThing: { kind: "skipped" } });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("adds the school run to the saved calendar without losing what's there", async () => {
    const onComplete = await reachOffer(vi.fn(), "Emma 8", "mornings");
    fireEvent.click(screen.getByText("Add the school run to your calendar"));
    fireEvent.change(screen.getByLabelText("Time you leave"), { target: { value: "08:15" } });
    fireEvent.click(screen.getByText("Add the school run"));
    await tick();

    const write = vi.mocked(saveData).mock.calls.find(c => c[1] === "calendar")![2] as { events: Array<Record<string, unknown>> };
    expect(loadData).toHaveBeenCalledWith("u1", "calendar");
    expect(write.events).toHaveLength(2);          // what was there, plus ONE repeating event
    expect(write.events[0]).toMatchObject({ id: "old" });
    expect(write.events[1]).toMatchObject({ title: "School run", time: "08:15", source: "manual", child: "Emma", repeat: { days: [1, 2, 3, 4, 5] } });
    expect(typeof write.events[1].createdAt).toBe("number");
    expect(screen.getByText(/School run at 8:15am, every weekday, starting/)).toBeTruthy();
    expect(screen.queryByText(/four weeks/)).toBeNull();

    fireEvent.click(screen.getByText("Open HerNest"));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(lastProfileWrite()).toMatchObject({ firstThing: { kind: "school_run" } });
  });

  it("Undo takes the one school run event back off the calendar and keeps the rest", async () => {
    await reachOffer(vi.fn(), "Emma 8", "mornings");
    fireEvent.click(screen.getByText("Add the school run to your calendar"));
    fireEvent.change(screen.getByLabelText("Time you leave"), { target: { value: "08:15" } });
    fireEvent.click(screen.getByText("Add the school run"));
    await tick();
    const write = vi.mocked(saveData).mock.calls.find(c => c[1] === "calendar")![2] as { events: Array<{ id: string }> };
    vi.mocked(loadData).mockResolvedValueOnce({ events: write.events } as never);
    fireEvent.click(screen.getByText("Undo"));
    await tick();
    const after = vi.mocked(saveData).mock.calls.filter(c => c[1] === "calendar").pop()![2] as { events: Array<{ id: string }> };
    expect(after.events.map(e => e.id)).toEqual(["old"]);
    expect(screen.getByText("Removed")).toBeTruthy();
  });

  it("makes a task for tomorrow from the one thing she names", async () => {
    await reachOffer(vi.fn(), "no kids", "I forget things");
    fireEvent.click(screen.getByText("Plan tomorrow"));
    await tick();
    fireEvent.change(screen.getByLabelText("One thing to remember tomorrow"), { target: { value: "Sign the slip" } });
    fireEvent.click(screen.getByText("Put it on my list"));
    await tick();
    const task = vi.mocked(createItem).mock.calls[0][2] as Record<string, unknown>;
    expect(vi.mocked(createItem).mock.calls[0][1]).toBe("tasks");
    expect(task).toMatchObject({ title: "Sign the slip", status: "pending", userConfirmed: true });
    expect(task).not.toHaveProperty("remindAt"); // alerts are off here
    expect(screen.getByText(/"Sign the slip" is on your list for tomorrow\. It will be waiting in Plan/)).toBeTruthy();
  });

  it("a bill the household already has is not added twice: Cleo says so and offers Bills", async () => {
    vi.mocked(listItems).mockResolvedValueOnce(CON_ED);
    const onComplete = await reachOffer();
    fireEvent.click(screen.getByText("Keep track of your next bill"));
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: " coned " } });
    fireEvent.click(screen.getByText("Add this bill"));
    await tick();

    expect(createItem).not.toHaveBeenCalled();
    expect(screen.getByText("Con Ed is already in Bills, due on the 10th of each month, so I haven't added it a second time. Want to open Bills and take a look?")).toBeTruthy();
    expect(screen.queryByText("Undo")).toBeNull();          // nothing was added, nothing to undo
    expect(screen.getByText("Add a different bill")).toBeTruthy();
    expect(screen.getByText("Pick something else")).toBeTruthy();

    fireEvent.click(screen.getByText("Open Bills"));
    expect(state.setActiveTab).toHaveBeenCalledWith("budget");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("a different bill still goes in, and a slow check never holds it up", async () => {
    vi.mocked(listItems).mockResolvedValueOnce(CON_ED);
    await reachOffer();
    fireEvent.click(screen.getByText("Keep track of your next bill"));
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "Rent" } });
    fireEvent.click(screen.getByText("Add this bill"));
    await tick();
    expect(createItem).toHaveBeenCalledWith("u1", "bills", expect.objectContaining({ name: "Rent" }));
    cleanup(); vi.clearAllMocks();

    vi.mocked(listItems).mockImplementationOnce(() => new Promise(() => {}));
    await reachOffer();
    fireEvent.click(screen.getByText("Keep track of your next bill"));
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "Rent" } });
    fireEvent.click(screen.getByText("Add this bill"));
    await tick(4000);
    expect(createItem).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Open HerNest")).toBeTruthy();
  });

  it("still finishes when a save never answers (offline)", async () => {
    vi.mocked(createItem).mockImplementationOnce(() => new Promise(() => {}));
    await reachOffer();
    fireEvent.click(screen.getByText("Keep track of your next bill"));
    fireEvent.change(screen.getByLabelText("Bill"), { target: { value: "Rent" } });
    fireEvent.click(screen.getByText("Add this bill"));
    await tick(5000);
    expect(screen.getByText(/You're offline right now/)).toBeTruthy();
    expect(screen.getByText("Open HerNest")).toBeTruthy();
  });

  it("someone who already has a profile never sees the offer (setup re-run from Settings)", async () => {
    state.profile = { name: "Jess", onboardedAt: 1 };
    const onComplete = await reachOffer();
    expect(screen.queryByText(/one thing off your plate/)).toBeNull();
    expect(screen.queryByText("Maybe later")).toBeNull();
    await tick(3000);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
