import { useEffect, useState } from 'react'
import { api } from '../api'
import { useHotkeys } from '../hotkeys'
import { rangeName, customFilter, shiftFilter } from '../timeRange'
import Histogram from './Histogram'
import ProjectMultiSelect from './ProjectMultiSelect'
import TimePicker from './TimePicker'
import { Xmark } from '../icons'
import { selectable } from '../utils'

/**
 * Timespan + project filters shared by the entries and analytics screens, as a compact top bar:
 * filters on the left, `center` in the middle (e.g. the view switch), `children` (actions) on
 * the right. With `entries`, a histogram of them below the bar zooms the timespan by click or drag.
 */
export default function Filters({ filter, setFilter, version, entries, center, children }) {
  const [projects, setProjects] = useState([])
  const [customers, setCustomers] = useState([])
  const [tasks, setTasks] = useState([])
  useEffect(() => {
    api.projects.list().then(setProjects).catch(() => {})
    api.tasks.list().then(setTasks).catch(() => {})
    api.customers.list().then(setCustomers).catch(() => {})
  }, [version])

  const set = (patch) => setFilter({ ...filter, ...patch })
  const prev = shiftFilter(filter, -1)
  const next = shiftFilter(filter, 1)
  const taskName = filter.taskId ? (tasks.find((t) => t.id === filter.taskId)?.name ?? `#${filter.taskId}`) : null

  useHotkeys(
    {
      h: { run: () => prev && setFilter(prev), label: 'Previous timespan', detail: prev && rangeName(prev), enabled: Boolean(prev) },
      l: { run: () => next && setFilter(next), label: 'Next timespan', detail: next && rangeName(next), enabled: Boolean(next) },
      f: { run: () => filter.taskId && set({ taskId: null }), label: 'Remove the task filter', detail: taskName, enabled: Boolean(filter.taskId) },
    },
    1
  )

  return (
    <>
      <div className="filter-bar">
        <div className="filter-group">
          <TimePicker filter={filter} setFilter={setFilter} />
          <ProjectMultiSelect
            projects={selectable(projects, filter.projectIds)}
            customers={customers}
            value={filter.projectIds}
            onChange={(projectIds) => set({ projectIds })}
          />
          {filter.taskId && (
            <span className="filter-chip">
              <span className="filter-chip-name" title={taskName}>Task: {taskName}</span>
              <button type="button" className="icon" title="Remove the task filter (f)" aria-label="Remove the task filter" onClick={() => set({ taskId: null })}>
                <Xmark />
              </button>
            </span>
          )}
        </div>
        <div className="filter-group filter-center">{center}</div>
        <div className="filter-group filter-actions">{children}</div>
      </div>
      {entries && <Histogram filter={filter} entries={entries} onRange={(from, to) => setFilter(customFilter(filter, from, to))} />}
    </>
  )
}
