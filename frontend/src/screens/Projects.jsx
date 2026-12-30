import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { CategoryForm, ProjectForm, TaskForm } from '../components/forms'
import { step, useHotkeys, useScrollIntoView } from '../hotkeys'
import { Archive, EditPencil, NavArrowDown, NavArrowRight, PlaySolid, Plus, Refresh, Square } from '../icons'
import { pluginFor } from '../integrations'
import { fmtClock, fmtHM, timeAgo, useNow } from '../utils'

const UNCATEGORIZED = 'none'
const SHOW_ARCHIVED_KEY = 'zeitify.showArchived'

function loadShowArchived() {
  try {
    return localStorage.getItem(SHOW_ARCHIVED_KEY) === '1'
  } catch {
    return false
  }
}

/** A task's reference as its integration's frontend plugin shows it. */
function TaskBadge({ plugin, task }) {
  const { TaskBadge: Badge } = plugin
  return <Badge task={task} />
}

function toggle(set, key) {
  const next = new Set(set)
  next.has(key) ? next.delete(key) : next.add(key)
  return next
}

/** Link to a task's time entries, over all time (the task filter is removable on Time entries). */
const entriesOf = (task) => `#entries?task=${task.id}&preset=all`

export default function Projects({ version, refresh, timer, onStart, onStop, notify, focus, onFocusDone }) {
  const [categories, setCategories] = useState([])
  const [projects, setProjects] = useState([])
  const [tasks, setTasks] = useState([])
  const [customers, setCustomers] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [openCats, setOpenCats] = useState(() => new Set())
  const [openProjects, setOpenProjects] = useState(() => new Set())
  const [modal, setModal] = useState(null)
  const [showArchived, setShowArchived] = useState(loadShowArchived)
  const [selected, setSelected] = useState(null) // keyboard selection: "c:<id|none>", "p:<id>", "t:<id>"
  const now = useNow(timer.running ? 1000 : 30000) // keeps "last worked" and the running clock fresh

  useEffect(() => {
    Promise.all([api.categories.list(), api.projects.list(), api.tasks.list(), api.customers.list()])
      .then(([c, p, t, cu]) => {
        setCategories(c)
        setProjects(p)
        setTasks(t)
        setCustomers(cu)
        setLoaded(true)
      })
      .catch((err) => notify(err.message, 'error'))
  }, [version, notify])

  const toggleArchived = () => {
    const next = !showArchived
    setShowArchived(next)
    try {
      localStorage.setItem(SHOW_ARCHIVED_KEY, next ? '1' : '0')
    } catch {
      // Not persisted; the toggle still works for this visit.
    }
  }

  // With archived items hidden, a category is hidden when it is archived itself, or when it has
  // projects and all of them are archived. Archived projects and tasks are hidden individually.
  const groups = useMemo(() => {
    const list = categories.map((c) => {
      const all = projects.filter((p) => p.category_id === c.id)
      const visible = showArchived ? all : all.filter((p) => !p.archived)
      const hidden = !showArchived && (c.archived || (all.length > 0 && visible.length === 0))
      return { key: String(c.id), category: c, projects: visible, hidden }
    })
    const loose = projects.filter((p) => p.category_id === null && (showArchived || !p.archived))
    if (loose.length) list.push({ key: UNCATEGORIZED, category: null, projects: loose })
    return list.filter((g) => !g.hidden)
  }, [categories, projects, showArchived])

  const tasksByProject = useMemo(() => {
    const m = {}
    for (const t of tasks) if (showArchived || !t.archived) (m[t.project_id] ||= []).push(t)
    return m
  }, [tasks, showArchived])

  const archivedCount =
    categories.filter((c) => c.archived).length + projects.filter((p) => p.archived).length + tasks.filter((t) => t.archived).length

  // Visible rows in display order, for keyboard navigation.
  const rows = useMemo(() => {
    const out = []
    for (const g of groups) {
      out.push({ key: `c:${g.key}`, kind: 'category', item: g.category, groupKey: g.key })
      if (!openCats.has(g.key)) continue
      for (const p of g.projects) {
        out.push({ key: `p:${p.id}`, kind: 'project', item: p })
        if (!openProjects.has(p.id)) continue
        for (const t of tasksByProject[p.id] || []) out.push({ key: `t:${t.id}`, kind: 'task', item: t })
      }
    }
    return out
  }, [groups, openCats, openProjects, tasksByProject])
  const current = rows.find((r) => r.key === selected) || null
  useScrollIntoView(selected)

  const toggleArchive = async (row) => {
    const { kind, item } = row
    if (!item) return // "Uncategorized" is not a real category
    const archived = !item.archived
    if (archived && !showArchived) {
      // The row is about to disappear: move the selection to its neighbour.
      const keys = rows.map((r) => r.key)
      const next = step(keys, row.key, 1)
      setSelected(next !== row.key ? next : step(keys, row.key, -1))
    }
    try {
      if (kind === 'category') await api.categories.update(item.id, { name: item.name, archived })
      else if (kind === 'project') await api.projects.update(item.id, { ...item, archived })
      else await api.tasks.update(item.id, { ...item, archived })
      notify(`"${item.name}" ${archived ? 'archived' : 'unarchived'}`)
      refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  const toggleTimer = (task) => {
    if (timer.running && timer.task_id === task.id) onStop()
    else if (task.effectively_archived) notify(`"${task.name}" is archived; unarchive it to track time`, 'error')
    else onStart(task.id)
  }

  const editModal = (row) => row.item && setModal({ kind: row.kind, item: row.item })

  // After loading, the cursor starts on the first row (unless a deep link selects an item).
  useEffect(() => {
    if (!loaded || focus) return
    setSelected((sel) => sel ?? rows[0]?.key ?? null)
  }, [loaded]) // only when a list arrives, not on every cursor move

  const next = () => setSelected(step(rows.map((r) => r.key), selected, 1))
  const prev = () => setSelected(step(rows.map((r) => r.key), selected, -1))
  // c: a new task in the project under the cursor (or the project of the task under it);
  // on a category or with no cursor, a new project.
  const taskProject =
    current?.kind === 'project' ? current.item : current?.kind === 'task' ? projects.find((p) => p.id === current.item.project_id) : null
  const newProject = () => {
    const categoryId = current?.kind === 'category' ? current.item?.id : undefined
    setModal({ kind: 'project', defaults: categoryId ? { category_id: categoryId } : undefined })
  }
  const create = () => {
    if (!taskProject) return newProject()
    setOpenProjects((prev) => new Set(prev).add(taskProject.id)) // show where the task will appear
    setModal({ kind: 'task', defaults: { project_id: taskProject.id } })
  }
  const timerTask = current?.kind === 'task' ? current.item : null
  const stopsTimer = timerTask ? timer.running && timer.task_id === timerTask.id : timer.running
  const expandable = current?.kind === 'category' || current?.kind === 'project'
  const name = current?.item?.name
  const expand = { run: () => current && toggleRow(current), label: 'Expand or collapse', detail: name, enabled: expandable }

  // Labelled bindings are also actions in the command palette (⌘P).
  const archive = {
    run: () => current && toggleArchive(current),
    label: current?.item?.archived ? `Unarchive ${current.kind}` : `Archive ${current?.kind ?? ''}`.trim(),
    detail: name,
    enabled: Boolean(current?.item),
  }

  useHotkeys({
    j: next,
    k: prev,
    ArrowDown: next,
    ArrowUp: prev,
    o: expand,
    Enter: expand,
    // Selecting never opens a dialog; editing is explicit.
    e: { run: () => current && editModal(current), label: `Edit ${current?.kind ?? ''}`.trim(), detail: name, enabled: Boolean(current?.item) },
    Escape: () => setSelected(null),
    c: taskProject ? { run: create, label: 'New task', detail: taskProject.name } : { run: create, label: 'New project' },
    '@new-project': { run: newProject, label: 'New project' },
    a: archive,
    y: archive,
    // Same as clicking the task.
    t: {
      run: () => current?.kind === 'task' && (location.hash = entriesOf(current.item)),
      label: 'Show time entries of the task',
      detail: name,
      enabled: current?.kind === 'task',
    },
    s: {
      run: () => {
        if (timerTask) toggleTimer(timerTask)
        else if (timer.running) onStop()
      },
      label: stopsTimer ? 'Stop the timer' : 'Start the timer',
      detail: timerTask?.name ?? timer.task_name,
      enabled: Boolean(timerTask) || timer.running,
    },
  })

  /** o / Enter: expand or collapse a category or project (tasks have nothing to expand). */
  function toggleRow(row) {
    if (row.kind === 'category') setOpenCats(toggle(openCats, row.groupKey))
    else if (row.kind === 'project') setOpenProjects(toggle(openProjects, row.item.id))
  }

  // Deep link (#projects?task=9 / project= / category=): expand the path and select the item.
  useEffect(() => {
    if (!focus || !loaded) return
    onFocusDone()
    let category, project, key
    if (focus.task) {
      const task = tasks.find((t) => t.id === focus.task)
      project = task && projects.find((p) => p.id === task.project_id)
      key = task && `t:${task.id}`
      if (task?.effectively_archived) setShowArchived(true)
    } else if (focus.project) {
      project = projects.find((p) => p.id === focus.project)
      key = project && `p:${project.id}`
    } else if (focus.category) {
      category = categories.find((c) => c.id === focus.category)
      key = category && `c:${category.id}`
      // Archived, or hidden because all its projects are archived.
      const own = projects.filter((p) => p.category_id === focus.category)
      if (category && (category.archived || (own.length > 0 && own.every((p) => p.archived)))) setShowArchived(true)
    }
    if (!key) {
      notify(`${Object.keys(focus).find((k) => k !== 'screen')} ${Object.values(focus).find((v) => typeof v === 'number')} not found`, 'error')
      return
    }
    if (project) {
      if (project.effectively_archived) setShowArchived(true)
      setOpenCats((prev) => new Set(prev).add(project.category_id === null ? UNCATEGORIZED : String(project.category_id)))
      setOpenProjects((prev) => new Set(prev).add(project.id))
    } else {
      setOpenCats((prev) => new Set(prev).add(String(category.id)))
    }
    setSelected(key)
  }, [focus, loaded, tasks, projects, categories, notify, onFocusDone])

  const closeModal = () => setModal(null)
  const formProps = { onSaved: refresh, onClose: closeModal, notify }

  const syncProject = async (project) => {
    try {
      const r = await api.projects.sync(project.id)
      const failed = r.failed.map((f) => `${f.task}: ${f.error}`).join('; ')
      const inferred = r.inferred ? `, ${r.inferred} key${r.inferred === 1 ? '' : 's'} taken from task names` : ''
      notify(`${project.integration.name}: ${r.synced} task${r.synced === 1 ? '' : 's'} updated${inferred}${failed ? `, failed: ${failed}` : ''}`, failed ? 'error' : 'info')
      refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  return (
    <div className="screen">
      <div className="toolbar">
        <h1>Projects</h1>
        <span className="spacer" />
        <button className={showArchived ? 'toggled' : ''} aria-pressed={showArchived} onClick={toggleArchived}>
          <Archive />
          {showArchived ? 'Hide archived' : 'Show archived'}
          {archivedCount > 0 && <span className="count">{archivedCount}</span>}
        </button>
        <button onClick={() => setModal({ kind: 'category' })}>
          <Plus />
          Category
        </button>
        <button className="primary" onClick={() => setModal({ kind: 'project' })}>
          <Plus />
          Project
        </button>
      </div>

      {groups.length === 0 && (
        <div className="empty">No categories or projects yet. Create a category and a project to start tracking, or import a CSV.</div>
      )}

      <div className="stack">
        {groups.map((g) => {
          const open = openCats.has(g.key)
          const n = g.projects.length
          return (
            <section key={g.key} className={`category ${open ? 'open' : ''} ${g.category?.archived ? 'archived' : ''}`}>
              <div
                className={`category-head ${selected === `c:${g.key}` ? 'selected' : ''}`}
                data-hk={`c:${g.key}`}
                onClick={() => {
                  setSelected(`c:${g.key}`)
                  setOpenCats(toggle(openCats, g.key))
                }}
              >
                <span className="caret">{open ? <NavArrowDown /> : <NavArrowRight />}</span>
                <span className="category-name">{g.category ? g.category.name : 'Uncategorized'}</span>
                {g.category?.archived && <span className="badge">archived</span>}
                <span className="muted">({n} project{n === 1 ? '' : 's'})</span>
                <span className="spacer" />
                {g.category && (
                  <>
                    <button className="small" onClick={(e) => { e.stopPropagation(); setModal({ kind: 'project', defaults: { category_id: g.category.id } }) }}>
                      <Plus />
                      Project
                    </button>
                    <button className="small ghost icon-only" title="Edit category" aria-label="Edit" onClick={(e) => { e.stopPropagation(); setModal({ kind: 'category', item: g.category }) }}>
                      <EditPencil />
                    </button>
                  </>
                )}
              </div>

              {open && (
                <div className="projects">
                  {n === 0 && <div className="empty small">No projects in this category.</div>}
                  {g.projects.map((p) => {
                    const pOpen = openProjects.has(p.id)
                    const ptasks = tasksByProject[p.id] || []
                    return (
                      <div key={p.id} className={`project ${pOpen ? 'open' : ''} ${p.effectively_archived ? 'archived' : ''}`}>
                        <div
                          className={`project-head ${selected === `p:${p.id}` ? 'selected' : ''}`}
                          data-hk={`p:${p.id}`}
                          onClick={() => {
                            setSelected(`p:${p.id}`)
                            setOpenProjects(toggle(openProjects, p.id))
                          }}
                        >
                          <span className="dot" style={{ background: p.color }} />
                          <div className="project-title">
                            <div className="project-name">
                              {p.name}
                              {p.archived && <span className="badge">archived</span>}
                            </div>
                            <div className="muted small-text">
                              Last worked: {timeAgo(p.last_worked)}
                              {p.customer_id && <> · {customers.find((c) => c.id === p.customer_id)?.name}</>}
                            </div>
                          </div>
                          <span className="spacer" />
                          {p.planned_minutes != null && (
                            <span className="muted small-text">planned {fmtHM(p.planned_minutes)}</span>
                          )}
                          <span className="hm">{fmtHM(p.total_minutes)}</span>
                          <button className="small ghost icon-only" title="Edit project" aria-label="Edit" onClick={(e) => { e.stopPropagation(); setModal({ kind: 'project', item: p }) }}>
                            <EditPencil />
                          </button>
                        </div>

                        {pOpen && (
                          <ul className="tasks">
                            {ptasks.map((t) => {
                              const running = timer.running && timer.task_id === t.id
                              return (
                                <li
                                  key={t.id}
                                  data-hk={`t:${t.id}`}
                                  className={`${running ? 'running' : ''} ${t.effectively_archived ? 'archived' : ''} ${selected === `t:${t.id}` ? 'selected' : ''}`}
                                  onClick={(e) => {
                                    if (!e.target.closest('a, button')) location.hash = entriesOf(t)
                                  }}
                                >
                                  <button
                                    className={`play ${running ? 'stop' : ''}`}
                                    disabled={!running && t.effectively_archived}
                                    title={running ? 'Stop timer' : t.effectively_archived ? 'Archived: unarchive to track time' : 'Start timer'}
                                    onClick={() => {
                                      setSelected(`t:${t.id}`)
                                      toggleTimer(t)
                                    }}
                                  >
                                    {running ? <Square fill="currentColor" /> : <PlaySolid />}
                                  </button>
                                  <span className="task-name">
                                    <a href={entriesOf(t)} title="Show time entries">{t.name}</a>
                                    {t.reference && <TaskBadge plugin={pluginFor(p.integration?.type)} task={t} />}
                                    {t.billable && <span className="badge">billable</span>}
                                    {t.archived && <span className="badge">archived</span>}
                                  </span>
                                  {running && <span className="clock">{fmtClock(now - timer.started_at)}</span>}
                                  <span className="spacer" />
                                  <span className="hm">{fmtHM(t.total_minutes)}</span>
                                  <button
                                    className="small ghost icon-only"
                                    title="Edit task"
                                    aria-label="Edit"
                                    onClick={() => {
                                      setSelected(`t:${t.id}`)
                                      setModal({ kind: 'task', item: t })
                                    }}
                                  >
                                    <EditPencil />
                                  </button>
                                </li>
                              )
                            })}
                            <li className="add-task">
                              <button className="small ghost" onClick={() => setModal({ kind: 'task', defaults: { project_id: p.id } })}>
                                <Plus />
                                Task
                              </button>
                              {p.integration && (
                                <button
                                  className="small ghost"
                                  title={`Fetch the ${p.integration.reference_label} data of all tasks again (${p.integration.name})`}
                                  onClick={() => syncProject(p)}
                                >
                                  <Refresh />
                                  Refresh {pluginFor(p.integration.type).shortName} data
                                </button>
                              )}
                            </li>
                          </ul>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {modal?.kind === 'category' && <CategoryForm item={modal.item} {...formProps} />}
      {modal?.kind === 'project' && <ProjectForm item={modal.item} defaults={modal.defaults} {...formProps} />}
      {modal?.kind === 'task' && <TaskForm item={modal.item} defaults={modal.defaults} {...formProps} />}
    </div>
  )
}
