// Client-side search over categories, projects and tasks (notes are searched by the server).
// Pure TypeScript so it can be unit-tested.
import type { Category, Project, Task } from "./types";

export interface CategoryItem {
  type: "category";
  category: Category;
  projects: ProjectItem[];
  hidden: boolean; // archived, or all of its projects archived (hidden like in the web app)
}

export interface ProjectItem {
  type: "project";
  project: Project;
  category: Category | null;
  path: string; // "Clients › Website relaunch"
}

export interface TaskItem {
  type: "task";
  task: Task;
  project: Project;
  category: Category | null;
  path: string; // "Clients › Website relaunch" (the task's parents)
}

export interface Catalog {
  categories: CategoryItem[];
  projects: ProjectItem[];
  tasks: TaskItem[];
}

export const PATH_SEPARATOR = " › ";

export function buildCatalog(categories: Category[], projects: Project[], tasks: Task[]): Catalog {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const projectItems: ProjectItem[] = projects.map((project) => {
    const category = project.category_id === null ? null : (categoryById.get(project.category_id) ?? null);
    return { type: "project", project, category, path: category ? category.name : "" };
  });
  const projectById = new Map(projectItems.map((p) => [p.project.id, p]));
  const taskItems: TaskItem[] = [];
  for (const task of tasks) {
    const parent = projectById.get(task.project_id);
    if (!parent) continue;
    taskItems.push({
      type: "task",
      task,
      project: parent.project,
      category: parent.category,
      path: [parent.category?.name, parent.project.name].filter(Boolean).join(PATH_SEPARATOR),
    });
  }
  const categoryItems: CategoryItem[] = categories.map((category) => {
    const own = projectItems.filter((p) => p.project.category_id === category.id);
    return {
      type: "category",
      category,
      projects: own,
      hidden: category.archived || (own.length > 0 && own.every((p) => p.project.archived)),
    };
  });
  return { categories: categoryItems, projects: projectItems, tasks: taskItems };
}

/** Lowercase and strip diacritics, so "uber" matches "Übersicht" (ß stays ß). */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const isArchived = (item: CategoryItem | ProjectItem | TaskItem) =>
  item.type === "category"
    ? item.hidden
    : item.type === "project"
      ? item.project.effectively_archived
      : item.task.effectively_archived;

const ownName = (item: CategoryItem | ProjectItem | TaskItem) =>
  item.type === "category" ? item.category.name : item.type === "project" ? item.project.name : item.task.name;

const lastWorked = (item: CategoryItem | ProjectItem | TaskItem) =>
  item.type === "category"
    ? Math.max(0, ...item.projects.map((p) => p.project.last_worked ?? 0))
    : item.type === "project"
      ? (item.project.last_worked ?? 0)
      : (item.task.last_worked ?? 0);

/**
 * Match quality of an item for the query words (lower is better), or null if it doesn't match.
 * Every word must occur somewhere in the item's full path ("Clients › Website relaunch › Design").
 *   0  the item's own name starts with the whole query
 *   1  every word starts a word of the item's own name
 *   2  every word occurs in the item's own name
 *   3  some words only match the parents' names
 */
export function matchTier(name: string, parents: string, words: string[], whole: string): number | null {
  const own = fold(name);
  const full = fold(parents ? `${parents} ${name}` : name);
  if (!words.every((w) => full.includes(w))) return null;
  if (own.startsWith(whole)) return 0;
  const ownWords = own.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.every((w) => ownWords.some((ow) => ow.startsWith(w)))) return 1;
  if (words.every((w) => own.includes(w))) return 2;
  return 3;
}

export interface SearchOptions {
  includeArchived?: boolean;
  runningTaskId?: number;
}

export interface SearchResults {
  tasks: TaskItem[];
  projects: ProjectItem[];
  categories: CategoryItem[];
}

/** Ranks by match tier, then by most recently worked; the running task always comes first. */
export function searchCatalog(catalog: Catalog, query: string, options: SearchOptions = {}): SearchResults {
  const whole = fold(query.trim());
  const words = whole.split(/\s+/).filter(Boolean);

  function rank<T extends CategoryItem | ProjectItem | TaskItem>(items: T[], parents: (item: T) => string): T[] {
    const scored: { item: T; tier: number }[] = [];
    for (const item of items) {
      if (!options.includeArchived && isArchived(item)) continue;
      const tier = words.length === 0 ? 0 : matchTier(ownName(item), parents(item), words, whole);
      if (tier === null) continue;
      const running = item.type === "task" && item.task.id === options.runningTaskId;
      scored.push({ item, tier: running ? -1 : tier });
    }
    scored.sort(
      (a, b) =>
        a.tier - b.tier || lastWorked(b.item) - lastWorked(a.item) || ownName(a.item).localeCompare(ownName(b.item)),
    );
    return scored.map((s) => s.item);
  }

  return {
    tasks: rank(catalog.tasks, (t) => t.path),
    projects: rank(catalog.projects, (p) => p.path),
    categories: rank(catalog.categories, () => ""),
  };
}

/** Most recently worked active tasks (the "home" view and the menu bar). */
export function recentTasks(catalog: Catalog, limit: number): TaskItem[] {
  return catalog.tasks
    .filter((t) => !t.task.effectively_archived && t.task.last_worked)
    .sort((a, b) => (b.task.last_worked ?? 0) - (a.task.last_worked ?? 0))
    .slice(0, limit);
}

/**
 * The task ↵ on a project starts: its most recently worked active task, else its first active
 * task by name; null when the project has no active task.
 */
export function lastUsedTask(catalog: Catalog, projectId: number): TaskItem | null {
  const own = catalog.tasks.filter((t) => t.task.project_id === projectId && !t.task.effectively_archived);
  if (own.length === 0) return null;
  return [...own].sort(
    (a, b) => (b.task.last_worked ?? 0) - (a.task.last_worked ?? 0) || a.task.name.localeCompare(b.task.name),
  )[0];
}
