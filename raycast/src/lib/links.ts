// Deep links into the Zeitify web app (formats documented in the README "Deep links" section).

export type Screen = "projects" | "entries" | "analytics";

export function hash(screen: Screen, params: Record<string, string | number | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `#${screen}${s ? `?${s}` : ""}`;
}

export const links = {
  screen: (screen: Screen) => hash(screen),
  task: (id: number) => hash("projects", { task: id }),
  project: (id: number) => hash("projects", { project: id }),
  category: (id: number) => hash("projects", { category: id }),
  entry: (id: number) => hash("entries", { entry: id }),
  projectEntries: (id: number) => hash("entries", { preset: "month", project: id }),
  projectAnalytics: (id: number) => hash("analytics", { preset: "month", project: id }),
};
