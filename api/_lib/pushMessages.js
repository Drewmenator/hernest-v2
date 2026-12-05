// ─── Push wording (pure) ───────────────────────────────────────────
// Turns what's on a household's plate into the words of a notification.
// No Firestore here: _lib/push.js gathers the data and these build the line,
// so the wording is unit-tested on its own.
//
// House rules: warm, plain, specific. Lead with the one thing that matters,
// never a bare count, and no long dashes in anything a person reads.
import { formatMoney } from "./money.js";

const MAX_TITLE = 60;
const MAX_BODY = 170;

// "15:00" → "3pm", "09:30" → "9:30am". Anything else → "".
export function fmtTime(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  if (!m) return "";
  const h = Number(m[1]), min = m[2];
  if (h > 23) return "";
  const h12 = h % 12 || 12;
  return `${h12}${min === "00" ? "" : `:${min}`}${h < 12 ? "am" : "pm"}`;
}

// A title that can sit inside a sentence: trimmed, shortened, and without its
// own closing punctuation (the sentence adds the full stop).
export function tidy(title, fallback = "something") {
  let s = String(title || "").replace(/\s+/g, " ").trim().replace(/[.!?,;:\s]+$/, "");
  if (!s) return fallback;
  if (s.length > MAX_TITLE) s = `${s.slice(0, MAX_TITLE - 1).trimEnd()}…`;
  return s;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const inDays = d => (d === 1 ? "tomorrow" : `in ${d} days`);
const amountOf = (b, currency) => (b.amount > 0 ? ` (${formatMoney(b.amount, currency)})` : "");
const byTime = (a, b) => (a.time || "").localeCompare(b.time || "");

// One bill as a sentence. `days` is days until due (negative = overdue);
// `check` means an autopay date has passed and nobody has confirmed it.
export function billSentence(b, currency) {
  const name = `${tidy(b.name, "A bill")}${amountOf(b, currency)}`;
  if (b.check) return `${name}: check the autopay went through.`;
  if (b.autopay) return b.days === 0 ? `${name} goes out today on autopay.` : `${name} goes out ${inDays(b.days)} on autopay.`;
  if (b.days < 0) return `${name} is overdue.`;
  if (b.days === 0) return `${name} is due today.`;
  return `${name} is due ${inDays(b.days)}.`;
}

// ── Morning ─────────────────────────────────────────────────────────
// day = {
//   events:         [{ title, time? }]   today's events
//   tasksDue:       [{ title }]          due today, hers, not done
//   asks:           [{ title, from }]    tasks waiting for her yes or no
//   bills:          [{ name, amount, days, autopay, check }]  due within 5 days
//   birthdaysToday: [{ name, age? }]
//   birthdaysSoon:  [{ name, days }]     1 to 7 days out
//   school:         [{ title }]          deadlines in the next 3 days
//   mailWaiting:    number               waiting in "From your email"
//   currency:       ISO code
// }
// Returns "Sam's dentist at 3pm. Plus 2 more things today."
export function morningLine(day = {}) {
  const {
    events = [], tasksDue = [], asks = [], bills = [], birthdaysToday = [],
    birthdaysSoon = [], school = [], mailWaiting = 0, currency,
  } = day;

  const timed = events.filter(e => fmtTime(e.time)).sort(byTime);
  const allDay = events.filter(e => !fmtTime(e.time));
  const billsNow = bills.filter(b => b.days <= 0 && (!b.autopay || b.check));
  const autopayToday = bills.filter(b => b.autopay && !b.check && b.days === 0);

  // Everything that belongs to today, most pressing first.
  const today = [
    ...timed.map(e => `${tidy(e.title, "An event")} at ${fmtTime(e.time)}.`),
    ...billsNow.map(b => billSentence(b, currency)),
    ...birthdaysToday.map(p => (p.age != null ? `${tidy(p.name)} turns ${p.age} today.` : `It's ${tidy(p.name)}'s birthday today.`)),
    ...asks.map(t => `${tidy(t.from, "Someone")} asked you to: ${tidy(t.title, "a task")}.`),
    ...allDay.map(e => `Today: ${tidy(e.title, "an event")}.`),
    ...tasksDue.map(t => `Due today: ${tidy(t.title, "a task")}.`),
    ...autopayToday.map(b => billSentence(b, currency)),
  ];

  // Worth knowing, but not today's.
  const ahead = [
    ...bills.filter(b => b.days > 0).map(b => billSentence(b, currency)),
    ...(school.length === 1 ? [`School deadline coming up: ${tidy(school[0].title, "one to check")}.`]
      : school.length > 1 ? [`${school.length} school deadlines in the next few days, starting with ${tidy(school[0].title, "one to check")}.`] : []),
    ...birthdaysSoon.map(p => `${tidy(p.name)}'s birthday is ${inDays(p.days)}.`),
    ...(mailWaiting > 0 ? [`${plural(mailWaiting, "new thing")} from your email to look at.`] : []),
  ];

  if (!today.length) {
    if (!ahead.length) return "A clear day ahead. Enjoy it.";
    return `A clear day ahead. ${ahead[0]}`;
  }
  let line = today[0];
  const rest = today.length - 1;
  if (rest > 0) line += ` Plus ${plural(rest, "more thing")} today.`;
  if (ahead.length && `${line} ${ahead[0]}`.length <= MAX_BODY) line += ` ${ahead[0]}`;
  return line;
}

// ── Evening: "Tomorrow, sorted" ─────────────────────────────────────
// eve = {
//   events:    [{ title, time? }]   tomorrow's events
//   tasks:     [{ title }]          due tomorrow
//   bills:     [{ name, amount }]   due tomorrow (not on autopay)
//   openTasks: [{ title }]          due today, still not done
//   openBills: [{ name, amount }]   due today, still not paid
//   currency
// }
// Returns null when there is nothing to say, so no push is sent.
export function eveningLine(eve = {}) {
  const { events = [], tasks = [], bills = [], openTasks = [], openBills = [], currency } = eve;
  const timed = events.filter(e => fmtTime(e.time)).sort(byTime);
  const allDay = events.filter(e => !fmtTime(e.time));

  const tomorrow = [
    ...timed.map(e => `Tomorrow starts with ${tidy(e.title, "an event")} at ${fmtTime(e.time)}.`),
    ...bills.map(b => `Tomorrow: ${tidy(b.name, "A bill")}${amountOf(b, currency)} is due.`),
    ...allDay.map(e => `Tomorrow: ${tidy(e.title, "an event")}.`),
    ...tasks.map(t => `Tomorrow: ${tidy(t.title, "a task")}.`),
  ];
  const open = [
    ...openBills.map(b => `${tidy(b.name, "a bill")}${amountOf(b, currency)}`),
    ...openTasks.map(t => tidy(t.title, "a task")),
  ];
  if (!tomorrow.length && !open.length) return null;

  const stillOpen = open.length
    ? `Still open today: ${open[0]}${open.length > 1 ? ` and ${open.length - 1} more` : ""}.`
    : "";
  if (!tomorrow.length) return `${stillOpen} Tomorrow looks clear.`;
  let line = tomorrow[0];
  if (tomorrow.length > 1) line += ` Plus ${plural(tomorrow.length - 1, "more thing")}.`;
  if (stillOpen) line += ` ${stillOpen}`;
  return line;
}

// ── Weekly: "Handled" ───────────────────────────────────────────────
// week = { billsPaid, paidTotal, tasksDone, eventsAdded, currency } for the
// last seven days across the household. Returns null (no push) unless a bill
// was paid or a task finished; events added that week are mentioned with them.
export function weeklyLine(week = {}) {
  const { billsPaid = 0, paidTotal = 0, tasksDone = 0, eventsAdded = 0, currency } = week;
  const parts = [];
  if (billsPaid > 0) parts.push(`${plural(billsPaid, "bill")} paid${paidTotal > 0 ? ` (${formatMoney(paidTotal, currency)})` : ""}`);
  if (tasksDone > 0) parts.push(`${plural(tasksDone, "task")} done`);
  if (!parts.length) return null;
  if (eventsAdded > 0) parts.push(`${plural(eventsAdded, "event")} added`);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `This week: ${list}. Nicely handled.`;
}
