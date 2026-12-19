import { Action, ActionPanel, Alert, Color, Icon, Keyboard, List, confirmAlert } from "@raycast/api";
import { client, openInZeitify, refreshMenuBar, setTimerNote, showError, startTimer, stopTimer } from "../api";
import type { Catalog, CategoryItem, ProjectItem, TaskItem } from "../lib/catalog";
import { lastUsedTask, PATH_SEPARATOR } from "../lib/catalog";
import { clock, fmtDay, fmtElapsed, fmtHM, fromUnix, timeAgo } from "../lib/format";
import { links } from "../lib/links";
import type { Entry, NoteMatch, TimerState } from "../lib/types";
import { EntryForm, NewTaskForm, NoteForm } from "./forms";
import { CategoryProjectsList, EntriesList, ProjectTasksList } from "./lists";

/** What every item needs: the data it acts on and a way to reload after a change. */
export interface Ctx {
  catalog: Catalog | undefined;
  timer: TimerState | undefined;
  refresh: () => void;
}

const SHORTCUTS = {
  logTime: { modifiers: ["cmd"], key: "l" } as Keyboard.Shortcut,
  showEntries: { modifiers: ["cmd", "shift"], key: "e" } as Keyboard.Shortcut,
  openEntries: { modifiers: ["cmd", "shift"], key: "o" } as Keyboard.Shortcut,
};

const colorIcon = (color: string) => ({ source: Icon.CircleFilled, tintColor: color });
const archivedTag: List.Item.Accessory = { tag: { value: "archived", color: Color.SecondaryText } };

function OpenAction({ hash, title = "Open in Zeitify" }: { hash: string; title?: string }) {
  return (
    <Action
      icon={Icon.Globe}
      title={title}
      shortcut={Keyboard.Shortcut.Common.Open}
      onAction={() => openInZeitify(hash)}
    />
  );
}

function RefreshAction({ ctx }: { ctx: Ctx }) {
  return (
    <Action
      icon={Icon.ArrowClockwise}
      title="Reload"
      shortcut={Keyboard.Shortcut.Common.Refresh}
      onAction={ctx.refresh}
    />
  );
}

/** Archive / unarchive a category, project or task (only its own flag, like the web app). */
function ArchiveAction({ item, ctx }: { item: CategoryItem | ProjectItem | TaskItem; ctx: Ctx }) {
  const archived =
    item.type === "category"
      ? item.category.archived
      : item.type === "project"
        ? item.project.archived
        : item.task.archived;
  const name =
    item.type === "category" ? item.category.name : item.type === "project" ? item.project.name : item.task.name;
  return (
    <Action
      icon={archived ? Icon.Undo : Icon.Box}
      title={archived ? "Unarchive" : "Archive"}
      shortcut={Keyboard.Shortcut.Common.Remove}
      onAction={async () => {
        try {
          const c = client();
          if (item.type === "category") await c.updateCategory(item.category, { archived: !archived });
          else if (item.type === "project") await c.updateProject(item.project, { archived: !archived });
          else await c.updateTask(item.task, { archived: !archived });
          await refreshMenuBar();
          ctx.refresh();
        } catch (err) {
          await showError(err, `Could not ${archived ? "unarchive" : "archive"} "${name}"`);
        }
      }}
    />
  );
}

// ---------- running timer ----------

