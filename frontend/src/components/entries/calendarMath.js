// Pure calendar logic (no React): grid constants, snapping, overlap layout and drag results.
// Times are unix seconds in the browser's local time zone; durations are minutes.
import { parseLocal, toUnix } from '../../utils'

export const SLOT_MINUTES = 30 // one grid row
export const SNAP_MINUTES = 15 // drags snap to this grid
export const MIN_BLOCK_MINUTES = 15 // resizing never makes an entry shorter than this
export const DAY_MINUTES = 24 * 60

/** Local midnight of a "YYYY-MM-DD" day, as unix seconds. */
export const dayStartUnix = (key) => toUnix(parseLocal(key))

/** Minutes between local midnight of `key` and `unix` (negative or > 1440 outside that day). */
export const minutesInDay = (unix, key) => (unix - dayStartUnix(key)) / 60

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** Local midnight of the day containing `unix`. */
function midnightOf(unix) {
  const d = new Date(unix * 1000)
  return toUnix(new Date(d.getFullYear(), d.getMonth(), d.getDate()))
}

/** Rounds `unix` to the nearest `step` minutes of its local day (DST-safe). */
export function snapUnix(unix, step = SNAP_MINUTES) {
  const d = new Date(unix * 1000)
  const minutes = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
  return toUnix(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, Math.round(minutes / step) * step))
}

/** The time at `minute` (after midnight) of day `key`, rounded down to SNAP_MINUTES, as unix seconds. */
export function slotStart(key, minute) {
  const m = clamp(Math.floor(minute / SNAP_MINUTES) * SNAP_MINUTES, 0, DAY_MINUTES - SNAP_MINUTES)
  const d = parseLocal(key)
  return toUnix(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m))
}

/**
 * Positions the entries of one day: top/bottom in minutes after midnight (clipped to the day) and
 * side-by-side lanes for overlapping entries. Entries that overlap (directly or through others)
 * form a group; every entry of a group gets the same `lanes` count, so widths line up.
 * Zero-length entries are treated as MIN_BLOCK_MINUTES long so they stay visible and clickable.
 */
export function layoutDay(entries, key) {
  const items = entries
    .map((entry) => {
      const top = clamp(minutesInDay(entry.start, key), 0, DAY_MINUTES - MIN_BLOCK_MINUTES)
      const bottom = clamp(minutesInDay(entry.end, key), top + MIN_BLOCK_MINUTES, DAY_MINUTES)
      return { entry, top, bottom }
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.entry.id - b.entry.id)

  const out = []
  let group = []
  let groupEnd = -Infinity
  const flush = () => {
    const lanes = Math.max(...group.map((g) => g.lane)) + 1
    for (const g of group) out.push({ ...g, lanes })
    group = []
  }
  for (const item of items) {
    if (group.length > 0 && item.top >= groupEnd) {
      flush()
      groupEnd = -Infinity
    }
    const busy = new Set(group.filter((g) => g.bottom > item.top).map((g) => g.lane))
    let lane = 0
    while (busy.has(lane)) lane++
    group.push({ ...item, lane })
    groupEnd = Math.max(groupEnd, item.bottom)
  }
  if (group.length > 0) flush()
  return out
}

/**
 * New times for an entry after a drag.
 *   move:  shifted by `deltaMinutes` and `dayDelta` days, start snapped, length and duration kept
 *          (the duration may differ from end − start, e.g. after timer rounding), start kept
 *          within the target day
 *   start: start snapped and moved, end fixed, duration = new length
 *   end:   end snapped and moved, start fixed, duration = new length
 * Resizing keeps at least MIN_BLOCK_MINUTES and stays within the start's day.
 * Returns { start, end, duration }.
 */
export function dragResult(entry, mode, deltaMinutes, dayDelta = 0) {
  const length = entry.end - entry.start
  if (mode === 'move') {
    const d = new Date(entry.start * 1000)
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayDelta, d.getHours(), d.getMinutes() + deltaMinutes, d.getSeconds())
    const targetMidnight = toUnix(new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayDelta))
    const start = clamp(snapUnix(toUnix(target)), targetMidnight, targetMidnight + (DAY_MINUTES - SNAP_MINUTES) * 60)
    return { start, end: start + length, duration: entry.duration }
  }
  const midnight = midnightOf(entry.start)
  if (mode === 'end') {
    const end = clamp(snapUnix(entry.end + deltaMinutes * 60), entry.start + MIN_BLOCK_MINUTES * 60, Math.max(entry.end, midnight + DAY_MINUTES * 60))
    return { start: entry.start, end, duration: Math.round((end - entry.start) / 60) }
  }
  const start = clamp(snapUnix(entry.start + deltaMinutes * 60), midnight, entry.end - MIN_BLOCK_MINUTES * 60)
  return { start, end: entry.end, duration: Math.round((entry.end - start) / 60) }
}

export const sameTimes = (entry, times) =>
  entry.start === times.start && entry.end === times.end && entry.duration === times.duration
