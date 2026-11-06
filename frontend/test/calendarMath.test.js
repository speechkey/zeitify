import { describe, expect, it } from 'vitest'
import { dragResult, layoutDay, minutesInDay, sameTimes, slotStart, snapUnix } from '../src/components/entries/calendarMath'
import { daysToShow } from '../src/utils'

// Local times in Europe/Berlin (see vitest.config.js).
const at = (y, mo, d, h, mi = 0) => Math.floor(new Date(y, mo - 1, d, h, mi).getTime() / 1000)
const hm = (unix) => {
  const d = new Date(unix * 1000)
  return `${d.getDate()}. ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const entry = (id, start, end, extra = {}) => ({ id, start, end, duration: Math.round((end - start) / 60), ...extra })

describe('snapUnix', () => {
  it('rounds to 15 minutes of the local day', () => {
    expect(hm(snapUnix(at(2026, 10, 1, 9, 7)))).toBe('1. 09:00')
    expect(hm(snapUnix(at(2026, 10, 1, 9, 8)))).toBe('1. 09:15')
    expect(hm(snapUnix(at(2026, 10, 1, 23, 53)))).toBe('2. 00:00')
  })
  it('works across the DST change', () => {
    // 2026-03-29: clocks jump from 02:00 to 03:00 in Berlin.
    expect(hm(snapUnix(at(2026, 3, 29, 3, 8)))).toBe('29. 03:15')
  })
})

describe('layoutDay', () => {
  const day = '2026-10-01'
  it('places entries by minutes after midnight', () => {
    const [b] = layoutDay([entry(1, at(2026, 10, 1, 9), at(2026, 10, 1, 10, 30))], day)
    expect(b).toMatchObject({ top: 540, bottom: 630, lane: 0, lanes: 1 })
  })
  it('puts overlapping entries side by side, groups share the lane count', () => {
    const blocks = layoutDay(
      [
        entry(1, at(2026, 10, 1, 9), at(2026, 10, 1, 11)),
        entry(2, at(2026, 10, 1, 10), at(2026, 10, 1, 12)),
        entry(3, at(2026, 10, 1, 11), at(2026, 10, 1, 13)), // overlaps 2 only: reuses lane 0
        entry(4, at(2026, 10, 1, 14), at(2026, 10, 1, 15)), // separate group
      ],
      day
    )
    const byId = Object.fromEntries(blocks.map((b) => [b.entry.id, [b.lane, b.lanes]]))
    expect(byId).toEqual({ 1: [0, 2], 2: [1, 2], 3: [0, 2], 4: [0, 1] })
  })
  it('clips entries crossing midnight and keeps zero-length entries visible', () => {
    const [late, zero] = layoutDay(
      [entry(1, at(2026, 10, 1, 23), at(2026, 10, 2, 1)), entry(2, at(2026, 10, 1, 8), at(2026, 10, 1, 8))],
      day
    ).sort((a, b) => b.entry.id - a.entry.id).reverse()
    expect(late).toMatchObject({ top: 1380, bottom: 1440 })
    expect(zero).toMatchObject({ top: 480, bottom: 495 })
  })
  it('measures minutes against the given day', () => {
    expect(minutesInDay(at(2026, 10, 2, 1), '2026-10-01')).toBe(25 * 60)
  })
})

describe('dragResult', () => {
  // 09:07–10:37 with a rounded duration of 1:45 (e.g. timer rounding up to 15 minutes).
  const e = { id: 1, start: at(2026, 10, 1, 9, 7), end: at(2026, 10, 1, 10, 37), duration: 105 }

  it('move: snaps the start, keeps length and duration', () => {
    const r = dragResult(e, 'move', 30)
    expect([hm(r.start), hm(r.end), r.duration]).toEqual(['1. 09:30', '1. 11:00', 105])
  })
  it('move: to another day keeps the time of day', () => {
    const r = dragResult(e, 'move', 0, 2)
    expect([hm(r.start), hm(r.end), r.duration]).toEqual(['3. 09:00', '3. 10:30', 105])
  })
  it('move: stays within the target day', () => {
    expect(hm(dragResult(e, 'move', -600).start)).toBe('1. 00:00')
    expect(hm(dragResult(e, 'move', 900).start)).toBe('1. 23:45')
  })
  it('end: snaps the end, duration follows', () => {
    const r = dragResult(e, 'end', 20)
    expect([hm(r.start), hm(r.end), r.duration]).toEqual(['1. 09:07', '1. 11:00', 113])
  })
  it('start: snaps the start, duration follows', () => {
    const r = dragResult(e, 'start', -10)
    expect([hm(r.start), hm(r.end), r.duration]).toEqual(['1. 09:00', '1. 10:37', 97])
  })
  it('resizing keeps at least 15 minutes and stays in the day', () => {
    expect(dragResult(e, 'end', -500)).toMatchObject({ end: e.start + 900, duration: 15 })
    expect(dragResult(e, 'start', 500)).toMatchObject({ start: e.end - 900, duration: 15 })
    expect(hm(dragResult(e, 'start', -1000).start)).toBe('1. 00:00')
    expect(hm(dragResult(e, 'end', 1000).end)).toBe('2. 00:00')
  })
  it('detects unchanged results', () => {
    const aligned = { id: 2, start: at(2026, 10, 1, 9), end: at(2026, 10, 1, 10), duration: 60 }
    expect(sameTimes(aligned, dragResult(aligned, 'move', 3))).toBe(true)
    expect(sameTimes(aligned, dragResult(aligned, 'move', 10))).toBe(false)
  })
})

describe('daysToShow', () => {
  const custom = (from, to) => ({ preset: 'custom', from, to, projectId: '' })
  it('lists the days of a bounded timespan', () => {
    expect(daysToShow(custom('2026-09-28', '2026-10-01'), [], 31)).toEqual(['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01'])
  })
  it('caps from the start or the end', () => {
    expect(daysToShow(custom('2026-09-01', '2026-09-30'), [], 2)).toEqual(['2026-09-01', '2026-09-02'])
    expect(daysToShow(custom('2026-09-01', '2026-09-30'), [], 2, { fromEnd: true })).toEqual(['2026-09-29', '2026-09-30'])
  })
  it('uses the data span for open-ended filters', () => {
    expect(daysToShow({ preset: 'all' }, ['2026-09-03', '2026-09-01'], 31)).toEqual(['2026-09-01', '2026-09-02', '2026-09-03'])
    expect(daysToShow({ preset: 'all' }, [], 31)).toEqual([])
  })
})

describe('slotStart', () => {
  it('rounds a double-clicked time down to the snap grid of that day', () => {
    expect(slotStart('2026-10-28', 9 * 60 + 44)).toBe(at(2026, 10, 28, 9, 30))
    expect(slotStart('2026-10-28', 0)).toBe(at(2026, 10, 28, 0))
    expect(slotStart('2026-10-28', 24 * 60 + 5)).toBe(at(2026, 10, 28, 23, 45)) // clamped to the day
  })
})
