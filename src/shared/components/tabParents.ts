// Screens that aren't tabs, and the tab they belong to.
const PARENT: Record<string, string> = {
  briefing: "home", handled: "home", trips: "home", upgrade: "home", circle: "home",
  calendar: "plan",
  // The Fridge Door (photos of family paper) is reached from Cleo.
  fridge: "cleo",
  thrive: "me", style: "me", you: "me",
  // The You menu lives in Me, so its screens belong to Me too.
  profile: "me", family: "me", connections: "me", settings: "me", privacy: "me", memory: "me",
};

// Views of the Me tab itself (the segmented switch), not screens with a back link.
const ME_VIEWS = new Set(["thrive", "style", "you"]);
// Screens opened from Me's "You" list go back to that list.
const FROM_YOU = new Set(["profile", "family", "connections", "settings", "privacy", "memory"]);

export function tabFor(id: string): string {
  return PARENT[id] || id;
}

// True for screens reached from a tab (they get a back link).
export function isSubScreen(id: string): boolean {
  return id in PARENT && !ME_VIEWS.has(id);
}

// Where a sub-screen's back link goes: its tab, or the You list inside Me.
export function backFor(id: string): string | null {
  if (!isSubScreen(id)) return null;
  return FROM_YOU.has(id) ? "you" : tabFor(id);
}

export const TAB_LABEL: Record<string, string> = { home: "Today", plan: "Plan", cleo: "Cleo", budget: "Bills", me: "Me", you: "Me" };
