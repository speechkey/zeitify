import { describe, expect, it } from 'vitest'
import { NONE, effective, filterLabel, groupByCustomer, groupState, toggleAll, toggleGroup, toggleProject } from '../src/projectFilter'

const customers = [{ id: 1, name: 'Zeta' }, { id: 2, name: 'Acme' }]
const projects = [
  { id: 10, name: 'Web', customer_id: 2 },
  { id: 11, name: 'App', customer_id: 2 },
  { id: 12, name: 'Ops', customer_id: 1 },
  { id: 13, name: 'Intern', customer_id: null },
]
const all = projects.map((p) => p.id)
const groups = groupByCustomer(projects, customers)

describe('project filter', () => {
  it('groups by customer, customers by name, "No customer" last', () => {
    expect(groups.map((g) => [g.name, g.projects.map((p) => p.name)])).toEqual([
      ['Acme', ['App', 'Web']],
      ['Zeta', ['Ops']],
      ['No customer', ['Intern']],
    ])
  })

  it('unchecking a project under "All projects" keeps all the others', () => {
    expect(toggleProject([], 12, all)).toEqual([10, 11, 13])
    expect(toggleProject([10, 11, 13], 12, all)).toEqual([]) // all checked again
    expect(toggleProject([10], 11, all)).toEqual([10, 11])
  })

  it('checks or unchecks all projects of a customer', () => {
    expect(toggleGroup([12], [10, 11], all)).toEqual([12, 10, 11])
    expect(toggleGroup([10, 12], [10, 11], all)).toEqual([10, 12, 11]) // some → all
    expect(toggleGroup([10, 11, 12], [10, 11], all)).toEqual([12])
    expect(toggleGroup([], [10, 11], all)).toEqual([12, 13]) // from "All projects": all but Acme
  })

  it('"All projects" unchecks everything, then checks everything', () => {
    expect(toggleAll([])).toEqual(NONE)
    expect(toggleAll(NONE)).toEqual([])
    expect(toggleAll([10])).toEqual([])
    expect(effective(NONE, all)).toEqual([])
    expect(groupState(NONE, [10, 11], all)).toBe('none')
    expect(filterLabel(NONE, projects, groups)).toBe('No projects')
    expect(toggleProject(NONE, 10, all)).toEqual([10])
    expect(toggleGroup(NONE, [10, 11], all)).toEqual([10, 11])
  })

  it('unchecking the last project leaves none checked, not all', () => {
    expect(toggleProject([10], 10, all)).toEqual(NONE)
    expect(toggleGroup([10, 11], [10, 11], all)).toEqual(NONE)
  })

  it('reports the state of a customer and names the selection', () => {
    expect(groupState([], [10, 11], all)).toBe('all')
    expect(groupState([10], [10, 11], all)).toBe('some')
    expect(groupState([12], [10, 11], all)).toBe('none')
    expect(filterLabel([], projects, groups)).toBe('All projects')
    expect(filterLabel([11, 10], projects, groups)).toBe('Acme (all projects)')
    expect(filterLabel([12], projects, groups)).toBe('Zeta (all projects)')
    expect(filterLabel([13], projects, groups)).toBe('Intern')
    expect(filterLabel([10, 13], projects, groups)).toBe('2 projects')
  })
})
