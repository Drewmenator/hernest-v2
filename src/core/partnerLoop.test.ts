import { describe, it, expect } from "vitest";
import {
  loopItems, askedByMe, askedOfMe, askerLine, partnerLine, askerStatus, loopDetail, whenLabel,
  suggestBundle, keywords, buildHandoff, acceptAll, declineAll, takeBackAll, askAgainAll, finishesHandoff,
  DONE_VISIBLE_MS, BUNDLE_MAX, type HandoffLead,
} from "./partnerLoop";
import { proposeTask, acceptTask, completeTask, taskIsFor, NO_ANSWER_MS, type OwnedTask } from "./taskOwnership";

const ALEX = { uid: "alex", name: "Alex" };
const SAM = { uid: "sam", name: "Sam" };
const NOW = new Date(2026, 11, 8, 16, 0).getTime();   // Tue Dec 8 2026, 4:00 PM
const HOUR = 3600000;
const ask = (id: string, title: string, extra: Partial<OwnedTask> = {}): OwnedTask =>
  ({ ...proposeTask({ id, title, status: "pending" }, ALEX, SAM, NOW - HOUR), ...extra });

let n = 0;
const newId = () => `id${++n}`;
const dentist: HandoffLead = { kind: "event", title: "Leo's dentist", date: "2026-12-10", time: "15:00", eventId: "ev1" };

describe("the loop, both ways", () => {
  const waiting = ask("t1", "Pick up the kids Friday");
  it("waiting: the asker sees Asked Sam, the partner sees Alex asked you", () => {
    const [mine] = askedByMe([waiting], "alex", NOW);
    expect(askerLine(mine)).toBe("Asked Sam: Pick up the kids Friday");
    expect(askerStatus(mine, NOW)).toEqual({ label: "Waiting for Sam", tone: "waiting" });
    const [theirs] = askedOfMe([waiting], "sam", NOW);
    expect(partnerLine(theirs)).toBe("Alex asked you: Pick up the kids Friday");
    expect(theirs.status).toBe("waiting");
    expect(askedOfMe([waiting], "alex", NOW)).toEqual([]);
    expect(askedByMe([waiting], "sam", NOW)).toEqual([]);
  });
  it("no answer after two days is flagged for the asker", () => {
    const [it] = askedByMe([{ ...waiting, proposedAt: NOW - NO_ANSWER_MS - 1 }], "alex", NOW);
    expect(it.stale).toBe(true);
    expect(askerStatus(it, NOW)).toEqual({ label: "No answer yet", tone: "warn" });
  });
  it("on it: stays on the partner's side until done", () => {
    const on = acceptTask(waiting, "sam", NOW - 60000)!;
    expect(askerStatus(askedByMe([on], "alex", NOW)[0], NOW).label).toBe("Sam is on it");
    expect(askedOfMe([on], "sam", NOW)[0].status).toBe("onIt");
  });
  it("done: the asker sees when, the partner's line is gone", () => {
    const done = completeTask(waiting, SAM, new Date(2026, 11, 8, 15, 10).getTime())!;
    const [it] = askedByMe([done], "alex", NOW);
    expect(it.status).toBe("done");
    expect(askerStatus(it, NOW)).toEqual({ label: "Done today at 3:10 PM", tone: "done" });
    expect(askedOfMe([done], "sam", NOW)).toEqual([]);
  });
  it("a finished ask leaves the asker's list after two days", () => {
    const done = completeTask(waiting, SAM, NOW - DONE_VISIBLE_MS - 1)!;
    expect(askedByMe([done], "alex", NOW)).toEqual([]);
  });
  it("can't do it: back with the asker, with the note; gone from the partner", () => {
    const [no] = declineAll([waiting], "sam", NOW, "Working late Friday");
    const [it] = askedByMe([no], "alex", NOW);
    expect(askerStatus(it, NOW)).toEqual({ label: "Sam can't do it", tone: "warn" });
    expect(it.declineNote).toBe("Working late Friday");
    expect(askedOfMe([no], "sam", NOW)).toEqual([]);
  });
  it("plain tasks and tasks for yourself are not part of the loop", () => {
    expect(loopItems([{ id: "p", title: "Mine" }, { id: "q", title: "x", createdBy: "alex" }], NOW)).toEqual([]);
  });
  it("orders the asker's list: needs her first, finished last", () => {
    const tasks = [
      completeTask(ask("d", "done one"), SAM, NOW - HOUR)!,
      acceptTask(ask("o", "on it"), "sam", NOW)!,
      ask("w", "waiting"),
      declineAll([ask("n", "no")], "sam", NOW)[0],
    ];
    expect(askedByMe(tasks, "alex", NOW).map(i => i.key)).toEqual(["n", "w", "o", "d"]);
  });
});

describe("whenLabel", () => {
  it("says today, yesterday, then the date", () => {
    expect(whenLabel(new Date(2026, 11, 8, 9, 0).getTime(), NOW)).toBe("today at 9 AM");
    expect(whenLabel(new Date(2026, 11, 7, 23, 59).getTime(), NOW)).toBe("yesterday at 11:59 PM");
    expect(whenLabel(new Date(2026, 11, 1, 12, 0).getTime(), NOW)).toBe("on Tue, Dec 1");
    expect(whenLabel(undefined, NOW)).toBe("");
  });
});

