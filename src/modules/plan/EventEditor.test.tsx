// @vitest-environment jsdom
// The sheet that opens when she taps an event added in HerNest: a repeating
// one asks "Just this one" or "All of them" before anything can change.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";

vi.mock("../../core/firebase", () => ({ loadData: vi.fn(), saveData: vi.fn(), db: {}, auth: {} }));
vi.mock("../../core/events", () => ({ bus: { publish: vi.fn(() => Promise.resolve()) } }));
vi.mock("../../core/deviceCalendar", () => ({ deviceCalendarSupported: () => false, deviceCalendarConnected: vi.fn(), readDeviceCalendar: vi.fn() }));

import { EventSheet, EventForm, type EditingEvent } from "./EventEditor";
import { draftFor, emptyDraft, type EventDraft } from "./eventEdits";
import type { CalEvent } from "./useCalendarEvents";

afterEach(cleanup);

const swim: CalEvent = { id: "swim", title: "Swimming", date: "2026-12-08", time: "16:00", source: "manual", allDay: false, child: "Leo", repeat: { days: [2] } };
const haircut: CalEvent = { id: "cut", title: "Haircut", date: "2026-12-09", time: "11:00", source: "manual", allDay: false };
const editingSwim: EditingEvent = { id: "swim", title: "Swimming", date: "2026-12-15", shownDate: "2026-12-15", repeatText: "Every Tuesday", draftFor: s => draftFor(swim, s, "2026-12-15") };
const editingCut: EditingEvent = { id: "cut", title: "Haircut", date: "2026-12-09", shownDate: "2026-12-09", draftFor: s => draftFor(haircut, s) };

function open(editing: EditingEvent) {
  const onSave = vi.fn(), onRemove = vi.fn(), onClose = vi.fn();
  render(<EventSheet editing={editing} names={["Maya", "Leo"]} onSave={onSave} onRemove={onRemove} onClose={onClose} />);
  return { onSave, onRemove, onClose };
}
const click = async (text: string) => { await act(async () => { fireEvent.click(screen.getByText(text)); }); };

describe("EventSheet", () => {
  it("a repeating event asks first: just this one, or all of them", async () => {
    const { onSave, onRemove } = open(editingSwim);
    expect(screen.getByText("Every Tuesday")).toBeTruthy();
    expect(screen.getByText(/This one repeats\. Do you want to change or remove just Tuesday, Dec 15, or all of them\?/)).toBeTruthy();
    expect(screen.queryByText("Save")).toBeNull();                      // nothing can change before she chooses
    expect(onSave).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("just this one: only the name, day and time; Save and Remove act on that day only", async () => {
    const { onSave, onRemove } = open(editingSwim);
    await click("Just this one");
    expect(screen.getByText(/Only Tuesday, Dec 15 changes\. The other days stay as they are\./)).toBeTruthy();
    expect(screen.queryByText("Repeats")).toBeNull();
    expect(screen.queryByText("Who is it for? (optional)")).toBeNull();
    fireEvent.change(screen.getByLabelText("Time (optional)"), { target: { value: "17:30" } });
    await click("Save");
    expect(onSave).toHaveBeenCalledWith("this", expect.objectContaining({ date: "2026-12-15", time: "17:30", repeat: "never" }));
    await click("Remove just this one");
    expect(onRemove).toHaveBeenCalledWith("this");
  });

  it("all of them: the whole series, with its repeat choices and who it's for", async () => {
    const { onSave, onRemove } = open(editingSwim);
    await click("All of them");
    expect(screen.getByText("Repeats")).toBeTruthy();
    expect(screen.getByText("Every week on").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText("Tuesday").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/Every Tuesday, starting Tue, Dec 8, with no end date\./)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText("Thursday")); });
    await click("Save");
    expect(onSave).toHaveBeenCalledWith("all", expect.objectContaining({ repeat: "weekly", days: [2, 4], who: "Leo" }));
    await click("Remove all of them");
    expect(onRemove).toHaveBeenCalledWith("all");
  });

  it("a single event opens straight on the form, and can be made to repeat", async () => {
    const { onSave, onRemove, onClose } = open(editingCut);
    expect(screen.queryByText(/This one repeats/)).toBeNull();
    await click("Every weekday");
    expect(screen.getByText(/Every weekday, starting Wed, Dec 9, with no end date\./)).toBeTruthy();
    await click("Save");
    expect(onSave).toHaveBeenCalledWith("single", expect.objectContaining({ title: "Haircut", repeat: "weekdays" }));
    await click("Remove from calendar");
    expect(onRemove).toHaveBeenCalledWith("single");
    await click("Cancel");
    expect(onClose).toHaveBeenCalled();
  });

  it("can't be saved without a name, and uses no em dash anywhere", async () => {
    open(editingCut);
    fireEvent.change(screen.getByLabelText("What's happening?"), { target: { value: " " } });
    expect((screen.getByText("Save").closest("button") as HTMLButtonElement).disabled).toBe(true);
    await click("Every day");
    expect(document.body.textContent).not.toMatch(/—/);
  });
});

describe("EventForm (adding)", () => {
  function Harness({ onDraft }: { onDraft: (d: EventDraft) => void }) {
    return <EventForm draft={emptyDraft("2026-12-05")} onChange={onDraft} names={[]} />;
  }
  it("offers Never, Every weekday, Every week on and Every day; picking weekly starts on the day of the date", () => {
    const onDraft = vi.fn();
    render(<Harness onDraft={onDraft} />);
    for (const label of ["Never", "Every weekday", "Every week on", "Every day"]) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByLabelText("Ends (optional)")).toBeNull();      // no end date until it repeats
    fireEvent.click(screen.getByText("Every week on"));
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ repeat: "weekly", days: [6] }));   // 5 Dec 2026 is a Saturday
  });
});
