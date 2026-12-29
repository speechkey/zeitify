/*
 * Selection logic of the project filter. The value is an array of project ids; an empty array
 * means "All projects" and NONE that no project is checked. `all` is the ids of the projects offered in the filter.
 */

/** No project checked: id 0 never exists, so the server, the offline copy and the export match nothing. */
export const NONE = [0]
export const isNone = (value) => value.length > 0 && value.every((id) => Number(id) === 0)

/** The ids a value stands for: every offered project for "All projects". */
export const effective = (value, all) => (value.length === 0 ? all : value.map(Number).filter((id) => id !== 0))

/** The "All projects" box: unchecks everything when all are checked, otherwise checks everything. */
export const toggleAll = (value) => (value.length === 0 ? NONE : [])

// Selecting every offered project is "All projects" again; unchecking the last one is NONE.
function normalize(ids, all) {
  if (ids.length === 0) return NONE
  const set = new Set(ids)
  return all.length > 0 && all.every((id) => set.has(id)) ? [] : [...set]
}

/** Checks or unchecks one project; under "All projects" unchecking keeps all the others. */
export function toggleProject(value, id, all) {
  const ids = effective(value, all)
  return normalize(ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id], all)
}

/** Checks all projects of a group (customer), or unchecks them when all of them are checked. */
export function toggleGroup(value, groupIds, all) {
  const ids = effective(value, all)
  const on = groupIds.some((id) => !ids.includes(id))
  return normalize(on ? [...ids, ...groupIds] : ids.filter((id) => !groupIds.includes(id)), all)
}

/** 'all', 'some' or 'none' of a group's projects are checked. */
export function groupState(value, groupIds, all) {
  const ids = new Set(effective(value, all))
  const n = groupIds.filter((id) => ids.has(id)).length
  return n === 0 ? 'none' : n === groupIds.length ? 'all' : 'some'
}

/**
 * Projects grouped by customer: [{ key, name, projects }], customers by name, then "No customer".
 * Projects are sorted by name.
 */
export function groupByCustomer(projects, customers) {
  const byId = new Map(customers.map((c) => [c.id, c]))
  const groups = new Map()
  for (const p of [...projects].sort((a, b) => a.name.localeCompare(b.name))) {
    const customer = byId.get(p.customer_id)
    const key = customer ? `cu:${customer.id}` : 'cu:none'
    if (!groups.has(key)) groups.set(key, { key, name: customer?.name ?? 'No customer', projects: [] })
    groups.get(key).projects.push(p)
  }
  return [...groups.values()].sort((a, b) => (a.key === 'cu:none') - (b.key === 'cu:none') || a.name.localeCompare(b.name))
}

/** The button label: "All projects", a customer's name when exactly its projects are checked, … */
export function filterLabel(value, projects, groups) {
  if (value.length === 0) return 'All projects'
  if (isNone(value)) return 'No projects'
  const ids = new Set(value.map(Number))
  const group = groups.find((g) => g.key !== 'cu:none' && g.projects.length === ids.size && g.projects.every((p) => ids.has(p.id)))
  if (group) return `${group.name} (all projects)`
  if (ids.size === 1) return projects.find((p) => ids.has(p.id))?.name ?? '1 project'
  return `${ids.size} projects`
}
