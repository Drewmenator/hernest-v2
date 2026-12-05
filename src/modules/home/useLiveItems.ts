// Tasks and bills, live: the same shared listeners Plan and Bills use
// (core/householdItems), so a change on either phone shows here without a
// refresh and without reading the lists a second time.
import { useEffect, useState } from "react";
import { subscribeItems } from "../../core/householdItems";
import type { Bill } from "../../core/bills";
import type { HandledTask } from "./handled";

export interface LiveItems { tasks: HandledTask[] | null; bills: Bill[] | null }   // null = not heard yet

export function useLiveItems(uid: string | undefined): LiveItems {
  const [live, setLive] = useState<LiveItems & { uid?: string }>({ tasks: null, bills: null });
  useEffect(() => {
    if (!uid) return;
    const put = (patch: Partial<LiveItems>) => setLive(cur => ({ ...(cur.uid === uid ? cur : { tasks: null, bills: null }), ...patch, uid }));
    const offTasks = subscribeItems<HandledTask>(uid, "tasks", tasks => put({ tasks }));
    const offBills = subscribeItems<Bill>(uid, "bills", bills => put({ bills: bills.filter(b => b && b.name) }));
    return () => { offTasks(); offBills(); };
  }, [uid]);
  return live.uid === uid ? live : { tasks: null, bills: null };
}
