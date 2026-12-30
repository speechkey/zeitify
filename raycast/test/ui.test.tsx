// Render tests for the Raycast views (react-dom/server + a @raycast/api stand-in): which
// sections and items appear, and which action ↵ (first) and ⌘↵ (second) trigger per item type.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildCatalog } from "../src/lib/catalog";
import type { Category, Entry, NoteMatch, Project, Task, TimerState } from "../src/lib/types";

vi.mock("@raycast/api", () => import("./raycast-mock"));

const now = 1_800_000_000;
const project = (id: number, name: string, category_id: number | null, extra: Partial<Project> = {}): Project => ({
  id,
  name,
  category_id,
  color: "#f58231",
  due_date: null,
  hourly_rate: null,
  planned_budget: null,
  planned_minutes: null,
  tracking_mode: "slot",
  copy_tasks_from: null,
  archived: false,
  effectively_archived: false,
  last_worked: now - 3600,
  total_minutes: 600,
  ...extra,
});
const task = (id: number, name: string, project_id: number, extra: Partial<Task> = {}): Task => ({
  id,
  project_id,
  name,
  due_date: null,
  hourly_rate: null,
  planned_minutes: null,
  rounding_minutes: null,
  rounding_method: null,
  billable: false,
  archived: false,
  customer_account: "",
  effectively_archived: false,
  last_worked: null,
  total_minutes: 90,
  ...extra,
});
const categories: Category[] = [
  { id: 1, name: "Clients", archived: false, project_count: 1 },
  { id: 2, name: "Old", archived: true, project_count: 0 },
];
const catalog = buildCatalog(
  categories,
  [project(10, "Website relaunch", 1)],
  [
    task(100, "Design", 10, { last_worked: now - 60 }),
    task(101, "Frontend", 10, { last_worked: now - 7200 }),
    task(102, "Meetings", 10, { last_worked: now - 3600 }),
    task(103, "Legacy QA", 10, { archived: true, effectively_archived: true, last_worked: now - 10 }),
  ],
);
const timer: TimerState = {
  running: true,
  task_id: 100,
  started_at: now - 42 * 60,
  task_name: "Design",
  project_id: 10,
  project_name: "Website relaunch",
  project_color: "#f58231",
  note: "Größenänderung",
};
const entry: Entry = {
  id: 7,
  task_id: 102,
  start: now - 7200,
  end: now - 5400,
  duration: 30,
  note: "Daily standup",
  task_name: "Meetings",
  project_id: 10,
  project_name: "Website relaunch",
  project_color: "#f58231",
  tracking_mode: "slot",
  category_name: "Clients",
};
const notes: NoteMatch[] = [
  {
    note: "Daily standup",
    task_id: 102,
    task_name: "Meetings",
    project_id: 10,
    project_name: "Website relaunch",
    project_color: "#f58231",
    category_name: "Clients",
    effectively_archived: false,
    count: 23,
    total_minutes: 345,
    last_used: now - 600,
    entry_ids: [7],
  },
];

const state = (data: unknown) => ({ data, isLoading: false, error: undefined, revalidate: () => undefined });
vi.mock("../src/hooks", () => ({
  useCatalog: () => state(catalog),
  useTimer: () => state(timer),
  // Server semantics: only notes are searched.
  useNoteSearch: (q: string) => state(q.toLowerCase().includes("stand") ? notes : []),
  useDayEntries: () => state([entry]),
  useNow: () => now,
}));
vi.spyOn(Date, "now").mockReturnValue(now * 1000);

const { SearchView } = await import("../src/zeitify");
const MenuBar = (await import("../src/menu-bar")).default;

/** Sections → items → actions, from the rendered markup. */
function parse(html: string) {
  const doc = new DOMParserLite(html);
  return doc.sections();
}

// Tiny parser for the mock's flat markup (no DOM in this environment).
class DOMParserLite {
  constructor(private html: string) {}
  sections() {
    const out: { title: string; items: { title: string; subtitle: string; acc: string; actions: string[] }[] }[] = [];
    const re = /<section data-title="([^"]*)"[^>]*>(.*?)<\/section>/gs;
    for (const [, title, body] of this.html.matchAll(re)) {
      const items = [
        ...body.matchAll(/<item data-title="([^"]*)" data-subtitle="([^"]*)" data-acc="([^"]*)">(.*?)<\/item>/gs),
      ].map(([, t, sub, acc, inner]) => ({
        title: unescape(t),
        subtitle: unescape(sub),
        acc: unescape(acc),
        actions: [...inner.matchAll(/<action data-title="([^"]*)"/g)].map(([, a]) => unescape(a)),
      }));
      out.push({ title: unescape(title), items });
    }
    return out;
  }
}
const unescape = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
const render = (props: Parameters<typeof SearchView>[0] = {}) => parse(renderToStaticMarkup(<SearchView {...props} />));

