import { Action, ActionPanel, Form, Icon, showHUD, showToast, Toast, useNavigation } from "@raycast/api";
import { useMemo, useState } from "react";
import { client, refreshMenuBar, showError, startTimer } from "../api";
import { useCatalog } from "../hooks";
import { lastUsedTask, PATH_SEPARATOR } from "../lib/catalog";
import { atMinutes, clock, fmtHM, fromUnix, parseClock, parseDuration, startOfDay } from "../lib/format";
import type { Entry, Project } from "../lib/types";

/** Single note field (start with note, stop with note, edit the timer note). */
export function NoteForm({
  title,
  action,
  initial = "",
  onSubmit,
}: {
  title: string;
  action: string;
  initial?: string;
  onSubmit: (note: string) => Promise<void>;
}) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle={title}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            icon={Icon.Check}
            title={action}
            onSubmit={async ({ note }: { note: string }) => {
              await onSubmit(note.trim());
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea id="note" title="Note" defaultValue={initial} placeholder="What are you working on?" autoFocus />
    </Form>
  );
}

interface NewTaskFormProps {
  /** Preselected project; the dropdown still allows another one. */
  project?: Project;
  /** Prefilled name (e.g. the search query). */
  name?: string;
  onSaved?: () => void;
  /** Used as a top-level command: confirm with a HUD (closes Raycast) instead of popping. */
  isRoot?: boolean;
}

/**
 * Create a task in a project, optionally starting its timer right away. Without a preset project
 * the most recently worked one is preselected; archived projects are not offered.
 */
