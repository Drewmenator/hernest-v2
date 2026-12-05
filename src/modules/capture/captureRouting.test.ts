import { describe, it, expect } from "vitest";
import { planDestinations, resultsFromRun, mergeResults, addResult, captureForItem, becameLine, kindLine, type FiledProposal, type FiledDone } from "./captureRouting";
import type { Reading, CaptureResult } from "./captureTypes";

const TODAY = "2026-12-05";
const reading = (r: Partial<Reading>): Reading => ({ kind: "other", title: "Photo", summary: "", events: [], tasks: [], ...r });

describe("planDestinations: what goes where", () => {
  it("a school flyer becomes calendar cards, one per date still to come", () => {
    const d = planDestinations(reading({
      kind: "flyer",
      events: [
        { title: "Winter concert", date: "2026-12-12", start: "18:00", end: "19:30", location: "School hall" },
        { title: "Bake sale", date: "2026-12-01" },                       // already gone
        { title: "Winter Concert", date: "2026-12-12", start: "18:00" }, // printed twice
        { title: "Last day of term", date: "2026-12-18" },
      ],
    }), TODAY);
    expect(d.map(x => x.kind)).toEqual(["event", "event"]);
    expect(d[0]).toMatchObject({ tool: "create_calendar_event", input: { title: "Winter concert", date: "2026-12-12", start: "18:00", end: "19:30", location: "School hall" } });
    expect(d[1].kind === "event" && d[1].input).toEqual({ title: "Last day of term", date: "2026-12-18" });
  });

  it("an end time is only kept after a start time", () => {
    const d = planDestinations(reading({ kind: "appointment", events: [{ title: "Dentist", date: "2026-12-09", start: "15:00", end: "14:00" }] }), TODAY);
    expect(d[0].kind === "event" && d[0].input).toEqual({ title: "Dentist", date: "2026-12-09", start: "15:00" });
  });

  it("a permission slip becomes a School task with its deadline, plus the trip itself", () => {
    const d = planDestinations(reading({
      kind: "permission_slip",
      events: [{ title: "Class trip to the zoo", date: "2026-12-16", start: "09:00" }],
      tasks: [{ title: "Return the zoo trip permission slip", dueDate: "2026-12-11" }],
    }), TODAY);
    expect(d.map(x => x.kind)).toEqual(["event", "task"]);
    expect(d[1]).toMatchObject({ tool: "add_task", input: { title: "Return the zoo trip permission slip", dueDate: "2026-12-11", category: "School" } });
  });

  it("a permission slip with nothing else read still gets its one job", () => {
    const d = planDestinations(reading({ kind: "permission_slip" }), TODAY);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: "task", input: { title: "Sign and return the permission slip", category: "School" } });
  });

  it("a deadline already past is dropped, the task is kept", () => {
    const d = planDestinations(reading({ kind: "flyer", tasks: [{ title: "Pay the trip fee", dueDate: "2026-11-30" }] }), TODAY);
    expect(d[0].kind === "task" && d[0].input).toEqual({ title: "Pay the trip fee", category: "School" });
  });

  it("a party invite becomes the party plus an optional gift task the day before", () => {
    const d = planDestinations(reading({
      kind: "invite", giftFor: "Leo",
      events: [{ title: "Leo's 7th birthday party", date: "2026-12-20", start: "14:00" }],
      tasks: [{ title: "RSVP to Leo's mum", dueDate: "2026-12-13" }],
    }), TODAY);
    expect(d.map(x => x.kind)).toEqual(["event", "task", "task"]);
    const gift = d[2];
    expect(gift).toMatchObject({ key: "task:gift", optional: true, input: { title: "Get a gift for Leo", dueDate: "2026-12-19", category: "family" } });
    expect(d[1].kind === "task" && d[1].optional).toBeFalsy();
  });

  it("no second gift task when the invite already asked for one, and none for a party already gone", () => {
    const withGift = planDestinations(reading({
      kind: "invite", events: [{ title: "Baby shower", date: "2026-12-20" }], tasks: [{ title: "Bring a gift for the baby" }],
    }), TODAY);
    expect(withGift.filter(x => x.kind === "task")).toHaveLength(1);
    const past = planDestinations(reading({ kind: "invite", events: [{ title: "Party", date: "2026-12-01" }] }), TODAY);
    expect(past).toEqual([]);
  });

  it("a party tomorrow: the gift task has no date in the past", () => {
    const d = planDestinations(reading({ kind: "invite", events: [{ title: "Party", date: TODAY }] }), TODAY);
    expect(d[1].kind === "task" && d[1].input).toEqual({ title: "Get a gift for the party", category: "family" });
  });

  it("a bill goes to the Bills form and nowhere else", () => {
    const d = planDestinations(reading({
      kind: "bill",
      bill: { name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" },
      events: [{ title: "Water bill due", date: "2026-12-15" }],
      tasks: [{ title: "Pay the water bill", dueDate: "2026-12-15" }],
    }), TODAY);
    expect(d).toEqual([{ key: "bill:0", kind: "bill", label: "Bill: City Water", draft: { name: "City Water", amount: 84.2, cadence: "once", dueDate: "2026-12-15" } }]);
  });

  it("nothing readable means nothing offered", () => {
    expect(planDestinations(reading({}), TODAY)).toEqual([]);
  });

  it("a long flyer is capped", () => {
    const events = Array.from({ length: 12 }, (_, i) => ({ title: `Game ${i}`, date: `2026-12-${String(10 + i).padStart(2, "0")}` }));
    const tasks = Array.from({ length: 9 }, (_, i) => ({ title: `Bring thing ${i}` }));
    const d = planDestinations(reading({ kind: "flyer", events, tasks }), TODAY);
    expect(d.filter(x => x.kind === "event")).toHaveLength(6);
    expect(d.filter(x => x.kind === "task")).toHaveLength(4);
  });
});

