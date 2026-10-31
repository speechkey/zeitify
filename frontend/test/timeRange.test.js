import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bucketLabel, buckets, effectiveRange, histogram, rangeDates, rangeName, shiftFilter } from '../src/timeRange'
import { addMonths, resolveRange, toDateInput } from '../src/utils'

const custom = (from, to) => ({ preset: 'custom', from, to, projectIds: [] })
const keys = (r) => ({ from: toDateInput(r.from), to: toDateInput(r.to) })
const at = (s) => new Date(`${s}T00:00:00`)
const unix = (s) => Math.floor(new Date(s).getTime() / 1000)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-31T12:00:00'))
})
afterEach(() => vi.useRealTimers())

describe('timespans', () => {
  it('resolves "last N" up to and including today', () => {
    expect(keys(resolveRange({ preset: 'last', count: 7, unit: 'day' }))).toEqual({ from: '2026-10-25', to: '2026-11-01' })
    expect(keys(resolveRange({ preset: 'last', count: 2, unit: 'week' }))).toEqual({ from: '2026-10-18', to: '2026-11-01' })
    expect(keys(resolveRange({ preset: 'last', count: 1, unit: 'month' }))).toEqual({ from: '2026-10-01', to: '2026-11-01' })
    expect(keys(resolveRange({ preset: 'last', count: 1, unit: 'year' }))).toEqual({ from: '2025-11-01', to: '2026-11-01' })
  })

  it('adds months without overflowing short months', () => {
    expect(toDateInput(addMonths(at('2026-03-31'), -1))).toBe('2026-02-28')
    expect(toDateInput(addMonths(at('2026-01-15'), 13))).toBe('2027-02-15')
  })

  it('names timespans, also stepped presets', () => {
    expect(rangeName({ preset: 'month' })).toBe('This month')
    expect(rangeName({ preset: 'last', count: 1, unit: 'week' })).toBe('Last week')
    expect(rangeName({ preset: 'last', count: 30, unit: 'day' })).toBe('Last 30 days')
    expect(rangeName(custom('2026-09-01', '2026-09-30'))).toBe('Last month')
    expect(rangeName(custom('2026-09-01', '2026-09-15'))).toBe('01.09.26 → 15.09.26')
    expect(rangeDates(custom('2026-09-03', '2026-09-03'))).toBe('03.09.26')
    expect(rangeDates({ preset: 'all' })).toBe('')
  })

  it('steps months by month and other timespans by their length', () => {
    expect(shiftFilter({ preset: 'month' }, -1)).toMatchObject({ preset: 'custom', from: '2026-09-01', to: '2026-09-30' })
    expect(shiftFilter(custom('2026-01-01', '2026-03-31'), 1)).toMatchObject({ from: '2026-04-01', to: '2026-06-30' })
    expect(shiftFilter({ preset: 'week' }, 1)).toMatchObject({ from: '2026-11-02', to: '2026-11-08' })
    expect(shiftFilter(custom('2026-09-10', '2026-09-12'), -1)).toMatchObject({ from: '2026-09-07', to: '2026-09-09' })
    expect(shiftFilter({ preset: 'all' }, 1)).toBeNull()
  })
})

describe('histogram', () => {
  it('uses days, weeks or months by the length of the timespan', () => {
    expect(buckets(at('2026-10-01'), at('2026-11-01')).map((b) => b.unit)).toEqual(Array(31).fill('day'))
    const weeks = buckets(at('2026-01-01'), at('2027-01-01'))
    expect(weeks[0].unit).toBe('week')
    expect(toDateInput(weeks[0].from)).toBe('2026-01-01') // cut to the timespan
    expect(toDateInput(weeks[1].from)).toBe('2026-01-05') // Monday
    const months = buckets(at('2024-03-10'), at('2026-11-01'))
    expect(months[0].unit).toBe('month')
    expect(bucketLabel(months[1])).toBe('Apr 24')
  })

  it('sums minutes per bucket and project', () => {
    const entries = [
      { start: unix('2026-10-02T09:00'), duration: 60, project_id: 1, project_name: 'A', project_color: '#f00' },
      { start: unix('2026-10-02T23:30'), duration: 30, project_id: 2, project_name: 'B', project_color: '#0f0' },
      { start: unix('2026-10-02T14:00'), duration: 15, project_id: 1, project_name: 'A', project_color: '#f00' },
      { start: unix('2026-10-04T08:00'), duration: 45, project_id: 2, project_name: 'B', project_color: '#0f0' },
    ]
    const bars = histogram(entries, buckets(at('2026-10-01'), at('2026-10-05')))
    expect(bars.map((b) => b.total)).toEqual([0, 105, 0, 45])
    expect(bars[1].parts.map((p) => [p.name, p.minutes])).toEqual([['A', 75], ['B', 30]])
  })

  it('spans the data for open-ended timespans', () => {
    const entries = [{ start: unix('2026-09-03T10:00') }, { start: unix('2026-09-01T10:00') }]
    expect(keys(effectiveRange({ preset: 'all' }, entries))).toEqual({ from: '2026-09-01', to: '2026-09-04' })
    expect(effectiveRange({ preset: 'all' }, [])).toBeNull()
  })
})