export function NewTaskForm({ project: preset, name: name0 = "", onSaved, isRoot = false }: NewTaskFormProps) {
  const { pop } = useNavigation();
  const { data: catalog, isLoading } = useCatalog();
  const [name, setName] = useState(name0);
  const [chosen, setChosen] = useState(preset ? String(preset.id) : "");
  const [errors, setErrors] = useState<{ name?: string; project?: string }>({});

  const projects = useMemo(
    () =>
      (catalog?.projects ?? [])
        .filter((p) => !p.project.effectively_archived || String(p.project.id) === chosen)
        .sort((a, b) => (b.project.last_worked ?? 0) - (a.project.last_worked ?? 0)),
    [catalog, chosen],
  );
  // Until the user picks one (or the catalog loads), fall back to the most recent project.
  const projectId = chosen || String(projects[0]?.project.id ?? "");
  const project = projects.find((p) => String(p.project.id) === projectId)?.project ?? preset;

  async function submit(start: boolean) {
    const trimmed = name.trim();
    const next = { name: trimmed ? undefined : "Name is required", project: project ? undefined : "Pick a project" };
    setErrors(next);
    if (!trimmed || !project) return;
    try {
      const task = await client().createTask(project.id, trimmed);
      const label = `${task.name} (${project.name})`;
      if (start) {
        // startTimer reports success or failure itself.
        await startTimer(task.id, label, "", isRoot ? "hud" : "toast");
      } else if (isRoot) {
        await showHUD(`Created ${label}`);
      } else {
        await showToast({ style: Toast.Style.Success, title: `Created ${label}` });
      }
      onSaved?.();
      if (!isRoot) pop();
    } catch (err) {
      await showError(err, "Could not create the task");
    }
  }

  return (
    <Form
      navigationTitle={preset ? `New Task in ${preset.name}` : "New Task"}
      isLoading={isLoading}
      actions={
        <ActionPanel>
          <Action.SubmitForm icon={Icon.Check} title="Create Task" onSubmit={() => submit(false)} />
          <Action.SubmitForm icon={Icon.Play} title="Create and Start Timer" onSubmit={() => submit(true)} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title="Name"
        value={name}
        error={errors.name}
        onChange={(v) => {
          setName(v);
          setErrors((e) => ({ ...e, name: undefined }));
        }}
        autoFocus
      />
      <Form.Dropdown
        id="project"
        title="Project"
        value={projectId}
        error={errors.project}
        onChange={(v) => {
          setChosen(v);
          setErrors((e) => ({ ...e, project: undefined }));
        }}
      >
        {projects.map((p) => (
          <Form.Dropdown.Item
            key={p.project.id}
            value={String(p.project.id)}
            title={[p.category?.name, p.project.name].filter(Boolean).join(PATH_SEPARATOR)}
            icon={{ source: Icon.CircleFilled, tintColor: p.project.color }}
          />
        ))}
      </Form.Dropdown>
      <Form.Description text="Rate, rounding and other settings can be set in the web app." />
    </Form>
  );
}

interface EntryFormProps {
  /** Edit this entry. */
  item?: Entry;
  /** Create a new entry prefilled from this one (Duplicate). */
  copyOf?: Entry;
  defaults?: { projectId?: number; taskId?: number };
  onSaved?: () => void;
}

/**
 * Create, edit or duplicate a time entry. Mirrors the web form: editing start/end recomputes the
 * duration (which stays editable, 0 allowed); an end before the start means the next day;
 * cluster-mode projects have no clock times (end = start + duration).
 */
export function EntryForm({ item, copyOf, defaults, onSaved }: EntryFormProps) {
  const { pop } = useNavigation();
  const { data: catalog, isLoading } = useCatalog();
  const source = item ?? copyOf;
  const start0 = source ? fromUnix(source.start) : new Date(Date.now() - 3600 * 1000);
  const end0 = source ? fromUnix(source.end) : new Date();

  const [projectId, setProjectId] = useState(String(source?.project_id ?? defaults?.projectId ?? ""));
  const [taskId, setTaskId] = useState(String(source?.task_id ?? defaults?.taskId ?? ""));
  const [date, setDate] = useState<Date | null>(startOfDay(start0));
  const [start, setStart] = useState(clock(source?.start ?? Math.floor(start0.getTime() / 1000)));
  const [end, setEnd] = useState(clock(source?.end ?? Math.floor(end0.getTime() / 1000)));
  const [duration, setDuration] = useState(
    fmtHM(source ? source.duration : Math.round((end0.getTime() - start0.getTime()) / 60000)),
  );
  const [note, setNote] = useState(source?.note ?? "");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  // Archived projects/tasks are not offered, except the current value (so editing works).
  const projects = useMemo(
    () =>
      (catalog?.projects ?? [])
        .filter((p) => !p.project.effectively_archived || String(p.project.id) === projectId)
        .sort((a, b) => (b.project.last_worked ?? 0) - (a.project.last_worked ?? 0)),
    [catalog, projectId],
  );
  const tasks = useMemo(
    () =>
      (catalog?.tasks ?? []).filter(
        (t) =>
          String(t.task.project_id) === projectId && (!t.task.effectively_archived || String(t.task.id) === taskId),
      ),
    [catalog, projectId, taskId],
  );
  const project = projects.find((p) => String(p.project.id) === projectId)?.project;
  const cluster = project?.tracking_mode === "cluster";

  const recompute = (s: string, e: string) => {
    const a = parseClock(s);
    const b = parseClock(e);
    if (a !== null && b !== null) setDuration(fmtHM(b >= a ? b - a : b + 1440 - a));
  };

  const title = item ? "Edit Time Entry" : copyOf ? "Duplicate Time Entry" : "Log Time";

  async function submit() {
    const next: Record<string, string> = {};
    const minutes = parseDuration(duration);
    const startMin = parseClock(start);
    const endMin = parseClock(end);
    if (!taskId) next.taskId = "Select a task";
    if (!date) next.date = "Pick a date";
    if (minutes === null) next.duration = "Use h:mm, e.g. 1:30";
    if (startMin === null) next.start = "Use HH:MM";
    if (!cluster && endMin === null) next.end = "Use HH:MM";
    setErrors(next);
    if (Object.keys(next).length > 0 || !date || minutes === null || startMin === null) return;

    const from = atMinutes(date, startMin);
    let to = cluster || endMin === null ? from + minutes * 60 : atMinutes(date, endMin);
    if (to < from) to += 24 * 3600; // crosses midnight
    const body = { task_id: Number(taskId), start: from, end: to, duration: minutes, note: note.trim() };
    try {
      const saved = item ? await client().updateEntry(item.id, body) : await client().createEntry(body);
      await refreshMenuBar();
      onSaved?.();
      const message = `${item ? "Updated" : "Logged"} ${fmtHM(saved.duration)} · ${saved.task_name}`;
      await showToast({ style: Toast.Style.Success, title: message });
      pop();
    } catch (err) {
      await showError(err, "Could not save the entry");
    }
  }

  return (
    <Form
      navigationTitle={title}
      isLoading={isLoading}
      actions={
        <ActionPanel>
          <Action.SubmitForm icon={Icon.Check} title={item ? "Save Entry" : "Log Time"} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        id="project"
        title="Project"
        value={projectId}
        onChange={(value) => {
          setProjectId(value);
          // Keep the task if it belongs to the new project, otherwise pick the project's last-used task.
          const current = catalog?.tasks.find((t) => String(t.task.id) === taskId);
          if (!current || String(current.task.project_id) !== value) {
            setTaskId(catalog ? String(lastUsedTask(catalog, Number(value))?.task.id ?? "") : "");
          }
        }}
      >
        {projects.map((p) => (
          <Form.Dropdown.Item
            key={p.project.id}
            value={String(p.project.id)}
            title={[p.category?.name, p.project.name].filter(Boolean).join(PATH_SEPARATOR)}
            icon={{ source: Icon.CircleFilled, tintColor: p.project.color }}
          />
        ))}
      </Form.Dropdown>
      <Form.Dropdown
        id="taskId"
        title="Task"
        value={taskId}
        error={errors.taskId}
        onChange={(value) => {
          setTaskId(value);
          setErrors((e) => ({ ...e, taskId: undefined }));
        }}
      >
        {tasks.map((t) => (
          <Form.Dropdown.Item key={t.task.id} value={String(t.task.id)} title={t.task.name} />
        ))}
      </Form.Dropdown>
      <Form.DatePicker
        id="date"
        title="Date"
        type={Form.DatePicker.Type.Date}
        value={date}
        onChange={setDate}
        error={errors.date}
      />
      {!cluster && (
        <Form.TextField
          id="start"
          title="Start"
          placeholder="HH:MM"
          value={start}
          error={errors.start}
          onChange={(v) => {
            setStart(v);
            recompute(v, end);
            setErrors((e) => ({ ...e, start: undefined }));
          }}
        />
      )}
      {!cluster && (
        <Form.TextField
          id="end"
          title="End"
          placeholder="HH:MM"
          value={end}
          error={errors.end}
          onChange={(v) => {
            setEnd(v);
            recompute(start, v);
            setErrors((e) => ({ ...e, end: undefined }));
          }}
        />
      )}
      <Form.TextField
        id="duration"
        title="Duration"
        placeholder="h:mm"
        info="Calculated from start and end; can be changed (0:00 is allowed)."
        value={duration}
        error={errors.duration}
        onChange={(v) => {
          setDuration(v);
          setErrors((e) => ({ ...e, duration: undefined }));
        }}
      />
      <Form.TextArea id="note" title="Note" value={note} onChange={setNote} />
      {cluster && <Form.Description text="This project uses cluster mode: only the date and duration are recorded." />}
    </Form>
  );
}
