import { useEffect, useMemo, useRef, useState } from 'react'
import { NavArrowDown } from '../icons'

const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Dropdown with checkboxes to pick any number of projects. `value` is an array of project ids;
 * an empty array means "All projects". `projects` should already exclude archived projects
 * (see utils.selectable), except selected ones.
 */
export default function ProjectMultiSelect({ projects, value, onChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef(null)
  const selected = useMemo(() => new Set(value.map(Number)), [value])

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

  const sorted = useMemo(() => [...projects].sort((a, b) => a.name.localeCompare(b.name)), [projects])
  const options = query ? sorted.filter((p) => fold(p.name).includes(fold(query))) : sorted
  const names = sorted.filter((p) => selected.has(p.id)).map((p) => p.name)
  const label = value.length === 0 ? 'All projects' : value.length === 1 ? (names[0] ?? '1 project') : `${value.length} projects`

  const toggle = (id) => onChange(selected.has(id) ? value.filter((v) => Number(v) !== id) : [...value.map(Number), id])

  return (
    <div className="multiselect" ref={rootRef}>
      <button
        type="button"
        className="dark-select multiselect-button"
        aria-label="Project filter"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={names.join(', ') || 'All projects'}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="multiselect-label">{label}</span>
        <NavArrowDown />
      </button>
      {open && (
        <div className="multiselect-pop" role="listbox" aria-multiselectable="true" aria-label="Project filter">
          <input
            className="multiselect-search"
            placeholder="Filter projects…"
            aria-label="Filter projects"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="multiselect-options">
            {!query && (
              <label className="multiselect-option">
                <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
                All projects
              </label>
            )}
            {options.map((p) => (
              <label key={p.id} className="multiselect-option">
                <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                <span className="dot" style={{ background: p.color }} />
                <span className="multiselect-name">{p.name}</span>
                {p.effectively_archived && <span className="badge">archived</span>}
              </label>
            ))}
            {options.length === 0 && <div className="multiselect-empty">No matching projects</div>}
          </div>
          {value.length > 0 && (
            <button type="button" className="small ghost multiselect-clear" onClick={() => onChange([])}>
              Clear selection
            </button>
          )}
        </div>
      )}
    </div>
  )
}
