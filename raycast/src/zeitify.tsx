// "Search Task": one prompt over tasks, projects, categories and notes, with type-specific actions.
// Empty query: running timer, recent tasks and today's entries.
import { Action, ActionPanel, Icon, List, openExtensionPreferences } from "@raycast/api";
import { useMemo, useState } from "react";
import { openInZeitify, refreshMenuBar } from "./api";
import { NewTaskForm } from "./components/forms";
import {
  CategoryListItem,
  CreateTaskItem,
  EntryListItem,
  NoteListItem,
  ProjectListItem,
  RunningItem,
  TaskListItem,
} from "./components/items";
import type { Ctx } from "./components/items";
import { useCatalog, useDayEntries, useNoteSearch, useNow, useTimer } from "./hooks";
import { recentTasks, searchCatalog } from "./lib/catalog";
import type { SearchResults } from "./lib/catalog";
import { fmtHM } from "./lib/format";

export type Scope = "all" | "tasks" | "projects" | "categories" | "notes" | "archived";
type ResultType = Exclude<Scope, "all" | "archived">;

/** Results per section in the mixed view; pick a type in the dropdown (or "Show all") for more. */
const LIMITS: Record<ResultType, number> = { tasks: 8, projects: 5, categories: 3, notes: 10 };
const RECENT_TASKS = 8;
const EMPTY: SearchResults = { tasks: [], projects: [], categories: [] };

export default function Command() {
  return <SearchView />;
}

