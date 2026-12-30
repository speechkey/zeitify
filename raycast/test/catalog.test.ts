import { describe, expect, it } from "vitest";
import { buildCatalog, fold, lastUsedTask, matchTier, recentTasks, searchCatalog } from "../src/lib/catalog";
import type { Category, Project, Task } from "../src/lib/types";

const category = (id: number, name: string, archived = false): Category => ({ id, name, archived, project_count: 0 });
const project = (id: number, name: string, category_id: number | null, extra: Partial<Project> = {}): Project => ({
  id,
  name,
  category_id,
  color: "#123456",
  due_date: null,
  hourly_rate: null,
  planned_budget: null,
  planned_minutes: null,
  tracking_mode: "slot",
  copy_tasks_from: null,
  archived: false,
  effectively_archived: false,
  last_worked: null,
  total_minutes: 0,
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
  total_minutes: 0,
  ...extra,
});

const catalog = buildCatalog(
  [category(1, "Clients"), category(2, "Internal"), category(3, "Old", true)],
  [
    project(10, "Website relaunch", 1, { last_worked: 500 }),
    project(11, "Mobile app", 1, { last_worked: 900 }),
    project(12, "Admin", 2, { archived: true, effectively_archived: true }),
    project(13, "Learning", null, { last_worked: 100 }),
    project(14, "Legacy", 3, { effectively_archived: true }),
  ],
  [
    task(100, "Design", 10, { last_worked: 400 }),
    task(101, "Frontend", 10, { last_worked: 500 }),
    task(102, "Design review", 11, { last_worked: 900 }),
    task(103, "QA", 11, { last_worked: 800, archived: true, effectively_archived: true }),
    task(104, "Accounting", 12, { effectively_archived: true }),
    task(105, "Übersicht", 13, { last_worked: 50 }),
    task(106, "Go", 13),
  ],
);

const names = <T extends { type: string }>(items: T[]) =>
  items.map((i) =>
    "task" in i
      ? (i as { task: Task }).task.name
      : "project" in i
        ? (i as { project: Project }).project.name
        : (i as { category: Category }).category.name,
  );

describe("fold", () => {
  it("lowercases and strips diacritics", () => {
    expect(fold("Übersicht ÄNDERUNG café")).toBe("ubersicht anderung cafe");
  });
});

describe("matchTier", () => {
  it("ranks own-name prefix < word starts < substring < parent match", () => {
    expect(matchTier("Design review", "Clients › Mobile app", ["design"], "design")).toBe(0);
    expect(matchTier("Design review", "", ["rev"], "rev")).toBe(1);
    expect(matchTier("Design review", "", ["sign"], "sign")).toBe(2);
    expect(matchTier("Design", "Clients › Website relaunch", ["web", "des"], "web des")).toBe(3);
    expect(matchTier("Design", "Clients", ["mobile"], "mobile")).toBeNull();
  });
});

describe("searchCatalog", () => {
  it("matches words across the path (project + task)", () => {
    expect(names(searchCatalog(catalog, "web des").tasks)).toEqual(["Design"]);
    expect(names(searchCatalog(catalog, "clients design").tasks)).toEqual(["Design review", "Design"]);
  });

  it("ranks by tier, then by recency", () => {
    // "Design" (prefix, last worked 400) and "Design review" (prefix, 900): recency decides.
    expect(names(searchCatalog(catalog, "design").tasks)).toEqual(["Design review", "Design"]);
    // A word-start match beats a substring match even when older.
    expect(names(searchCatalog(catalog, "review").tasks)).toEqual(["Design review"]);
  });

  it("puts the running task first", () => {
    expect(names(searchCatalog(catalog, "design", { runningTaskId: 100 }).tasks)).toEqual(["Design", "Design review"]);
  });

  it("ignores diacritics", () => {
    expect(names(searchCatalog(catalog, "uber").tasks)).toEqual(["Übersicht"]);
  });

  it("hides archived items (own flag, via project or category) unless asked", () => {
    expect(names(searchCatalog(catalog, "qa").tasks)).toEqual([]);
    expect(names(searchCatalog(catalog, "accounting").tasks)).toEqual([]);
    expect(names(searchCatalog(catalog, "admin").projects)).toEqual([]);
    expect(names(searchCatalog(catalog, "legacy").projects)).toEqual([]);
    expect(names(searchCatalog(catalog, "old").categories)).toEqual([]);
    expect(names(searchCatalog(catalog, "qa", { includeArchived: true }).tasks)).toEqual(["QA"]);
    expect(names(searchCatalog(catalog, "old", { includeArchived: true }).categories)).toEqual(["Old"]);
  });

  it("hides a category whose projects are all archived", () => {
    expect(names(searchCatalog(catalog, "internal").categories)).toEqual([]);
  });

  it("returns everything active, most recent first, for an empty query", () => {
    expect(names(searchCatalog(catalog, "").projects)).toEqual(["Mobile app", "Website relaunch", "Learning"]);
  });
});

describe("recentTasks / lastUsedTask", () => {
  it("lists active tasks with time, newest first", () => {
    expect(recentTasks(catalog, 3).map((t) => t.task.name)).toEqual(["Design review", "Frontend", "Design"]);
  });

  it("picks the project's most recently worked active task, else the first by name", () => {
    expect(lastUsedTask(catalog, 10)?.task.name).toBe("Frontend");
    expect(lastUsedTask(catalog, 11)?.task.name).toBe("Design review"); // QA is archived
    expect(lastUsedTask(catalog, 13)?.task.name).toBe("Übersicht");
    expect(lastUsedTask(catalog, 12)).toBeNull(); // archived project: no active task
  });
});