describe("what goes with a situation", () => {
  const tasks: OwnedTask[] = [
    { id: "a", title: "Fill in the dentist forms" },
    { id: "b", title: "Pick up Leo from school", dueDate: "2026-12-10" },
    { id: "c", title: "Renew car insurance", dueDate: "2026-12-09" },
    { id: "d", title: "Buy milk" },
    { id: "e", title: "Leo dentist copay", status: "completed" },
    { id: "f", title: "Dentist follow-up", assigneeUid: "sam", state: "accepted" },
    { id: "g", title: "Cleo's dentist idea", ...{ userConfirmed: false } },
  ];
  it("pulls the words that matter from a title", () => {
    expect(keywords("Leo's dentist appointment")).toEqual(["leo", "dentist"]);
  });
  it("ticks tasks about the same thing; a shared name or a nearby date is only offered", () => {
    const out = suggestBundle(dentist, tasks, { names: ["Leo Rivera", "Maya"] });
    expect(out.map(x => [x.task.id, x.picked])).toEqual([["a", true], ["b", false], ["c", false]]);
    // Without the family's names, "Leo" counts like any other word.
    expect(suggestBundle(dentist, tasks).find(x => x.task.id === "b")?.picked).toBe(true);
  });
  it("never offers finished tasks, tasks already someone's, unconfirmed suggestions, or the task itself", () => {
    const ids = suggestBundle({ kind: "task", task: tasks[0] }, tasks).map(x => x.task.id);
    expect(ids).not.toContain("a");
    expect(ids).not.toContain("e");
    expect(ids).not.toContain("f");
    expect(ids).not.toContain("g");
  });
});

describe("building a hand-off", () => {
  const forms: OwnedTask = { id: "forms", title: "Fill in the dentist forms", status: "pending", createdBy: "alex" };
  it("bundles the event, related tasks and new to-dos under one id, all only asked", () => {
    const plan = buildHandoff({ lead: dentist, related: [forms], extras: ["Pick Leo up at 2", "  ", "pick leo up at 2"], note: " Forms are in the blue folder ", from: ALEX, to: SAM, now: NOW, newId })!;
    const all = [...plan.create, ...plan.transfer];
    expect(all).toHaveLength(3);
    expect(new Set(all.map(t => t.handoffId))).toEqual(new Set([plan.handoffId]));
    for (const t of all) {
      expect(t).toMatchObject({ state: "proposed", assigneeUid: "sam", createdBy: "alex", handoffTitle: "Leo's dentist" });
      expect(t.acceptedAt).toBeUndefined();
      // Not Sam's until Sam says yes: nobody is reminded yet.
      expect(taskIsFor(t, "sam")).toBe(false);
    }
    const lead = plan.create[0];
    expect(lead).toMatchObject({
      title: "Leo's dentist", dueDate: "2026-12-10", handoffLead: true, handoffNote: "Forms are in the blue folder",
      handoffEvent: { id: "ev1", title: "Leo's dentist", date: "2026-12-10", time: "15:00" },
    });
    expect(plan.create[1]).toMatchObject({ title: "Pick Leo up at 2", dueDate: "2026-12-10" });
    expect(plan.create[1].handoffLead).toBeUndefined();
    expect(plan.transfer).toEqual([expect.objectContaining({ id: "forms", title: "Fill in the dentist forms" })]);
  });
  it("handing off a task keeps that task as the lead (no copy)", () => {
    const plan = buildHandoff({ lead: { kind: "task", task: forms }, extras: ["Post them"], from: ALEX, to: SAM, now: NOW, newId })!;
    expect(plan.transfer[0]).toMatchObject({ id: "forms", handoffLead: true, state: "proposed" });
    expect(plan.create.map(t => t.title)).toEqual(["Post them"]);
  });
  it("refuses a finished or already given task, yourself, and nobody", () => {
    expect(buildHandoff({ lead: { kind: "task", task: { ...forms, status: "completed" } }, from: ALEX, to: SAM, now: NOW, newId })).toBeNull();
    expect(buildHandoff({ lead: { kind: "task", task: { ...forms, assigneeUid: "sam", state: "accepted" } }, from: ALEX, to: SAM, now: NOW, newId })).toBeNull();
    expect(buildHandoff({ lead: dentist, from: ALEX, to: ALEX, now: NOW, newId })).toBeNull();
    expect(buildHandoff({ lead: { kind: "new", title: "  " }, from: ALEX, to: SAM, now: NOW, newId })).toBeNull();
  });
  it("skips related tasks that are done or someone's already, and caps the size", () => {
    const plan = buildHandoff({
      lead: dentist, from: ALEX, to: SAM, now: NOW, newId,
      related: [{ id: "x", title: "done", status: "completed" }, { id: "y", title: "Sam's", assigneeUid: "sam", state: "accepted" }, forms, forms],
      extras: Array.from({ length: 20 }, (_, i) => `Thing ${i}`),
    })!;
    expect(plan.transfer.map(t => t.id)).toEqual(["forms"]);
    expect(plan.create.length + plan.transfer.length).toBe(BUNDLE_MAX);
  });
});

