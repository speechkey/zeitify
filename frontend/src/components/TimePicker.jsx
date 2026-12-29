import { useEffect, useRef, useState } from 'react'
import Select from './Select'
import { Calendar, NavArrowDown, NavArrowLeft, NavArrowRight } from '../icons'
import { PRESETS, addDays, parseLocal, resolveRange, toDateInput } from '../utils'
import { UNITS, customFilter, rangeDates, rangeName, shiftFilter } from '../timeRange'

const RECENT_KEY = 'zeitify.recentTimespans'
const RECENT_MAX = 5
const RANGE_FIELDS = ['preset', 'from', 'to', 'count', 'unit']

const pick = (filter) => Object.fromEntries(RANGE_FIELDS.map((k) => [k, filter[k] ?? '']))

function loadRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    return Array.isArray(list) ? list.slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function saveRecent(list) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    // Not remembered; the picker works without it.
  }
}

/**
 * Kibana-style timespan picker: a button naming the timespan with its dates, ‹ › to step to the
 * previous or next timespan of the same length, and a menu with "Last N days/weeks/…", the
 * common timespans, absolute dates and the recently used timespans.
 */
export default function TimePicker({ filter, setFilter }) {
  const [open, setOpen] = useState(false)
  const [recent, setRecent] = useState(loadRecent)
  const [count, setCount] = useState(String(filter.count || 7))
  const [unit, setUnit] = useState(filter.unit || 'day')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const rootRef = useRef(null)

  // The absolute dates start as the current timespan's.
  useEffect(() => {
    if (!open) return
    const range = resolveRange(filter)
    setFrom(range.from ? toDateInput(range.from) : '')
    setTo(range.to ? toDateInput(addDays(range.to, -1)) : '')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // Close on a click outside or Escape (without also clearing the list selection).
  useEffect(() => {
    if (!open) return
    const onDown = (e) => rootRef.current && !rootRef.current.contains(e.target) && setOpen(false)
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (e.target.closest?.('.select [aria-expanded="true"]')) return // closes only its list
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

  const apply = (patch) => {
    const next = { ...filter, ...patch }
    setFilter(next)
    setOpen(false)
    const name = rangeName(next)
    const list = [pick(next), ...recent.filter((r) => rangeName(r) !== name)].slice(0, RECENT_MAX)
    setRecent(list)
    saveRecent(list)
  }

  const prev = shiftFilter(filter, -1)
  const next = shiftFilter(filter, 1)
  const name = rangeName(filter)
  const dates = rangeDates(filter)

  return (
    <div className="timepicker" ref={rootRef}>
      <button type="button" className="small icon-only" title="Previous timespan (h)" aria-label="Previous timespan" disabled={!prev} onClick={() => setFilter(prev)}>
        <NavArrowLeft />
      </button>
      <button
        type="button"
        className="dark-select timepicker-button"
        aria-label={`Timespan: ${name}${dates && dates !== name ? `, ${dates}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={dates || name}
        onClick={() => setOpen((o) => !o)}
      >
        <Calendar />
        <span className="timepicker-name">{name}</span>
        {dates && dates !== name && <span className="timepicker-dates">{dates}</span>}
        <NavArrowDown />
      </button>
      <button type="button" className="small icon-only" title="Next timespan (l)" aria-label="Next timespan" disabled={!next} onClick={() => setFilter(next)}>
        <NavArrowRight />
      </button>

      {open && (
        <div className="timepicker-pop" role="dialog" aria-label="Choose a timespan">
          <section>
            <h4>Quick select</h4>
            <form
              className="timepicker-quick"
              onSubmit={(e) => {
                e.preventDefault()
                apply({ preset: 'last', count: Math.max(1, Math.floor(Number(count)) || 1), unit })
              }}
            >
              <span>Last</span>
              <input aria-label="Number" type="number" min="1" value={count} onChange={(e) => setCount(e.target.value)} autoFocus />
              <Select label="Unit" value={unit} options={UNITS.map(([id, plural]) => ({ value: id, label: plural }))} onChange={setUnit} />
              <button type="submit" className="small primary">Apply</button>
            </form>
          </section>

          <section>
            <h4>Commonly used</h4>
            <div className="timepicker-common">
              {PRESETS.filter(([id]) => id !== 'custom').map(([id, label]) => (
                <button key={id} type="button" className={`link ${filter.preset === id ? 'active' : ''}`} onClick={() => apply({ preset: id })}>
                  {label}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h4>Dates</h4>
            <form
              className="timepicker-absolute"
              onSubmit={(e) => {
                e.preventDefault()
                if (from && to && from > to) return
                // Both ends are inclusive; an empty end leaves that side open.
                if (from && to) apply(customFilter(filter, parseLocal(from), addDays(parseLocal(to), 1)))
                else apply({ preset: 'custom', from, to })
              }}
            >
              <input aria-label="From" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
              <span className="muted">→</span>
              <input aria-label="To" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              <button type="submit" className="small primary">Apply</button>
            </form>
          </section>

          {recent.length > 0 && (
            <section>
              <h4>Recently used</h4>
              <div className="timepicker-recent">
                {recent.map((r) => (
                  <button key={rangeName(r)} type="button" className="link" onClick={() => apply(r)}>
                    {rangeName(r)}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