export function RunningItem({ ctx, now }: { ctx: Ctx; now: number }) {
  const t = ctx.timer;
  if (!t?.running || !t.task_id) return null;
  return (
    <List.Item
      id="running"
      icon={{ source: Icon.Stopwatch, tintColor: t.project_color }}
      title={t.task_name ?? ""}
      subtitle={[t.project_name, t.note].filter(Boolean).join(" · ")}
      accessories={[
        { text: `since ${clock(t.started_at ?? 0)}` },
        { tag: { value: fmtElapsed(now - (t.started_at ?? now)), color: Color.Green } },
      ]}
      actions={
        <ActionPanel>
          <Action icon={Icon.Stop} title="Stop Timer" onAction={async () => (await stopTimer(), ctx.refresh())} />
          <Action.Push
            icon={Icon.Stop}
            title="Stop with Note…"
            target={
              <NoteForm
                title="Stop with Note"
                action="Stop Timer"
                initial={t.note}
                onSubmit={async (note) => (await stopTimer(note), ctx.refresh())}
              />
            }
          />
          <Action.Push
            icon={Icon.Pencil}
            title="Edit Note…"
            shortcut={Keyboard.Shortcut.Common.Edit}
            target={
              <NoteForm
                title="Timer Note"
                action="Save Note"
                initial={t.note}
                onSubmit={async (note) => (await setTimerNote(note), ctx.refresh())}
              />
            }
          />
          <OpenAction hash={links.task(t.task_id)} />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- task ----------

export function TaskListItem({ item, ctx, showPath = true }: { item: TaskItem; ctx: Ctx; showPath?: boolean }) {
  const { task, project } = item;
  const running = ctx.timer?.running && ctx.timer.task_id === task.id;
  const archived = task.effectively_archived;
  const label = `${task.name} (${project.name})`;
  return (
    <List.Item
      id={`task-${task.id}`}
      icon={colorIcon(project.color)}
      title={task.name}
      subtitle={showPath ? item.path : undefined}
      keywords={[project.name, item.category?.name ?? ""]}
      accessories={[
        ...(archived ? [archivedTag] : []),
        ...(running ? [{ tag: { value: "running", color: Color.Green } }] : []),
        { text: fmtHM(task.total_minutes), tooltip: "Total time" },
        { text: timeAgo(task.last_worked), tooltip: "Last worked" },
      ]}
      actions={
        <ActionPanel>
          {!archived &&
            (running ? (
              <Action icon={Icon.Stop} title="Stop Timer" onAction={async () => (await stopTimer(), ctx.refresh())} />
            ) : (
              <Action
                icon={Icon.Play}
                title="Start Timer"
                onAction={async () => (await startTimer(task.id, label), ctx.refresh())}
              />
            ))}
          {!archived && (
            <Action.Push
              icon={Icon.Play}
              title="Start with Note…"
              target={
                <NoteForm
                  title={`Start ${task.name}`}
                  action="Start Timer"
                  onSubmit={async (note) => (await startTimer(task.id, label, note), ctx.refresh())}
                />
              }
            />
          )}
          {!archived && (
            <Action.Push
              icon={Icon.PlusCircle}
              title="Log Time…"
              shortcut={SHORTCUTS.logTime}
              target={<EntryForm defaults={{ taskId: task.id, projectId: project.id }} onSaved={ctx.refresh} />}
            />
          )}
          {!archived && (
            <Action.Push
              icon={Icon.NewDocument}
              title={`New Task in ${project.name}…`}
              shortcut={Keyboard.Shortcut.Common.New}
              target={<NewTaskForm project={project} onSaved={ctx.refresh} />}
            />
          )}
          <Action.Push
            icon={Icon.List}
            title="Show Entries"
            shortcut={SHORTCUTS.showEntries}
            target={
              <EntriesList
                title={`${task.name} · ${project.name}`}
                load={() => client().entries({ task_id: task.id })}
                onChanged={ctx.refresh}
              />
            }
          />
          <OpenAction hash={links.task(task.id)} />
          <ArchiveAction item={item} ctx={ctx} />
          <Action.CopyToClipboard
            title="Copy Path"
            content={`${item.path}${PATH_SEPARATOR}${task.name}`}
            shortcut={Keyboard.Shortcut.Common.Copy}
          />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- create ----------

/** "Create Task "query"…" at the end of search results: the query becomes the name. */
export function CreateTaskItem({ name, ctx }: { name: string; ctx: Ctx }) {
  return (
    <List.Item
      id="create-task"
      icon={Icon.PlusCircle}
      title={`Create Task “${name}”…`}
      actions={
        <ActionPanel>
          <Action.Push
            icon={Icon.PlusCircle}
            title="Create Task…"
            target={<NewTaskForm name={name} onSaved={ctx.refresh} />}
          />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- project ----------

export function ProjectListItem({ item, ctx }: { item: ProjectItem; ctx: Ctx }) {
  const { project } = item;
  const archived = project.effectively_archived;
  const next = ctx.catalog ? lastUsedTask(ctx.catalog, project.id) : null;
  const tasksList = <ProjectTasksList projectId={project.id} title={project.name} onChanged={ctx.refresh} />;
  return (
    <List.Item
      id={`project-${project.id}`}
      icon={colorIcon(project.color)}
      title={project.name}
      subtitle={item.path}
      accessories={[
        ...(archived ? [archivedTag] : []),
        { text: fmtHM(project.total_minutes), tooltip: "Total time" },
        { text: timeAgo(project.last_worked), tooltip: "Last worked" },
      ]}
      actions={
        <ActionPanel>
          {/* ↵ starts the project's last-used task; ⌘↵ drills into its tasks. */}
          {!archived && next ? (
            <Action
              icon={Icon.Play}
              title={`Start Timer on ${next.task.name}`}
              onAction={async () => (
                await startTimer(next.task.id, `${next.task.name} (${project.name})`),
                ctx.refresh()
              )}
            />
          ) : null}
          <Action.Push icon={Icon.List} title="Show Tasks" target={tasksList} />
          {!archived && (
            <Action.Push
              icon={Icon.NewDocument}
              title="New Task…"
              shortcut={Keyboard.Shortcut.Common.New}
              target={<NewTaskForm project={project} onSaved={ctx.refresh} />}
            />
          )}
          {!archived && (
            <Action.Push
              icon={Icon.PlusCircle}
              title="Log Time…"
              shortcut={SHORTCUTS.logTime}
              target={<EntryForm defaults={{ projectId: project.id, taskId: next?.task.id }} onSaved={ctx.refresh} />}
            />
          )}
          <OpenAction hash={links.project(project.id)} />
          <OpenAction hash={links.projectEntries(project.id)} title="Open Time Entries in Zeitify" />
          <Action
            icon={Icon.BarChart}
            title="Open Analytics in Zeitify"
            shortcut={SHORTCUTS.openEntries}
            onAction={() => openInZeitify(links.projectAnalytics(project.id))}
          />
          <ArchiveAction item={item} ctx={ctx} />
          <Action.CopyToClipboard title="Copy Name" content={project.name} shortcut={Keyboard.Shortcut.Common.Copy} />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- category ----------

export function CategoryListItem({ item, ctx }: { item: CategoryItem; ctx: Ctx }) {
  const { category } = item;
  const active = item.projects.filter((p) => !p.project.archived).length;
  return (
    <List.Item
      id={`category-${category.id}`}
      icon={Icon.Folder}
      title={category.name}
      accessories={[...(item.hidden ? [archivedTag] : []), { text: `${active} project${active === 1 ? "" : "s"}` }]}
      actions={
        <ActionPanel>
          <Action.Push
            icon={Icon.List}
            title="Show Projects"
            target={<CategoryProjectsList categoryId={category.id} title={category.name} onChanged={ctx.refresh} />}
          />
          <OpenAction hash={links.category(category.id)} />
          <ArchiveAction item={item} ctx={ctx} />
          <Action.CopyToClipboard title="Copy Name" content={category.name} shortcut={Keyboard.Shortcut.Common.Copy} />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- note group (search result) ----------

export function NoteListItem({ match, ctx }: { match: NoteMatch; ctx: Ctx }) {
  const label = `${match.task_name} (${match.project_name})`;
  const firstLine = match.note.split("\n")[0];
  return (
    <List.Item
      id={`note-${match.task_id}-${match.note}`}
      icon={{ source: Icon.Text, tintColor: match.project_color }}
      title={firstLine}
      subtitle={[match.category_name, match.project_name, match.task_name].filter(Boolean).join(PATH_SEPARATOR)}
      accessories={[
        ...(match.effectively_archived ? [archivedTag] : []),
        { text: `${match.count}×`, tooltip: `${match.count} entries, ${fmtHM(match.total_minutes)} in total` },
        { text: timeAgo(match.last_used), tooltip: "Last used" },
      ]}
      actions={
        <ActionPanel>
          {!match.effectively_archived && (
            <Action
              icon={Icon.Play}
              title="Continue (Start with This Note)"
              onAction={async () => (await startTimer(match.task_id, label, match.note), ctx.refresh())}
            />
          )}
          <Action.Push
            icon={Icon.List}
            title="Show Matching Entries"
            target={
              <EntriesList
                title={firstLine}
                load={async () =>
                  (await client().entries({ task_id: match.task_id })).filter((e) => e.note === match.note)
                }
                onChanged={ctx.refresh}
              />
            }
          />
          {match.entry_ids[0] !== undefined && (
            <OpenAction hash={links.entry(match.entry_ids[0])} title="Open Latest Entry in Zeitify" />
          )}
          <Action.CopyToClipboard title="Copy Note" content={match.note} shortcut={Keyboard.Shortcut.Common.Copy} />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}

// ---------- time entry ----------

export const entryText = (e: Entry) =>
  `${fmtDay(fromUnix(e.start))} ${e.tracking_mode === "cluster" ? "" : `${clock(e.start)}–${clock(e.end)} `}· ` +
  `${[e.category_name, e.project_name, e.task_name].filter(Boolean).join(PATH_SEPARATOR)} · ${fmtHM(e.duration)}` +
  (e.note ? ` · ${e.note}` : "");

export function EntryListItem({ entry, ctx, showDay = false }: { entry: Entry; ctx: Ctx; showDay?: boolean }) {
  const label = `${entry.task_name} (${entry.project_name})`;
  const range = entry.tracking_mode === "cluster" ? "" : `${clock(entry.start)}–${clock(entry.end)}`;
  return (
    <List.Item
      id={`entry-${entry.id}`}
      icon={colorIcon(entry.project_color)}
      title={entry.task_name}
      subtitle={[entry.project_name, entry.note.split("\n")[0]].filter(Boolean).join(" · ")}
      accessories={[
        ...(showDay ? [{ text: fmtDay(fromUnix(entry.start)) }] : []),
        ...(range ? [{ text: range }] : []),
        { tag: fmtHM(entry.duration) },
      ]}
      actions={
        <ActionPanel>
          <Action
            icon={Icon.Play}
            title="Continue"
            onAction={async () => (await startTimer(entry.task_id, label, entry.note), ctx.refresh())}
          />
          <Action.Push
            icon={Icon.CopyClipboard}
            title="Duplicate…"
            shortcut={Keyboard.Shortcut.Common.Duplicate}
            target={<EntryForm copyOf={entry} onSaved={ctx.refresh} />}
          />
          <Action.Push
            icon={Icon.Pencil}
            title="Edit…"
            shortcut={Keyboard.Shortcut.Common.Edit}
            target={<EntryForm item={entry} onSaved={ctx.refresh} />}
          />
          <Action
            icon={Icon.Trash}
            title="Delete Entry"
            style={Action.Style.Destructive}
            shortcut={Keyboard.Shortcut.Common.Remove}
            onAction={async () => {
              const ok = await confirmAlert({
                title: "Delete this time entry?",
                message: entryText(entry),
                primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
              });
              if (!ok) return;
              try {
                await client().deleteEntry(entry.id);
                await refreshMenuBar();
                ctx.refresh();
              } catch (err) {
                await showError(err, "Could not delete the entry");
              }
            }}
          />
          <OpenAction hash={links.entry(entry.id)} />
          <Action.CopyToClipboard
            title="Copy as Text"
            content={entryText(entry)}
            shortcut={Keyboard.Shortcut.Common.Copy}
          />
          <RefreshAction ctx={ctx} />
        </ActionPanel>
      }
    />
  );
}