describe("provenance: what a capture became", () => {
  const proposals: FiledProposal[] = [
    { id: "p1", tool: "create_calendar_event", state: "done", title: "Winter concert", idempotencyKey: "r:p1", input: { title: "Winter concert", target: "google" },
      outcome: { status: "ok", data: { eventId: "g_1" }, undo: { input: { target: "google", id: "g_1" } } } },
    { id: "p2", tool: "create_calendar_event", state: "done", title: "Trip", idempotencyKey: "r:p2", input: { title: "Trip", target: "hernest" },
      outcome: { status: "ok", undo: { input: { target: "hernest", id: "ev_2" } } } },
    { id: "p3", tool: "add_task", state: "done", title: "Task: Return the slip", idempotencyKey: "r:p3", input: { title: "Return the slip" },
      outcome: { status: "ok", data: { taskId: "t_3" } } },
    { id: "p4", tool: "add_task", state: "pending", title: "Task: Get a gift", idempotencyKey: "r:p4", input: { title: "Get a gift" } },
    { id: "p5", tool: "add_task", state: "declined", title: "Task: RSVP", idempotencyKey: "r:p5", input: { title: "RSVP" } },
  ];
  const done: FiledDone[] = [{ id: "r:p1" }, { id: "r:p2" }, { id: "r:p3" }];

  it("only approved things count, each with the id of what was created", () => {
    expect(resultsFromRun(proposals, done, 5)).toEqual([
      { kind: "event", id: "g_1", title: "Winter concert", where: "Google Calendar", at: 5 },
      { kind: "event", id: "ev_2", title: "Trip", where: "HerNest calendar", at: 5 },
      { kind: "task", id: "t_3", title: "Return the slip", where: "Plan", at: 5 },
    ]);
  });

  it("an Undo takes the link away again", () => {
    const after = resultsFromRun(proposals, [{ id: "r:p1", undone: true }, { id: "r:p2" }, { id: "r:p3" }], 5);
    expect(after.map(r => r.id)).toEqual(["ev_2", "t_3"]);
  });

  it("merging keeps a bill added from the Bills form and the first-filed time", () => {
    const bill: CaptureResult = { kind: "bill", id: "b_1", title: "City Water", where: "Bills", at: 1 };
    const first = mergeResults([bill], resultsFromRun(proposals, done, 5), ["event", "task"]);
    expect(first.map(r => r.id)).toEqual(["b_1", "g_1", "ev_2", "t_3"]);
    const again = mergeResults(first, resultsFromRun(proposals, [{ id: "r:p1", undone: true }, { id: "r:p2" }, { id: "r:p3" }], 99), ["event", "task"]);
    expect(again).toEqual([bill, first[2], first[3]]);
    expect(again[1].at).toBe(5);
  });

  it("addResult never lists the same thing twice", () => {
    const r: CaptureResult = { kind: "bill", id: "b_1", title: "City Water", at: 1 };
    expect(addResult(addResult([], r), { ...r, at: 9 })).toEqual([r]);
  });

  it("finds the photo a task, bill or event came from", () => {
    const captures = [
      { id: "cap_a", results: [{ kind: "task" as const, id: "t_3", title: "Return the slip", at: 1 }] },
      { id: "cap_b", results: [{ kind: "event" as const, id: "g_1", title: "Concert", at: 1 }] },
    ];
    expect(captureForItem(captures, "task", "t_3")?.id).toBe("cap_a");
    expect(captureForItem(captures, "event", "g_1")?.id).toBe("cap_b");
    expect(captureForItem(captures, "bill", "t_3")).toBeUndefined();   // same id, different kind
  });
});

describe("the Fridge Door list line", () => {
  const r = (kind: CaptureResult["kind"], id: string): CaptureResult => ({ kind, id, title: id, at: 1 });
  it("says what it became in plain words", () => {
    expect(becameLine({ status: "ready", offered: 3, results: [r("event", "1"), r("event", "2"), r("task", "3")] })).toBe("Became 2 events and a task");
    expect(becameLine({ status: "ready", offered: 1, results: [r("event", "1")] })).toBe("Became an event");
    expect(becameLine({ status: "ready", offered: 3, results: [r("event", "1"), r("task", "2"), r("bill", "3")] })).toBe("Became an event, a task and a bill");
  });
  it("covers reading, unread, nothing added and nothing to file", () => {
    expect(becameLine({ status: "reading", offered: 0, results: [] })).toBe("Cleo is reading it");
    expect(becameLine({ status: "unread", offered: 0, results: [] })).toMatch(/couldn't read/);
    expect(becameLine({ status: "ready", offered: 2, results: [] })).toBe("Nothing added yet");
    expect(becameLine({ status: "ready", offered: 0, results: [] })).toBe("Saved. Nothing to file.");
    expect(becameLine({ status: "ready", offered: 1, results: [], bill: { name: "Water", cadence: "once" } })).toMatch(/bill, waiting/);
  });
  it("names the kind with the right article", () => {
    expect(kindLine("invite")).toBe("Looks like an invitation");
    expect(kindLine("permission_slip")).toBe("Looks like a permission slip");
    expect(kindLine("appointment")).toBe("Looks like an appointment");
    expect(kindLine("other")).toBe("Here's what I found");
  });
  it("no em dashes anywhere in the copy", () => {
    const lines = [kindLine("flyer"), becameLine({ status: "unread", offered: 0, results: [] }), becameLine({ status: "ready", offered: 0, results: [] })];
    expect(lines.join(" ")).not.toMatch(/\u2014/);
  });
});