describe("search command: home (empty query)", () => {
  const sections = render();

  it("shows the running timer, recent tasks and today", () => {
    expect(sections.map((s) => s.title)).toEqual(["Running", "Recent Tasks", "Today"]);
  });

  it("running timer: ↵ stops, ⌘↵ stops with a note; shows elapsed time and the note", () => {
    const [running] = sections[0].items;
    expect(running.title).toBe("Design");
    expect(running.subtitle).toBe("Website relaunch · Größenänderung");
    expect(running.acc).toContain("0:42");
    expect(running.actions.slice(0, 3)).toEqual(["Stop Timer", "Stop with Note…", "Edit Note…"]);
  });

  it("recent tasks exclude the running task and archived tasks", () => {
    expect(sections[1].items.map((i) => i.title)).toEqual(["Meetings", "Frontend"]);
    expect(sections[1].items[0].actions.slice(0, 2)).toEqual(["Start Timer", "Start with Note…"]);
  });

  it("today's entries: ↵ continues, then duplicate / edit / delete", () => {
    const [e] = sections[2].items;
    expect(e.title).toBe("Meetings");
    expect(e.actions.slice(0, 4)).toEqual(["Continue", "Duplicate…", "Edit…", "Delete Entry"]);
  });
});

describe("search command: query", () => {
  it("a project's ↵ starts its last-used task; ⌘↵ shows its tasks", () => {
    const projects = render({ initialQuery: "website" }).find((s) => s.title === "Projects")!;
    expect(projects.items[0].title).toBe("Website relaunch");
    // Design is the most recent task (Legacy QA is newer but archived).
    expect(projects.items[0].actions.slice(0, 2)).toEqual(["Start Timer on Design", "Show Tasks"]);
  });

  it("the running task offers Stop instead of Start", () => {
    const tasks = render({ initialQuery: "design", initialScope: "tasks" })[0];
    expect(tasks.items[0].title).toBe("Design");
    expect(tasks.items[0].actions[0]).toBe("Stop Timer");
  });

  it("a task-name query lists the task but no note results", () => {
    const sections = render({ initialQuery: "meetings" });
    expect(sections.find((s) => s.title === "Tasks")!.items.map((i) => i.title)).toEqual(["Meetings"]);
    expect(sections.find((s) => s.title === "Notes")!.items).toEqual([]);
  });

  it("note results: ↵ continues with the note, ⌘↵ shows matching entries", () => {
    const n = render({ initialQuery: "standup" }).find((s) => s.title === "Notes")!.items[0];
    expect(n.title).toBe("Daily standup");
    expect(n.subtitle).toBe("Clients › Website relaunch › Meetings");
    expect(n.acc).toContain("23×");
    expect(n.actions.slice(0, 2)).toEqual(["Continue (Start with This Note)", "Show Matching Entries"]);
  });

  it("archived items are hidden unless included, and can't start a timer", () => {
    expect(render({ initialQuery: "legacy" }).find((s) => s.title === "Tasks")!.items).toEqual([]);
    const archived = render({ initialQuery: "legacy", initialScope: "archived" }).find((s) => s.title === "Tasks")!
      .items[0];
    expect(archived.title).toBe("Legacy QA");
    expect(archived.acc).toContain("archived");
    expect(archived.actions).not.toContain("Start Timer");
    expect(archived.actions).toContain("Unarchive");
    expect(archived.actions).toContain("Open in Zeitify");
  });

  it("searching ends with an item that creates a task named like the query", () => {
    const sections = render({ initialQuery: "Code review" });
    expect(sections.at(-1)!.title).toBe("Create");
    expect(sections.at(-1)!.items[0].title).toBe("Create Task “Code review”…");
    expect(sections.at(-1)!.items[0].actions[0]).toBe("Create Task…");
    expect(render({ initialQuery: "review", initialScope: "tasks" }).at(-1)!.title).toBe("Create");
    expect(render({ initialQuery: "review", initialScope: "notes" }).map((s) => s.title)).not.toContain("Create");
    expect(render({ initialScope: "tasks" }).map((s) => s.title)).not.toContain("Create");
  });

  it("tasks offer a new task in their project; archived ones don't", () => {
    const [design] = render({ initialQuery: "design", initialScope: "tasks" })[0].items;
    expect(design.actions).toContain("New Task in Website relaunch…");
    const archived = render({ initialQuery: "legacy", initialScope: "archived" }).find((s) => s.title === "Tasks")!
      .items[0];
    expect(archived.actions).not.toContain("New Task in Website relaunch…");
  });

  it("categories drill in on ↵", () => {
    const cats = render({ initialQuery: "clients", initialScope: "categories" })[0];
    expect(cats.items[0].title).toBe("Clients");
    expect(cats.items[0].actions[0]).toBe("Show Projects");
  });

  it("every item type can be opened in the browser", () => {
    for (const s of render({ initialQuery: "e" })) {
      if (s.title === "Create") continue;
      for (const item of s.items.filter((i) => !i.title.startsWith("Show all"))) {
        expect(
          item.actions.some((a) => a.startsWith("Open") && a.includes("Zeitify")),
          `${s.title}: ${item.title}`,
        ).toBe(true);
      }
    }
  });
});

describe("menu bar", () => {
  const html = renderToStaticMarkup(<MenuBar />);
  it("shows elapsed time and task in the title", () => {
    expect(html).toContain('data-title="0:42 Design"');
  });
  it("offers stop, switching to recent tasks, today's total and opening the app", () => {
    const items = [...html.matchAll(/<mitem data-title="([^"]*)"/g)].map(([, t]) => unescape(t));
    expect(items).toContain("Stop Design");
    expect(items).toContain("Meetings");
    expect(items).not.toContain("Legacy QA");
    expect(items).toContain("Today: 01:12"); // 30 min logged + 42 running
    expect(items).toEqual(
      expect.arrayContaining(["Projects", "Time Entries", "Analytics", "Create Task…", "Search Task…"]),
    );
  });
});
