import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useMemo } from "react";
import { showError } from "../api";
import { useCatalog, useTimer } from "../hooks";
import { dateKey, fmtDay, fmtHM, fromUnix } from "../lib/format";
import type { Entry } from "../lib/types";
import { NewTaskForm } from "./forms";
import type { Ctx } from "./items";
import { EntryListItem, ProjectListItem, TaskListItem } from "./items";

/** Pushed lists load their own data (cached), and also reload the list they came from. */
function useCtx(onChanged?: () => void, extra?: () => void): Ctx & { isLoading: boolean } {
  const catalog = useCatalog();
  const timer = useTimer();
  return {
    catalog: catalog.data,
    timer: timer.data,
    isLoading: catalog.isLoading || timer.isLoading,
    refresh: () => {
      catalog.revalidate();
      timer.revalidate();
      extra?.();
      onChanged?.();
    },
  };
}

export function ProjectTasksList({
  projectId,
  title,
  onChanged,
}: {
  projectId: number;
  title: string;
  onChanged?: () => void;
}) {
  const ctx = useCtx(onChanged);
  const tasks = useMemo(
    () =>
      (ctx.catalog?.tasks ?? [])
        .filter((t) => t.task.project_id === projectId)
        .sort(
          (a, b) =>
            Number(a.task.archived) - Number(b.task.archived) || (b.task.last_worked ?? 0) - (a.task.last_worked ?? 0),
        ),
    [ctx.catalog, projectId],
  );
  const project = ctx.catalog?.projects.find((p) => p.project.id === projectId)?.project;
  return (
    <List navigationTitle={title} searchBarPlaceholder={`Search tasks in ${title}…`} isLoading={ctx.isLoading}>
      <List.EmptyView
        title="No tasks"
        description="Press ↵ to create one."
        actions={
          project && (
            <ActionPanel>
              <Action.Push
                icon={Icon.PlusCircle}
                title="Create Task…"
                target={<NewTaskForm project={project} onSaved={ctx.refresh} />}
              />
            </ActionPanel>
          )
        }
      />
      {tasks.map((item) => (
        <TaskListItem key={item.task.id} item={item} ctx={ctx} showPath={false} />
      ))}
    </List>
  );
}

export function CategoryProjectsList({
  categoryId,
  title,
  onChanged,
}: {
  categoryId: number;
  title: string;
  onChanged?: () => void;
}) {
  const ctx = useCtx(onChanged);
  const projects = useMemo(
    () =>
      (ctx.catalog?.projects ?? [])
        .filter((p) => p.project.category_id === categoryId)
        .sort(
          (a, b) =>
            Number(a.project.archived) - Number(b.project.archived) ||
            (b.project.last_worked ?? 0) - (a.project.last_worked ?? 0),
        ),
    [ctx.catalog, categoryId],
  );
  return (
    <List navigationTitle={title} searchBarPlaceholder={`Search projects in ${title}…`} isLoading={ctx.isLoading}>
      <List.EmptyView title="No projects" />
      {projects.map((item) => (
        <ProjectListItem key={item.project.id} item={item} ctx={ctx} />
      ))}
    </List>
  );
}

/** Entries from `load`, newest first, grouped by day. */
export function EntriesList({
  title,
  load,
  onChanged,
}: {
  title: string;
  load: () => Promise<Entry[]>;
  onChanged?: () => void;
}) {
  // Not cached: every pushed list has its own loader, and a shared cache would briefly show
  // another list's entries.
  const entries = usePromise(load, [], { onError: (err) => void showError(err) });
  const ctx = useCtx(onChanged, entries.revalidate);
  const days = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    for (const e of [...(entries.data ?? [])].sort((a, b) => b.start - a.start)) {
      const key = dateKey(fromUnix(e.start));
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    return [...groups.values()];
  }, [entries.data]);
  return (
    <List navigationTitle={title} searchBarPlaceholder="Filter entries…" isLoading={entries.isLoading || ctx.isLoading}>
      <List.EmptyView title="No time entries" />
      {days.map((list) => (
        <List.Section
          key={list[0].id}
          title={fmtDay(fromUnix(list[0].start))}
          subtitle={fmtHM(list.reduce((s, e) => s + e.duration, 0))}
        >
          {list.map((e) => (
            <EntryListItem key={e.id} entry={e} ctx={ctx} />
          ))}
        </List.Section>
      ))}
    </List>
  );
}
