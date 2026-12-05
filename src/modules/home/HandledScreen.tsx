// ─── Handled: the week's recap ─────────────────────────────────────
// The same facts as the Sunday "Handled" push, on a screen: bills paid
// (with the total), tasks done and events added in the last seven days,
// then what was taken care of today. Opened from Today's "handled" line
// and from tapping the Sunday push. Tasks and bills are live.
import { useEffect, useMemo, useState } from "react";
import { T, F, S, TYPE, ATMOS } from "../../config/theme";
import { useStore } from "../../core/store";
import { loadData } from "../../core/firebase";
import { onAppResumed } from "../../core/healthRefresh";
import { todayLocal } from "../../core/dateAwareness";
import { formatMoney } from "../../shared/utils/money";
import { Card, SectionHeader, ListRow, SkeletonRows, Skeleton, EmptyState, GlowCard, HeroNumber, Headline, LargeTitle } from "../../shared/components";
import { CheckIcon } from "../../shared/components/Icons";
import { useLiveItems } from "./useLiveItems";
import { handledToday, handledThisWeek, recapSentence, type HandledEvent } from "./handled";
import { HandledIcon } from "./HandledIcon";

const LIST_MAX = 8;

// "Today", "Yesterday", or the weekday ("Tuesday").
function dayWord(d: Date, now: Date): string {
  const day = todayLocal(d), today = todayLocal(now);
  if (day === today) return "Today";
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (day === todayLocal(y)) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long" });
}
const isoDay = (iso: string) => new Date(`${iso}T00:00:00`);
const shortDate = (iso: string) => (iso ? isoDay(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "");

function Stat({ value, unit, label }: { value: number; unit: string; label?: string }) {
  return <div style={{ minWidth: 0 }}><HeroNumber value={value} unit={unit} label={label} size={40} /></div>;
}

function More({ n }: { n: number }) {
  if (n <= 0) return null;
  return <p style={{ fontFamily: F.sans, fontSize: TYPE.support, color: T.text2, margin: 0, padding: `${S.md}px 0`, borderTop: `1px solid ${T.divider}` }}>and {n} more</p>;
}

export function HandledScreen() {
  const uid = useStore(s => s.user?.uid);
  const currency = useStore(s => (s.profile as { currency?: string } | null)?.currency);
  const members = useStore(s => s.householdMembers);
  const live = useLiveItems(uid);
  const [events, setEvents] = useState<HandledEvent[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!uid) return;
    let alive = true;
    loadData(uid, "calendar")
      .then(d => { if (alive) setEvents(((d?.events as HandledEvent[]) || [])); })
      .catch(() => { if (alive) setEvents([]); });
    return () => { alive = false; };
  }, [uid, tick]);
  useEffect(() => onAppResumed(() => setTick(t => t + 1)), []);

  const ready = !!live.tasks && !!live.bills && !!events;
  const view = useMemo(() => {
    if (!ready) return null;
    const now = new Date();
    const names = Object.fromEntries(members.filter(m => m.uid && m.displayName).map(m => [m.uid, m.displayName]));
    const docs = { tasks: live.tasks || [], bills: live.bills || [], events: events || [] };
    const opts = { viewerUid: uid, names, currency, now };
    return { now, week: handledThisWeek(docs, opts), today: handledToday(docs, opts) };
    // `tick` re-reads the clock when the app comes back to the front.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, live.tasks, live.bills, events, members, uid, currency, tick]);

  const title = <LargeTitle eyebrow="The last 7 days" title="Handled" subtitle="What your household took care of" compactTitle="Handled" />;

  if (!view) return (
    <div>
      {title}
      <div role="status" aria-label="Loading the recap">
        <Skeleton height={150} radius={24} style={{ marginBottom: S.md }} />
        <Card style={{ padding: `${S.xs}px ${S.lg}px` }}><SkeletonRows rows={3} /></Card>
      </div>
    </div>
  );

  const { week, today, now } = view;
  if (!week.total && !today.length) return (
    <div style={{ animation: "fadeUp .35s ease both" }}>
      {title}
      <EmptyState tint="household" icon={<CheckIcon size={26} color={T.householdInk} strokeWidth={2.2} />}
        title="Nothing here yet"
        body="When a bill is paid, a task is done or something goes on the calendar, it shows up here." />
    </div>
  );

  const byWho = (by: string) => (by && by !== "you" ? by : "");
  return (
    <div style={{ animation: "fadeUp .35s ease both" }}>
      {title}

      {week.total > 0 && (
        <GlowCard tint="household" eyebrow="This week" reveal={false}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: `${S.lg}px ${S.xxl}px` }}>
            {week.billsPaid > 0 && <Stat value={week.billsPaid} unit={week.billsPaid === 1 ? "bill paid" : "bills paid"} label={week.paidTotal > 0 ? formatMoney(week.paidTotal, currency) : undefined} />}
            {week.tasksDone > 0 && <Stat value={week.tasksDone} unit={week.tasksDone === 1 ? "task done" : "tasks done"} />}
            {week.eventsAdded > 0 && <Stat value={week.eventsAdded} unit={week.eventsAdded === 1 ? "event added" : "events added"} />}
          </div>
          <Headline size={20} style={{ marginTop: 16, color: ATMOS.household.ink }}>{recapSentence(week)}</Headline>
        </GlowCard>
      )}

      {today.length > 0 && (
        <>
          <SectionHeader title="Today" />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {today.slice(0, LIST_MAX).map((r, i) => (
              <ListRow key={r.id} divider={i > 0} leading={<HandledIcon kind={r.kind} />} title={r.label} detail={r.detail || undefined} />
            ))}
            <More n={today.length - LIST_MAX} />
          </Card>
        </>
      )}

      {week.bills.length > 0 && (
        <>
          <SectionHeader title="Bills paid" />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {week.bills.slice(0, LIST_MAX).map((b, i) => (
              <ListRow key={b.id} divider={i > 0} leading={<HandledIcon kind="bill" />} title={b.name} detail={dayWord(isoDay(b.paidOn), now)}
                trailing={b.amount > 0 ? <span style={{ fontFamily: F.sans, fontSize: TYPE.body, fontWeight: 600, color: T.text, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{formatMoney(b.amount, currency)}</span> : undefined} />
            ))}
            <More n={week.bills.length - LIST_MAX} />
          </Card>
        </>
      )}

      {week.tasks.length > 0 && (
        <>
          <SectionHeader title="Tasks done" />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {week.tasks.slice(0, LIST_MAX).map((t, i) => (
              <ListRow key={t.id} divider={i > 0} leading={<HandledIcon kind="task" />} title={t.title}
                detail={[dayWord(new Date(t.at), now), byWho(t.by) ? `Done by ${t.by}` : ""].filter(Boolean).join(" · ")} />
            ))}
            <More n={week.tasks.length - LIST_MAX} />
          </Card>
        </>
      )}

      {week.events.length > 0 && (
        <>
          <SectionHeader title="Added to the calendar" />
          <Card style={{ padding: `${S.xs}px ${S.lg}px` }}>
            {week.events.slice(0, LIST_MAX).map((e, i) => (
              <ListRow key={e.id} divider={i > 0} leading={<HandledIcon kind="event" />} title={e.title}
                detail={[shortDate(e.date), byWho(e.by) ? `Added by ${e.by}` : ""].filter(Boolean).join(" · ")} />
            ))}
            <More n={week.events.length - LIST_MAX} />
          </Card>
        </>
      )}
    </div>
  );
}
