/*
 * The filter of Time entries and Analytics as query parameters, so that every filter change is a
 * step in the browser history and a URL shows the same thing for everyone:
 *   preset=week | preset=last&count=7&unit=day | from=2026-09-01&to=2026-09-03, project=4,7, task=9
 * A parameter that is missing has its default, so a URL never depends on the filter before it.
 */
import { UNITS } from './timeRange'
import { PRESETS } from './utils'

export const DEFAULT_FILTER = { preset: 'month', from: '', to: '', projectIds: [], taskId: null }

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '')
/** Record ids; negative ones are records created offline that aren't uploaded yet. */
export const isId = (s) => /^-?\d+$/.test(s || '')

/** URLSearchParams -> filter; unknown or invalid values fall back to the default. */
export function parseFilter(params) {
  const filter = { ...DEFAULT_FILTER }
  const preset = params.get('preset')
  const from = params.get('from')
  const to = params.get('to')
  if (isDate(from) || isDate(to)) {
    Object.assign(filter, { preset: 'custom', from: isDate(from) ? from : '', to: isDate(to) ? to : '' })
  } else if (preset === 'last') {
    const unit = params.get('unit')
    Object.assign(filter, {
      preset,
      count: Math.max(1, Math.floor(Number(params.get('count'))) || 1),
      unit: UNITS.some(([id]) => id === unit) ? unit : 'day',
    })
  } else if (preset !== 'custom' && PRESETS.some(([id]) => id === preset)) filter.preset = preset
  if (params.has('project')) filter.projectIds = params.get('project').split(',').filter(isId).map(Number)
  if (isId(params.get('task'))) filter.taskId = Number(params.get('task'))
  return filter
}

/** Filter -> query string without defaults ("" for the default filter). Equal filters give equal strings. */
export function filterQuery(filter) {
  const parts = []
  if (filter.preset === 'last') parts.push('preset=last', `count=${filter.count}`, `unit=${filter.unit}`)
  else if (filter.preset === 'custom') {
    if (filter.from) parts.push(`from=${filter.from}`)
    if (filter.to) parts.push(`to=${filter.to}`)
    if (parts.length === 0) parts.push('preset=all') // open on both sides
  } else if (filter.preset !== DEFAULT_FILTER.preset) parts.push(`preset=${filter.preset}`)
  if (filter.projectIds.length) parts.push(`project=${filter.projectIds.join(',')}`)
  if (filter.taskId != null) parts.push(`task=${filter.taskId}`)
  return parts.join('&')
}

const FILTERED = ['entries', 'analytics']
export const isFiltered = (screen) => FILTERED.includes(screen)

/** The URL hash of a screen with its filter: "#entries?preset=week&project=4". */
export function screenHash(screen, filter) {
  const query = isFiltered(screen) ? filterQuery(filter) : ''
  return `#${screen}${query && `?${query}`}`
}
