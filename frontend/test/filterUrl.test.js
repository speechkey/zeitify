import { describe, expect, it } from 'vitest'
import { DEFAULT_FILTER, filterQuery, parseFilter, screenHash } from '../src/filterUrl'

const parse = (query) => parseFilter(new URLSearchParams(query))

describe('filter in the URL', () => {
  it('survives the round trip', () => {
    for (const query of [
      '',
      'preset=week',
      'preset=all&task=9',
      'preset=last&count=7&unit=week',
      'from=2026-09-01&to=2026-09-03',
      'from=2026-09-01',
      'project=4,7',
      'project=0', // no project checked
      'preset=today&project=4&task=-3', // a task created offline
    ])
      expect(filterQuery(parse(query))).toBe(query)
  })

  it('uses the default for missing and invalid values', () => {
    expect(parse('')).toEqual(DEFAULT_FILTER)
    expect(parse('preset=nonsense&task=x&project=a,b&from=1.9.2026')).toEqual(DEFAULT_FILTER)
    expect(parse('preset=last&count=-2&unit=eon')).toMatchObject({ preset: 'last', count: 1, unit: 'day' })
  })

  it('ignores leftovers that do not change what is shown', () => {
    expect(filterQuery({ ...DEFAULT_FILTER, preset: 'week', from: '2026-01-01', to: '2026-01-02', count: 3, unit: 'day' })).toBe('preset=week')
    expect(filterQuery({ ...DEFAULT_FILTER, preset: 'custom' })).toBe('preset=all')
  })

  it('is part of the URL only on screens with a filter', () => {
    const filter = { ...DEFAULT_FILTER, preset: 'week' }
    expect(screenHash('entries', filter)).toBe('#entries?preset=week')
    expect(screenHash('entries', DEFAULT_FILTER)).toBe('#entries')
    expect(screenHash('projects', filter)).toBe('#projects')
  })
})
