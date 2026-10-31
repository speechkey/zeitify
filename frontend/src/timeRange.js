/*
 * Timespan logic for the time picker and the histogram above the time entries (Kibana-style):
 * names for a filter's timespan, stepping it back and forth, and bucketing entries over it.
 */
import { PRESETS, addDays, addMonths, dayKey, fmtShortDate, parseLocal, resolveRange, toDateInput } from './utils'

export const UNITS = [
  ['day', 'days'],
  ['week', 'weeks'],
  ['month', 'months'],
  ['year', 'years'],
]

const DAY_MS = 86_400_000
const sameRange = (a, b) => a.from?.getTime() === b.from?.getTime() && a.to?.getTime() === b.to?.getTime()

/** A custom filter for [from, to) (the filter's `to` is inclusive). */
export function customFilter(filter, from, to) {
  return { ...filter, preset: 'custom', from: toDateInput(from), to: toDateInput(addDays(to, -1)) }
}

/** "This month", "Last 7 days", or for other custom timespans "01.10.26 → 15.10.26". */
export function rangeName(filter) {
  if (filter.preset === 'last') {
    const n = Math.max(1, Math.floor(Number(filter.count)) || 1)
    const [unit, plural] = UNITS.find(([u]) => u === filter.unit) || UNITS[0]
    return `Last ${n === 1 ? unit : `${n} ${plural}`}`
  }
  if (filter.preset !== 'custom') return PRESETS.find(([id]) => id === filter.preset)?.[1] ?? filter.preset
  // A custom timespan that is a preset's (e.g. "This month" stepped back) gets the preset's name.
  const range = resolveRange(filter)
  const preset = PRESETS.find(([id]) => id !== 'custom' && id !== 'all' && sameRange(resolveRange({ preset: id }), range))
  return preset ? preset[1] : rangeDates(filter) || 'All time'
}

/** The dates of a timespan, both ends inclusive: "01.10.26 → 31.10.26" ("" when open-ended). */
export function rangeDates(filter) {
  const { from, to } = resolveRange(filter)
  if (!from && !to) return ''
  const last = to && addDays(to, -1)
  if (from && last && from.getTime() === last.getTime()) return fmtShortDate(from)
  return `${from ? fmtShortDate(from) : '…'} → ${last ? fmtShortDate(last) : '…'}`
}

/**
 * The timespan of the same length before (dir -1) or after (dir 1). Whole calendar months step
 * by months (October → September), everything else by its number of days. Null when open-ended.
 */
export function shiftFilter(filter, dir) {
  const { from, to } = resolveRange(filter)
  if (!from || !to) return null
  const months = from.getDate() === 1 && to.getDate() === 1 ? (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth() : 0
  if (months > 0) return customFilter(filter, addMonths(from, dir * months), addMonths(to, dir * months))
  const days = Math.round((to - from) / DAY_MS)
  return customFilter(filter, addDays(from, dir * days), addDays(to, dir * days))
}

/** The filter's timespan; open ends are taken from the data (the first and last entry's day). */
export function effectiveRange(filter, entries) {
  let { from, to } = resolveRange(filter)
  if ((!from || !to) && entries.length) {
    const keys = entries.map((e) => dayKey(e.start)).sort()
    from ||= parseLocal(keys[0])
    to ||= addDays(parseLocal(keys[keys.length - 1]), 1)
  }
  return from && to && from < to ? { from, to } : null
}

/** Bars of a day up to two months, of a week up to a year, of a month beyond. */
export function bucketUnit(from, to) {
  const days = Math.round((to - from) / DAY_MS)
  return days <= 62 ? 'day' : days <= 366 ? 'week' : 'month'
}

/**
 * The buckets covering [from, to): { from, to, unit }. Weeks start on Monday and months on the
 * 1st; the first and last bucket are cut to the timespan.
 */
export function buckets(from, to) {
  const unit = bucketUnit(from, to)
  let d = unit === 'day' ? from : unit === 'week' ? addDays(from, -((from.getDay() + 6) % 7)) : new Date(from.getFullYear(), from.getMonth(), 1)
  const out = []
  while (d < to) {
    const next = unit === 'day' ? addDays(d, 1) : unit === 'week' ? addDays(d, 7) : addMonths(d, 1)
    out.push({ from: d < from ? from : d, to: next > to ? to : next, unit })
    d = next
  }
  return out
}

/**
 * Minutes per bucket, split by project: [{ ...bucket, total, parts: [{ id, name, color, minutes }] }].
 * An entry counts in the bucket of its start; parts are sorted by project, so stacks line up.
 */
export function histogram(entries, list) {
  const out = list.map((b) => ({ ...b, total: 0, parts: [] }))
  const ends = out.map((b) => b.to.getTime() / 1000)
  for (const e of entries) {
    if (e.start < out[0]?.from.getTime() / 1000) continue
    let lo = 0
    let hi = ends.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (ends[mid] <= e.start) lo = mid + 1
      else hi = mid
    }
    const b = out[lo]
    if (!b) continue
    b.total += e.duration
    let part = b.parts.find((p) => p.id === e.project_id)
    if (!part) b.parts.push((part = { id: e.project_id, name: e.project_name, color: e.project_color, minutes: 0 }))
    part.minutes += e.duration
  }
  for (const b of out) b.parts.sort((x, y) => x.id - y.id)
  return out
}

/** The label of a bucket on the axis: "12.10." for days and weeks, "Oct 26" for months. */
export function bucketLabel(b) {
  if (b.unit === 'month') return b.from.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })
  return `${b.from.getDate()}.${b.from.getMonth() + 1}.`
}
