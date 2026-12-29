import { useEffect, useMemo, useRef, useState } from 'react'
import { NavArrowDown } from '../icons'
import { effective, filterLabel, groupByCustomer, groupState, isNone, toggleAll, toggleGroup, toggleProject } from '../projectFilter'

const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Dropdown with checkboxes to pick any number of projects, grouped by customer. `value` is an
 * array of project ids; an empty array means "All projects", where every box is checked and
 * unchecking one keeps the others; its own box unchecks or checks everything. A customer's box checks or unchecks all of its projects.
 * `projects` should already exclude archived projects (see utils.selectable), except selected ones.
 */
export default function ProjectMultiSelect({ projects, customers = [], value, onChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef(null)

  // Close on a click outside or Escape (without also clearing the list selection).
  useEffect(() => {
    if (!open) return
    const onDown = (e) => rootRef.current && !rootRef.current.contains(e.target) && setOpen(false)
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const all = useMemo(() => projects.map((p) => p.id), [projects])
  const groups = useMemo(() => groupByCustomer(projects, customers), [projects, customers])
  const checked = new Set(effective(value, all))
  const q = fold(query)
  // A search matches project or customer names; a matching customer shows all its projects.
  const shown = groups
    .map((g) => ({ ...g, projects: !q || fold(g.name).includes(q) ? g.projects : g.projects.filter((p) => fold(p.name).includes(q)) }))
    .filter((g) => g.projects.length > 0)
  const label = filterLabel(value, projects, groups)
  const names = projects.filter((p) => value.map(Number).includes(p.id)).map((p) => p.name)

  return (
    <div className="multiselect" ref={rootRef}>
      <button
        type="button"
        className="dark-select multiselect-button"
        aria-label="Project filter"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={names.join(', ') || label}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="multiselect-label">{label}</span>
        <NavArrowDown />
      </button>
      {open && (
        <div className="multiselect-pop" role="listbox" aria-multiselectable="true" aria-label="Project filter">
          <input
            className="multiselect-search"
            placeholder="Filter projects or customers…"
            aria-label="Filter projects"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="multiselect-options">
            {!query && (
              <label className="multiselect-option">
                <input
                  type="checkbox"
                  checked={value.length === 0}
                  ref={(el) => el && (el.indeterminate = value.length > 0 && !isNone(value))}
                  onChange={() => onChange(toggleAll(value))}
                />
                All projects
              </label>
            )}
            {shown.map((g) => {
              const ids = g.projects.map((p) => p.id)
              const state = groupState(value, ids, all)
              return (
                <div key={g.key} className="multiselect-group" role="group" aria-label={g.name}>
                  <label className="multiselect-option multiselect-customer">
                    <input
                      type="checkbox"
                      checked={state === 'all'}
                      ref={(el) => el && (el.indeterminate = state === 'some')}
                      onChange={() => onChange(toggleGroup(value, ids, all))}
                    />
                    <span className="multiselect-name">{g.name}</span>
                    <span className="multiselect-count">{ids.length}</span>
                  </label>
                  {g.projects.map((p) => (
                    <label key={p.id} className="multiselect-option multiselect-project">
                      <input type="checkbox" checked={checked.has(p.id)} onChange={() => onChange(toggleProject(value, p.id, all))} />
                      <span className="dot" style={{ background: p.color }} />
                      <span className="multiselect-name">{p.name}</span>
                      {p.effectively_archived && <span className="badge">archived</span>}
                    </label>
                  ))}
                </div>
              )
            })}
            {shown.length === 0 && <div className="multiselect-empty">No matching projects</div>}
          </div>
          {value.length > 0 && (
            <button type="button" className="small ghost multiselect-clear" onClick={() => onChange([])}>
              Show all projects
            </button>
          )}
        </div>
      )}
    </div>
  )
}