/** The search UI; the initial values exist for tests (the command always starts empty). */
export function SearchView({
  initialQuery = "",
  initialScope = "all",
}: {
  initialQuery?: string;
  initialScope?: Scope;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<Scope>(initialScope);
  const includeArchived = scope === "archived";
  const searching = query.trim() !== "";
  const mixed = scope === "all" || scope === "archived";

  const catalog = useCatalog();
  const timer = useTimer();
  const notes = useNoteSearch(searching && (mixed || scope === "notes") ? query : "", includeArchived);
  const today = useDayEntries(0, !searching && scope === "all");
  const now = useNow(timer.data?.running ? 30_000 : 600_000);

  const ctx: Ctx = {
    catalog: catalog.data,
    timer: timer.data,
    refresh: () => {
      catalog.revalidate();
      timer.revalidate();
      notes.revalidate();
      today.revalidate();
      refreshMenuBar();
    },
  };

  const runningTaskId = timer.data?.running ? timer.data.task_id : undefined;
  const results = useMemo(
    () => (catalog.data ? searchCatalog(catalog.data, query, { includeArchived, runningTaskId }) : EMPTY),
    [catalog.data, query, includeArchived, runningTaskId],
  );

  const showAll = (type: ResultType, total: number) =>
    mixed && total > LIMITS[type] ? (
      <List.Item
        key={`more-${type}`}
        icon={Icon.Ellipsis}
        title={`Show all ${total} ${type}`}
        actions={
          <ActionPanel>
            <Action
              icon={Icon.List}
              title={`Show All ${type[0].toUpperCase()}${type.slice(1)}`}
              onAction={() => setScope(type)}
            />
          </ActionPanel>
        }
      />
    ) : null;
  const cap = <T,>(type: ResultType, list: T[]) => (mixed ? list.slice(0, LIMITS[type]) : list);
  const shows = (type: ResultType) => mixed || scope === type;

  const isLoading = catalog.isLoading || timer.isLoading || notes.isLoading || today.isLoading;
  const home = !searching && scope === "all";
  const noteResults = notes.data ?? [];

  return (
    <List
      filtering={false}
      throttle
      onSearchTextChange={setQuery}
      isLoading={isLoading}
      searchBarPlaceholder="Search tasks, projects, categories and notes…"
      searchBarAccessory={
        <List.Dropdown tooltip="Show" onChange={(v) => setScope(v as Scope)} value={scope}>
          <List.Dropdown.Item title="Everything" value="all" />
          <List.Dropdown.Section>
            <List.Dropdown.Item title="Tasks" value="tasks" icon={Icon.Circle} />
            <List.Dropdown.Item title="Projects" value="projects" icon={Icon.CircleFilled} />
            <List.Dropdown.Item title="Categories" value="categories" icon={Icon.Folder} />
            <List.Dropdown.Item title="Notes" value="notes" icon={Icon.Text} />
          </List.Dropdown.Section>
          <List.Dropdown.Item title="Everything, Including Archived" value="archived" icon={Icon.Box} />
        </List.Dropdown>
      }
    >
      {catalog.error && !catalog.data ? (
        <List.EmptyView
          icon={Icon.WifiDisabled}
          title="Can't reach Zeitify"
          description={catalog.error.message}
          actions={
            <ActionPanel>
              <Action icon={Icon.Gear} title="Open Extension Preferences" onAction={openExtensionPreferences} />
              <Action icon={Icon.Globe} title="Open in Browser" onAction={() => openInZeitify()} />
            </ActionPanel>
          }
        />
      ) : (
        <List.EmptyView
          actions={
            <ActionPanel>
              <Action.Push
                icon={Icon.PlusCircle}
                title={searching ? `Create Task “${query.trim()}”…` : "Create Task…"}
                target={<NewTaskForm name={query.trim()} onSaved={ctx.refresh} />}
              />
            </ActionPanel>
          }
          icon={Icon.MagnifyingGlass}
          title={searching ? "No matches" : "Nothing here yet"}
          description={
            searching
              ? "Task, project and category names and entry notes are searched."
              : "Start a timer to see recent tasks."
          }
        />
      )}

      {mixed && timer.data?.running && (
        <List.Section title="Running">
          <RunningItem ctx={ctx} now={now} />
        </List.Section>
      )}

      {home ? (
        <>
          <List.Section title="Recent Tasks">
            {catalog.data &&
              recentTasks(catalog.data, RECENT_TASKS + 1)
                .filter((t) => t.task.id !== runningTaskId)
                .slice(0, RECENT_TASKS)
                .map((item) => <TaskListItem key={item.task.id} item={item} ctx={ctx} />)}
          </List.Section>
          <List.Section title="Today" subtitle={fmtHM((today.data ?? []).reduce((s, e) => s + e.duration, 0))}>
            {[...(today.data ?? [])]
              .sort((a, b) => b.start - a.start)
              .map((e) => (
                <EntryListItem key={e.id} entry={e} ctx={ctx} />
              ))}
          </List.Section>
        </>
      ) : (
        <>
          {shows("tasks") && (
            <List.Section title="Tasks" subtitle={String(results.tasks.length)}>
              {cap("tasks", results.tasks)
                .filter((t) => !(mixed && t.task.id === runningTaskId))
                .map((item) => (
                  <TaskListItem key={item.task.id} item={item} ctx={ctx} />
                ))}
              {showAll("tasks", results.tasks.length)}
            </List.Section>
          )}
          {shows("projects") && (
            <List.Section title="Projects" subtitle={String(results.projects.length)}>
              {cap("projects", results.projects).map((item) => (
                <ProjectListItem key={item.project.id} item={item} ctx={ctx} />
              ))}
              {showAll("projects", results.projects.length)}
            </List.Section>
          )}
          {shows("categories") && (
            <List.Section title="Categories" subtitle={String(results.categories.length)}>
              {cap("categories", results.categories).map((item) => (
                <CategoryListItem key={item.category.id} item={item} ctx={ctx} />
              ))}
              {showAll("categories", results.categories.length)}
            </List.Section>
          )}
          {shows("notes") && searching && (
            <List.Section title="Notes" subtitle={String(noteResults.length)}>
              {cap("notes", noteResults).map((m) => (
                <NoteListItem key={`${m.task_id}-${m.note}`} match={m} ctx={ctx} />
              ))}
              {showAll("notes", noteResults.length)}
            </List.Section>
          )}
          {searching && (scope === "all" || scope === "tasks") && (
            <List.Section title="Create">
              <CreateTaskItem name={query.trim()} ctx={ctx} />
            </List.Section>
          )}
        </>
      )}
    </List>
  );
}
