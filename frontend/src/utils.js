import { useEffect, useState } from 'react'

export const pad = (n) => String(n).padStart(2, '0')

/** Minutes -> "hh:mm". */
export function fmtHM(minutes) {
  const m = Math.round(minutes || 0)
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`
}

/** Seconds -> "h:mm:ss" for running timers. */
export function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}

export function timeAgo(unix) {
  if (!unix) return 'never'
  const s = Math.max(0, Date.now() / 1000 - unix)
  const units = [
    ['year', 365 * 86400],
    ['month', 30 * 86400],
    ['week', 7 * 86400],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]
  for (const [name, size] of units) {
    const n = Math.floor(s / size)
    if (n >= 1) return `${n} ${name}${n > 1 ? 's' : ''} ago`
  }
  return 'just now'
}

export const toDateInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const toTimeInput = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
export const dayKey = (unix) => toDateInput(new Date(unix * 1000))
export const fromUnix = (unix) => new Date(unix * 1000)
export const toUnix = (d) => Math.floor(d.getTime() / 1000)

/** "YYYY-MM-DD" (+ optional "HH:MM") in local time -> Date. */
export function parseLocal(date, time = '00:00') {
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  return new Date(y, mo - 1, d, h || 0, mi || 0)
}

export function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}

/** n months later on the same day of the month, or the month's last day if it is shorter (31.3. - 1 → 28.2.). */
export function addMonths(d, n) {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1)
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last))
}

export const PRESETS = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['week', 'This week'],
  ['lastweek', 'Last week'],
  ['month', 'This month'],
  ['lastmonth', 'Last month'],
  ['year', 'This year'],
  ['all', 'All time'],
  ['custom', 'Custom…'],
]

/** Resolves a filter's timespan to { from, to } Dates (to is exclusive); null means unbounded. */
export function resolveRange(filter) {
  const today = startOfDay(new Date())
  const monday = addDays(today, -((today.getDay() + 6) % 7))
  switch (filter.preset) {
    case 'today':
      return { from: today, to: addDays(today, 1) }
    case 'yesterday':
      return { from: addDays(today, -1), to: today }
    case 'week':
      return { from: monday, to: addDays(monday, 7) }
    case 'lastweek':
      return { from: addDays(monday, -7), to: monday }
    case 'month':
      return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: new Date(today.getFullYear(), today.getMonth() + 1, 1) }
    case 'lastmonth':
      return { from: new Date(today.getFullYear(), today.getMonth() - 1, 1), to: new Date(today.getFullYear(), today.getMonth(), 1) }
    case 'year':
      return { from: new Date(today.getFullYear(), 0, 1), to: new Date(today.getFullYear() + 1, 0, 1) }
    case 'last': {
      // The last `count` days, weeks, months or years, up to and including today.
      const n = Math.max(1, Math.floor(Number(filter.count)) || 1)
      const end = addDays(today, 1)
      if (filter.unit === 'week') return { from: addDays(end, -7 * n), to: end }
      if (filter.unit === 'month') return { from: addMonths(end, -n), to: end }
      if (filter.unit === 'year') return { from: addMonths(end, -12 * n), to: end }
      return { from: addDays(end, -n), to: end }
    }
    case 'custom':
      return {
        from: filter.from ? parseLocal(filter.from) : null,
        to: filter.to ? addDays(parseLocal(filter.to), 1) : null,
      }
    default:
      return { from: null, to: null }
  }
}

/**
 * Day keys ("YYYY-MM-DD") to display for a filter: the filter's timespan, or, for open-ended
 * filters, the span of the data (`dataKeys`). Empty future days after today are left out. At most
 * `maxDays` days: the first ones, or the latest ones with `fromEnd`.
 */
export function daysToShow(filter, dataKeys, maxDays, { fromEnd = false } = {}) {
  let { from, to } = resolveRange(filter)
  const keys = [...dataKeys].sort()
  if (!from) from = keys.length ? parseLocal(keys[0]) : null
  if (!to) to = keys.length ? addDays(parseLocal(keys[keys.length - 1]), 1) : null
  if (!from || !to) return []
  const tomorrow = addDays(startOfDay(new Date()), 1)
  const afterData = keys.length ? addDays(parseLocal(keys[keys.length - 1]), 1) : from
  if (to > tomorrow) to = new Date(Math.max(tomorrow, afterData))
  const out = []
  for (let d = from; d < to; d = addDays(d, 1)) out.push(toDateInput(d))
  return fromEnd ? out.slice(-maxDays) : out.slice(0, maxDays)
}

/** Filter -> query params for /api/entries and /api/export. */
export function filterParams(filter) {
  const { from, to } = resolveRange(filter)
  return {
    from: from ? toUnix(from) : null,
    to: to ? toUnix(to) : null,
    project_id: filter.projectIds.length ? filter.projectIds.join(',') : null,
    task_id: filter.taskId ?? null,
  }
}

/** Re-renders the caller every `ms` and returns the current time in seconds. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

export const fmtDay = (d) =>
  d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })

/**
 * Items that may be offered in a selector: hides archived items (for projects and tasks also those
 * archived through their category/project), but keeps the currently selected ones so editing works.
 * `current` is one id or an array of ids.
 */
export function selectable(items, current) {
  const keep = new Set((Array.isArray(current) ? current : [current]).filter((v) => v != null && v !== '').map(String))
  return items.filter((x) => !(x.effectively_archived ?? x.archived) || keep.has(String(x.id)))
}

/** "Thursday, 1. October" (with the year when it isn't the current one). */
export function fmtDayLong(d) {
  const weekday = d.toLocaleDateString('en-GB', { weekday: 'long' })
  const month = d.toLocaleDateString('en-GB', { month: 'long' })
  const year = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ''
  return `${weekday}, ${d.getDate()}. ${month}${year}`
}

/** "04.09.26" */
export const fmtShortDate = (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(-2)}`
