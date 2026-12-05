export async function appendEvent() {}
export async function pullCloudEvents() { return 0; }
export async function getHouseholdTimeline() {
  return [{ id: "e1", type: "plan.task.created", payload: { title: "Sign permission slip" }, occurredAt: Date.now() - 3600000, source: "cleo" }];
}
