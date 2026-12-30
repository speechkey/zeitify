import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import Modal from './Modal'
import Select from './Select'
import { useConfirm } from './Confirm'
import { OpenNewWindow, Refresh, Trash } from '../icons'
import { pluginFor } from '../integrations'
import { fmtHM, fromUnix, parseLocal, selectable, toDateInput, toTimeInput, toUnix } from '../utils'

const numOrNull = (s) => (s === '' || s === null || s === undefined ? null : Number(s))
/** Options for <Select>: records by id and name, optionally after an entry for "nothing". */
const toOptions = (items) => items.map((x) => ({ value: x.id, label: x.name }))
const NONE = { value: '', label: '— none —' }
const strOrEmpty = (v) => (v === null || v === undefined ? '' : String(v))

/** Parses "h:mm", "h" or "1.5" into minutes; returns null for empty and NaN for garbage. */
export function parseHM(s) {
  s = (s || '').trim()
  if (!s) return null
  if (s.includes(':')) {
    const [h, m] = s.split(':')
    if (!/^\d+$/.test(h || '0') || !/^\d{1,2}$/.test(m)) return NaN
    return Number(h || 0) * 60 + Number(m)
  }
  const n = Number(s.replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 60) : NaN
}

/** Hours + minutes input that reports a total in minutes (null when both are empty). */
function DurationInput({ value, onChange }) {
  const h = value === null || value === undefined ? '' : Math.floor(value / 60)
  const m = value === null || value === undefined ? '' : value % 60
  const update = (hh, mm) => {
    if (hh === '' && mm === '') return onChange(null)
    onChange(Math.max(0, Number(hh || 0)) * 60 + Math.max(0, Number(mm || 0)))
  }
  return (
    <span className="duration-input">
      <input type="number" min="0" placeholder="h" value={h} onChange={(e) => update(e.target.value, m)} />
      <span>h</span>
      <input type="number" min="0" max="59" placeholder="m" value={m} onChange={(e) => update(h, e.target.value)} />
      <span>m</span>
    </span>
  )
}

/** Shown on edit forms only; new items always start active. */
function ArchivedCheckbox({ checked, onChange, hint }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      Archived
      <small className="hint">{hint}</small>
    </label>
  )
}

