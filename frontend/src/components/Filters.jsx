import { useEffect, useState } from 'react'
import { api } from '../api'
import ProjectMultiSelect from './ProjectMultiSelect'
import { PRESETS, resolveRange, selectable, addDays, fmtShortDate } from '../utils'

/**
 * Timespan + project filters shared by the entries and analytics screens, as a compact top bar:
 * filters on the left, `center` in the middle (e.g. the view switch), `children` (actions) on
 * the right.
 */
export default function Filters({ filter, setFilter, version, center, children }) {
  const [projects, setProjects] = useState([])
  useEffect(() => {
    api.projects.list().then(setProjects).catch(() => {})
  }, [version])

  const set = (patch) => setFilter({ ...filter, ...patch })
  const { from, to } = resolveRange(filter)

  return (
    <div className="filter-bar">
      <div className="filter-group">
        <select aria-label="Timespan" className="dark-select" value={filter.preset} onChange={(e) => set({ preset: e.target.value })}>
          {PRESETS.map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
        {filter.preset === 'custom' ? (
          <>
            <input aria-label="From" type="date" className="dark-select" value={filter.from} onChange={(e) => set({ from: e.target.value })} />
            <span className="muted">–</span>
            <input aria-label="To" type="date" className="dark-select" value={filter.to} onChange={(e) => set({ to: e.target.value })} />
          </>
        ) : (
          from && to && <span className="range-label">{fmtShortDate(from)} - {fmtShortDate(addDays(to, -1))}</span>
        )}
        <ProjectMultiSelect
          projects={selectable(projects, filter.projectIds)}
          value={filter.projectIds}
          onChange={(projectIds) => set({ projectIds })}
        />
      </div>
      <div className="filter-group filter-center">{center}</div>
      <div className="filter-group filter-actions">{children}</div>
    </div>
  )
}