describe("a hand-off, start to finish", () => {
  const plan = buildHandoff({ lead: dentist, extras: ["Bring the forms", "Pick Leo up at 2"], note: "Blue folder", from: ALEX, to: SAM, now: NOW - HOUR, newId })!;
  const sent = plan.create;

  it("is one line for each person, with the day and how much is in it", () => {
    const [mine] = askedByMe(sent, "alex", NOW);
    const [theirs] = askedOfMe(sent, "sam", NOW);
    expect(mine.total).toBe(3);
    expect(askerLine(mine)).toBe("Handed to Sam: Leo's dentist");
    expect(partnerLine(theirs)).toBe("Alex handed you: Leo's dentist");
    expect(theirs.note).toBe("Blue folder");
    expect(theirs.tasks[0].handoffLead).toBe(true);
    expect(loopDetail(theirs, "2026-12-08")).toBe("Thu, Dec 10 at 3 PM · 3 things");
    expect(loopDetail(theirs, "2026-12-10")).toBe("Today at 3 PM · 3 things");
  });

  it("only Sam can take it; one tap moves every task to Sam", () => {
    expect(acceptAll(sent, "alex", NOW)).toEqual([]);
    const taken = acceptAll(sent, "sam", NOW);
    expect(taken).toHaveLength(3);
    for (const t of taken) {
      expect(t).toMatchObject({ state: "accepted", acceptedAt: NOW, assigneeUid: "sam" });
      expect(taskIsFor(t, "sam")).toBe(true);
      expect(taskIsFor(t, "alex")).toBe(false);
    }
    expect(askerStatus(askedByMe(taken, "alex", NOW)[0], NOW).label).toBe("Sam is on it · 0 of 3 done");
    // Tapping again changes nothing.
    expect(acceptAll(taken, "sam", NOW)).toEqual([]);
  });

  it("a half-accepted hand-off still waits, and one more tap finishes the job", () => {
    const half = [acceptTask(sent[0], "sam", NOW)!, sent[1], sent[2]];
    expect(askedOfMe(half, "sam", NOW)[0].status).toBe("waiting");
    expect(acceptAll(half, "sam", NOW).map(t => t.id)).toEqual([sent[1].id, sent[2].id]);
  });

  it("tracks progress until the last part is done, then says when", () => {
    const taken = acceptAll(sent, "sam", NOW);
    const one = [completeTask(taken[0], SAM, NOW + HOUR)!, taken[1], taken[2]];
    expect(askerStatus(askedByMe(one, "alex", NOW + HOUR)[0], NOW + HOUR).label).toBe("Sam is on it · 1 of 3 done");
    expect(finishesHandoff(one[0], one)).toBe(false);
    const last = completeTask(taken[2], SAM, NOW + 3 * HOUR)!;
    const all = [one[0], completeTask(taken[1], SAM, NOW + 2 * HOUR)!, last];
    expect(finishesHandoff(last, all)).toBe(true);
    const [done] = askedByMe(all, "alex", NOW + 4 * HOUR);
    expect(done.status).toBe("done");
    expect(done.at).toBe(NOW + 3 * HOUR);
    expect(askedOfMe(all, "sam", NOW + 4 * HOUR)).toEqual([]);
  });

  it("a single ask is never a finished hand-off", () => {
    const t = completeTask(ask("solo", "x"), SAM, NOW)!;
    expect(finishesHandoff(t, [t])).toBe(false);
  });

  it("passing sends every open part back with one note; Alex can take it back or ask again", () => {
    const taken = acceptAll(sent, "sam", NOW);
    const mixed = [completeTask(taken[0], SAM, NOW)!, taken[1], taken[2]];
    const back = declineAll(mixed, "sam", NOW + 1, "Can't get out of work");
    expect(back.map(t => t.id)).toEqual([taken[1].id, taken[2].id]);       // the finished part stays done
    expect(back.filter(t => t.declineNote)).toHaveLength(1);
    expect(back.every(t => t.state === "declined" && taskIsFor(t, "alex"))).toBe(true);
    const after = [mixed[0], ...back];
    const [it] = askedByMe(after, "alex", NOW + 2);
    expect(it.status).toBe("declined");
    expect(it.declineNote).toBe("Can't get out of work");

    expect(takeBackAll(back, "sam")).toEqual([]);
    const mine = takeBackAll(back, "alex");
    expect(mine).toHaveLength(2);
    expect(mine.every(t => !t.assigneeUid && !t.state && !t.handoffId && taskIsFor(t, "alex"))).toBe(true);

    const again = askAgainAll(back, "alex", NOW + 5);
    expect(again.every(t => t.state === "proposed" && t.proposedAt === NOW + 5 && !t.declineNote)).toBe(true);
    expect(askedOfMe([mixed[0], ...again], "sam", NOW + 6)[0].status).toBe("waiting");
  });
});