function FormShell({ title, onClose, onSubmit, onDelete, error, children }) {
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    try {
      await onSubmit()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="form"
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            e.currentTarget.requestSubmit()
          }
        }}
      >
        {children}
        {error && <div className="error">{error}</div>}
        <div className="form-actions">
          {onDelete && (
            <button type="button" className="danger" onClick={onDelete}>
              <Trash />
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Shared save/delete plumbing: runs the call, reports errors inline, closes on success.
 * With `confirmOptions` (see useConfirm) the user is asked first.
 */
function useSaver(onSaved, onClose) {
  const [error, setError] = useState(null)
  const confirm = useConfirm()
  const run = async (fn, confirmOptions) => {
    if (confirmOptions && !(await confirm(confirmOptions))) return
    setError(null)
    try {
      await fn()
      onSaved()
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }
  return [error, run, setError]
}

// ---------- category ----------

export function CategoryForm({ item, onSaved, onClose }) {
  const [name, setName] = useState(item?.name || '')
  const [archived, setArchived] = useState(item?.archived || false)
  const [error, run] = useSaver(onSaved, onClose)
  return (
    <FormShell
      title={item ? 'Edit category' : 'New category'}
      onClose={onClose}
      error={error}
      onSubmit={() => run(() => (item ? api.categories.update(item.id, { name, archived }) : api.categories.create({ name })))}
      onDelete={item && (() =>
            run(() => api.categories.remove(item.id), {
              title: `Delete category "${item.name}"?`,
              message: 'Its projects are kept and become uncategorized.',
            }))}
    >
      <label>
        Name *
        <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {item && <ArchivedCheckbox checked={archived} onChange={setArchived} hint="Hides the category with all its projects and tasks." />}
    </FormShell>
  )
}

// ---------- project ----------

const DEFAULT_COLORS = ['#4363d8', '#e6194b', '#3cb44b', '#f58231', '#911eb4', '#46a5a5', '#f032e6', '#9a6324']

const TRACKING_MODES = [
  { value: '', label: '— default (slot) —' },
  { value: 'slot', label: 'Slot mode' },
  { value: 'cluster', label: 'Cluster mode' },
]

export function ProjectForm({ item, defaults, onSaved, onClose }) {
  const [categories, setCategories] = useState([])
  const [projects, setProjects] = useState([])
  const [customers, setCustomers] = useState([])
  const [f, setF] = useState(() => ({
    name: item?.name || '',
    category_id: strOrEmpty(item?.category_id ?? defaults?.category_id),
    customer_id: strOrEmpty(item?.customer_id),
    color: item?.color || DEFAULT_COLORS[Math.floor(Math.random() * DEFAULT_COLORS.length)],
    due_date: item?.due_date || '',
    hourly_rate: strOrEmpty(item?.hourly_rate),
    planned_budget: strOrEmpty(item?.planned_budget),
    planned_minutes: item?.planned_minutes ?? null,
    tracking_mode: item?.tracking_mode || '',
    copy_tasks_from: strOrEmpty(item?.copy_tasks_from),
    archived: item?.archived || false,
  }))
  const [error, run] = useSaver(onSaved, onClose)
  const set = (patch) => setF((prev) => ({ ...prev, ...patch }))

  useEffect(() => {
    api.categories.list().then(setCategories)
    api.projects.list().then(setProjects)
    api.customers.list().then(setCustomers)
  }, [])

  const body = () => ({
    name: f.name,
    category_id: numOrNull(f.category_id),
    customer_id: numOrNull(f.customer_id),
    color: f.color,
    due_date: f.due_date || null,
    hourly_rate: numOrNull(f.hourly_rate),
    planned_budget: numOrNull(f.planned_budget),
    planned_minutes: f.planned_minutes,
    tracking_mode: f.tracking_mode || null,
    copy_tasks_from: numOrNull(f.copy_tasks_from),
    archived: f.archived,
  })

  const customerRate = customers.find((c) => String(c.id) === f.customer_id)?.hourly_rate ?? null
  return (
    <FormShell
      title={item ? 'Edit project' : 'New project'}
      onClose={onClose}
      error={error}
      onSubmit={() => run(() => (item ? api.projects.update(item.id, body()) : api.projects.create(body())))}
      onDelete={item && (() =>
            run(() => api.projects.remove(item.id), {
              title: `Delete project "${item.name}"?`,
              message: 'All its tasks and time entries are deleted too. Archive it instead to keep them. This cannot be undone.',
            }))}
    >
      <label>
        Name *
        <input autoFocus required value={f.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="row">
        <label>
          Category
          <Select
            label="Category"
            value={f.category_id}
            options={[NONE, ...toOptions(selectable(categories, f.category_id))]}
            onChange={(v) => set({ category_id: v })}
          />
        </label>
        <label>
          Color *
          <span className="color-input">
            <input type="color" value={f.color.length === 7 ? f.color : '#000000'} onChange={(e) => set({ color: e.target.value })} />
            <input required pattern="#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})" value={f.color} onChange={(e) => set({ color: e.target.value })} />
          </span>
        </label>
      </div>
      <label>
        Customer
        <Select
          label="Customer"
          value={f.customer_id}
          options={[NONE, ...toOptions(customers)]}
          onChange={(v) => set({ customer_id: v })}
        />
        <small className="hint">Timesheets and invoices for this project's time entries use the customer's templates.</small>
      </label>
      <div className="row">
        <label>
          Due date
          <input type="date" value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} />
        </label>
        <label>
          Default hourly rate
          <input
            type="number"
            min="0"
            step="0.01"
            value={f.hourly_rate}
            placeholder={customerRate != null ? `${customerRate} (customer)` : undefined}
            onChange={(e) => set({ hourly_rate: e.target.value })}
          />
          {customerRate != null && <small className="hint">Empty: tasks without a rate use the customer's.</small>}
        </label>
      </div>
      <div className="row">
        <label>
          Planned budget
          <input type="number" min="0" step="0.01" value={f.planned_budget} onChange={(e) => set({ planned_budget: e.target.value })} />
        </label>
        <label>
          Planned time
          <DurationInput value={f.planned_minutes} onChange={(v) => set({ planned_minutes: v })} />
        </label>
      </div>
      <label>
        Timer tracking mode
        <Select
          label="Timer tracking mode"
          value={f.tracking_mode}
          options={TRACKING_MODES}
          onChange={(v) => set({ tracking_mode: v })}
        />
        <small className="hint">
          {f.tracking_mode === 'cluster'
            ? 'Recorded times of the same task are merged into one sum per day. Start and end times are not displayed.'
            : 'For each timer, a time entry including start and end time is created.'}
        </small>
      </label>
      <label>
        Copy tasks from
        <Select
          label="Copy tasks from"
          disabled={!!item}
          value={f.copy_tasks_from}
          options={[NONE, ...toOptions(selectable(projects, f.copy_tasks_from).filter((p) => p.id !== item?.id))]}
          onChange={(v) => set({ copy_tasks_from: v })}
        />
        {!item && <small className="hint">The tasks of the selected project are copied when this project is created.</small>}
      </label>
      {item && <ArchivedCheckbox checked={f.archived} onChange={(v) => set({ archived: v })} hint="Hides the project with all its tasks." />}
    </FormShell>
  )
}

// ---------- task ----------

const ROUNDING_MINUTES = [NONE, ...[1, 5, 6, 10, 15, 30, 60].map((n) => ({ value: n, label: `${n} minutes` }))]
const ROUNDING_METHODS = [
  { value: 'down', label: 'Down' },
  { value: 'nearest', label: 'Nearest' },
  { value: 'up', label: 'Up' },
]

/**
 * The data fetched for a task's reference, shown by the integration's frontend plugin, with
 * the core's refresh action and last-update time.
 */
function ReferenceMetadata({ task, plugin, onRefreshed }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const { MetadataView } = plugin
  const refresh = async () => {
    setBusy(true)
    setError(null)
    try {
      onRefreshed(await api.tasks.sync(task.id))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="reference-meta">
      <MetadataView task={task} />
      <div className="reference-meta-foot">
        <span className="muted small-text">
          {task.metadata_synced_at ? `Updated ${new Date(task.metadata_synced_at * 1000).toLocaleString()}` : ''}
        </span>
        <span className="spacer" />
        <button type="button" className="small" disabled={busy} onClick={refresh}>
          <Refresh />
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  )
}

export function TaskForm({ item: initialItem, defaults, onSaved, onClose, notify }) {
  const [item, setItem] = useState(initialItem)
  const [projects, setProjects] = useState([])
  const [f, setF] = useState(() => ({
    project_id: strOrEmpty(item?.project_id ?? defaults?.project_id),
    name: item?.name || '',
    due_date: item?.due_date || '',
    hourly_rate: strOrEmpty(item?.hourly_rate),
    planned_minutes: item?.planned_minutes ?? null,
    rounding_minutes: strOrEmpty(item?.rounding_minutes),
    rounding_method: item?.rounding_method || 'nearest',
    billable: item?.billable || false,
    archived: item?.archived || false,
    reference: item?.reference || '',
    customer_account: item?.customer_account || '',
  }))
  const [error, run] = useSaver(onSaved, onClose)
  const set = (patch) => setF((prev) => ({ ...prev, ...patch }))

  useEffect(() => {
    api.projects.list().then(setProjects)
  }, [])

  // The project's integration (zeitify.yaml) decides whether tasks can reference external items.
  const integration = projects.find((p) => String(p.id) === f.project_id)?.integration
  const plugin = integration ? pluginFor(integration.type) : null
  const referenceLabel = integration?.reference_label || 'Reference'

  // Saving fetches metadata for a new reference; a failed fetch still saves and is reported.
  const save = async () => {
    const saved = item ? await api.tasks.update(item.id, body()) : await api.tasks.create(body())
    if (saved.sync_error) notify?.(`Saved, but ${referenceLabel} data could not be fetched: ${saved.sync_error}`, 'error')
    return saved
  }

  const body = () => ({
    project_id: numOrNull(f.project_id),
    name: f.name,
    due_date: f.due_date || null,
    hourly_rate: numOrNull(f.hourly_rate),
    planned_minutes: f.planned_minutes,
    rounding_minutes: numOrNull(f.rounding_minutes),
    rounding_method: f.rounding_minutes ? f.rounding_method : null,
    billable: f.billable,
    archived: f.archived,
    reference: f.reference.trim(),
    customer_account: f.customer_account.trim(),
  })

  return (
    <FormShell
      title={item ? 'Edit task' : 'New task'}
      onClose={onClose}
      error={error}
      onSubmit={() => run(save)}
      onDelete={item && (() =>
            run(() => api.tasks.remove(item.id), {
              title: `Delete task "${item.name}"?`,
              message: 'Its time entries are deleted too. Archive it instead to keep them. This cannot be undone.',
            }))}
    >
      <label>
        Project *
        <Select
          label="Project"
          required
          placeholder="Select a project"
          value={f.project_id}
          options={toOptions(selectable(projects, f.project_id))}
          onChange={(v) => set({ project_id: v })}
        />
      </label>
      <label>
        Name *
        <input autoFocus required value={f.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      {(integration || f.reference) && (
        <div className="reference-field">
          <label>
            <span className="reference-label">
              {referenceLabel}
              {item?.reference_url && item.reference === f.reference.trim() && (
                <a href={item.reference_url} target="_blank" rel="noreferrer">
                  Open
                  <OpenNewWindow />
                </a>
              )}
            </span>
            <input
              value={f.reference}
              placeholder={plugin?.referencePlaceholder || ''}
              onChange={(e) => set({ reference: e.target.value })}
            />
            {!integration && <small className="hint">This project has no integration configured; the reference is kept as text.</small>}
            {integration && !f.reference.trim() && plugin?.referenceHint && <small className="hint">{plugin.referenceHint}</small>}
          </label>
          {integration && item?.reference && item.reference === f.reference.trim() && (
            <ReferenceMetadata task={item} plugin={plugin} onRefreshed={(t) => { setItem(t); onSaved() }} />
          )}
          {integration && f.reference.trim() && f.reference.trim() !== (item?.reference || '') && (
            <small className="hint">The {referenceLabel} data is fetched when you save.</small>
          )}
        </div>
      )}
      <label>
        Customer account
        <input value={f.customer_account} placeholder="e.g. a cost center or order number" onChange={(e) => set({ customer_account: e.target.value })} />
        <small className="hint">Timesheets sum the time per account at the end.</small>
      </label>
      <div className="row">
        <label>
          Due date
          <input type="date" value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} />
        </label>
        <label>
          Hourly rate
          <input type="number" min="0" step="0.01" value={f.hourly_rate} onChange={(e) => set({ hourly_rate: e.target.value })} />
          <small className="hint">Invoices use the project's rate; this one only when the project has none, the customer's when neither has one.</small>
        </label>
      </div>
      <label>
        Planned time
        <DurationInput value={f.planned_minutes} onChange={(v) => set({ planned_minutes: v })} />
      </label>
      <div className="row">
        <label>
          Time rounding
          <Select
            label="Time rounding"
            value={f.rounding_minutes}
            options={ROUNDING_MINUTES}
            onChange={(v) => set({ rounding_minutes: v })}
          />
        </label>
        <label>
          Rounding method
          <Select
            label="Rounding method"
            disabled={!f.rounding_minutes}
            value={f.rounding_method}
            options={ROUNDING_METHODS}
            onChange={(v) => set({ rounding_method: v })}
          />
        </label>
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={f.billable} onChange={(e) => set({ billable: e.target.checked })} />
        Billable
      </label>
      {item && <ArchivedCheckbox checked={f.archived} onChange={(v) => set({ archived: v })} hint="Hides the task." />}
    </FormShell>
  )
}

// ---------- time entry ----------

/**
 * Edits `item`, or creates a new entry. With `copyOf` the new entry starts as a duplicate of
 * that entry (same task, date, times, duration and note) and is only created on save.
 * `defaults.start` (unix seconds) presets a new entry's date and start; it then lasts an hour.
 */
export function EntryForm({ item, copyOf, defaults, onSaved, onClose }) {
  const [projects, setProjects] = useState([])
  const [tasks, setTasks] = useState([])
  const source = item || copyOf
  const start0 = source ? fromUnix(source.start) : defaults?.start ? fromUnix(defaults.start) : new Date(Date.now() - 3600 * 1000)
  const end0 = source ? fromUnix(source.end) : new Date(start0.getTime() + 3600 * 1000)
  const [f, setF] = useState(() => ({
    project_id: strOrEmpty(source?.project_id ?? defaults?.project_id),
    task_id: strOrEmpty(source?.task_id ?? defaults?.task_id),
    date: toDateInput(start0),
    start: toTimeInput(start0),
    end: toTimeInput(end0),
    duration: fmtHM(source ? source.duration : Math.round((end0 - start0) / 60000)),
    note: source?.note || '',
  }))
  const [error, run, setError] = useSaver(onSaved, onClose)
  const refs = { project: useRef(null), task: useRef(null), date: useRef(null), duration: useRef(null) }

  useEffect(() => {
    api.projects.list().then(setProjects)
    api.tasks.list().then(setTasks)
  }, [])

  // Start where the user most likely types: a new entry at the project (the task when the
  // project is preset, the duration when the task is too), a duplicate at the date (usually
  // another day), an edit at the duration.
  useEffect(() => {
    const field = item ? 'duration' : copyOf ? 'date' : f.task_id ? 'duration' : f.project_id ? 'task' : 'project'
    refs[field].current?.focus()
    if (field === 'duration') refs.duration.current?.select() // typing replaces it
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const project = projects.find((p) => String(p.id) === f.project_id)
  const cluster = project?.tracking_mode === 'cluster'
  const projectTasks = useMemo(
    () => selectable(tasks, f.task_id).filter((t) => String(t.project_id) === f.project_id),
    [tasks, f.project_id, f.task_id]
  )

  // n days later at the same clock time (addDays returns midnight).
  const shiftDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())

  const times = (s) => {
    const start = parseLocal(s.date, s.start)
    let end = parseLocal(s.date, s.end)
    if (end < start) end = shiftDays(end, 1) // crosses midnight
    return { start, end }
  }

  // The duration stays fixed while the times move: a new start or duration moves the end
  // (end = start + duration), a new end moves the start (start = end - duration). Durations of
  // 24 hours or more can't be shown as clock times and move nothing.
  const set = (patch) =>
    setF((prev) => {
      const next = { ...prev, ...patch }
      const minutes = parseHM(next.duration)
      if (!next.date || !next.start || !next.end || !Number.isFinite(minutes) || minutes >= 24 * 60) return next
      if ('start' in patch || 'duration' in patch) {
        next.end = toTimeInput(new Date(parseLocal(next.date, next.start).getTime() + minutes * 60000))
      } else if ('end' in patch) {
        // The new end time is taken on the day (before, same or after) closest to the old end, so
        // entries across midnight keep working and the date may move with the start.
        const oldEnd = times(prev).end
        const typed = parseLocal(next.date, next.end)
        const end = [-1, 0, 1].map((n) => shiftDays(typed, n)).reduce((a, b) => (Math.abs(b - oldEnd) < Math.abs(a - oldEnd) ? b : a))
        const start = new Date(end.getTime() - minutes * 60000)
        next.date = toDateInput(start)
        next.start = toTimeInput(start)
      }
      return next
    })

  const submit = () => {
    const duration = parseHM(f.duration)
    if (duration === null || Number.isNaN(duration)) return setError('Duration must be h:mm, e.g. 1:30')
    if (!f.task_id) return setError('Select a task')
    let { start, end } = times(f)
    if (cluster) {
      // Cluster mode shows no clock times: keep the day and derive the end from the duration.
      end = new Date(start.getTime() + duration * 60000)
    }
    const body = { task_id: Number(f.task_id), start: toUnix(start), end: toUnix(end), duration, note: f.note }
    return run(() => (item ? api.entries.update(item.id, body) : api.entries.create(body)))
  }

  return (
    <FormShell
      title={item ? 'Edit time entry' : copyOf ? 'Duplicate time entry' : 'New time entry'}
      onClose={onClose}
      error={error}
      onSubmit={submit}
      onDelete={item && (() =>
            run(() => api.entries.remove(item.id), {
              title: 'Delete this time entry?',
              message: `${item.task_name} · ${item.project_name} · ${fmtHM(item.duration)}. This cannot be undone.`,
            }))}
    >
      <div className="row">
        <label>
          Project
          <Select
            label="Project"
            ref={refs.project}
            required
            placeholder="Select a project"
            value={f.project_id}
            options={toOptions(selectable(projects, f.project_id))}
            onChange={(v) => {
              setF({ ...f, project_id: v, task_id: '' })
              refs.task.current?.focus() // next: pick the task
            }}
          />
        </label>
        <label>
          Task *
          <Select
            label="Task"
            ref={refs.task}
            required
            placeholder="Select a task"
            value={f.task_id}
            options={toOptions(projectTasks)}
            onChange={(v) => set({ task_id: v })}
          />
        </label>
      </div>
      <div className="row">
        <label>
          Date *
          <input ref={refs.date} type="date" required value={f.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
        {!cluster && (
          <>
            <label>
              Start *
              <input type="time" required value={f.start} onChange={(e) => set({ start: e.target.value })} />
            </label>
            <label>
              End *
              <input type="time" required value={f.end} onChange={(e) => set({ end: e.target.value })} />
            </label>
          </>
        )}
        <label>
          Duration *
          <input ref={refs.duration} required placeholder="h:mm" value={f.duration} onChange={(e) => set({ duration: e.target.value })} />
        </label>
      </div>
      <label>
        Note
        <textarea rows="3" value={f.note} onChange={(e) => set({ note: e.target.value })} />
      </label>
    </FormShell>
  )
}
