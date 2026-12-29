import { describe, expect, it } from 'vitest'
import { alreadyApplied, dependents, differences, enrich, filterEntries, isTemp, parsePath, substituteIds, tempId, tempIdsOf } from '../src/offline/local'

const db = {
  categories: [{ id: 1, name: 'Clients', archived: true }],
  customers: [{ id: 7, name: 'ACME' }],
  projects: [{ id: 2, name: 'Web', color: '#f00', category_id: 1, customer_id: 7, archived: false, tracking_mode: null }],
  tasks: [{ id: 3, name: 'Design', project_id: 2, archived: false }],
  entries: [],
}

describe('offline: local copy', () => {
  it('parses API paths', () => {
    expect(parsePath('/api/entries?from=1')).toEqual({ kind: 'entries', id: null, sub: null })
    expect(parsePath('/api/tasks/-12')).toEqual({ kind: 'tasks', id: -12, sub: null })
    expect(parsePath('/api/timer/stop')).toEqual({ kind: 'timer', id: null, sub: 'stop' })
    expect(parsePath('/api/customers/default-templates')).toMatchObject({ kind: 'customers', id: null, sub: 'default-templates' })
    expect(parsePath('/api/documents/invoice').kind).toBeNull()
  })

  it('makes unique negative temporary ids', () => {
    const ids = Array.from({ length: 50 }, tempId)
    expect(new Set(ids).size).toBe(50)
    expect(ids.every(isTemp)).toBe(true)
  })

  it('filters entries like the server', () => {
    const entries = [
      { id: 1, start: 100, task_id: 3, project_id: 2 },
      { id: 2, start: 200, task_id: 4, project_id: 5 },
      { id: 3, start: 300, task_id: 3, project_id: 2 },
    ]
    const ids = (q) => filterEntries(entries, new URLSearchParams(q)).map((e) => e.id)
    expect(ids('')).toEqual([3, 2, 1]) // newest first
    expect(ids('from=150&to=300')).toEqual([2]) // to is exclusive
    expect(ids('project_id=5,2')).toEqual([3, 2, 1])
    expect(ids('project_id=2&task_id=3&from=200')).toEqual([3])
  })

  it('fills in names and the archived state', () => {
    const e = enrich('entries', { id: -1, task_id: 3, start: 0, end: 60 }, db)
    expect(e).toMatchObject({ task_name: 'Design', project_name: 'Web', project_color: '#f00', category_name: 'Clients', customer_name: 'ACME', tracking_mode: 'slot' })
    expect(enrich('projects', db.projects[0], db).effectively_archived).toBe(true) // via its category
    expect(enrich('tasks', db.tasks[0], db).effectively_archived).toBe(true)
  })
})

describe('offline: replaying the outbox', () => {
  it('replaces temporary ids once the server has created the records', () => {
    const op = { kind: 'entries', action: 'update', id: -5, body: { task_id: -9, note: 'x' } }
    expect(substituteIds(op, { [-5]: 40, [-9]: 41 })).toMatchObject({ id: 40, body: { task_id: 41, note: 'x' } })
    expect(substituteIds(op, {})).toMatchObject({ id: -5, body: { task_id: -9 } }) // not uploaded yet
    const timer = { kind: 'timer', action: 'start', id: null, body: { task_id: -9 } }
    expect(substituteIds(timer, { [-9]: 41 }).body.task_id).toBe(41)
  })

  it('finds the changes that depend on a discarded create, also indirectly', () => {
    const project = { seq: 1, kind: 'projects', action: 'create', id: -1, body: {} }
    const task = { seq: 2, kind: 'tasks', action: 'create', id: -2, body: { project_id: -1 } }
    const entry = { seq: 3, kind: 'entries', action: 'create', id: -3, body: { task_id: -2 } }
    const other = { seq: 4, kind: 'entries', action: 'update', id: 8, body: { task_id: 3 } }
    const start = { seq: 5, kind: 'timer', action: 'start', id: null, body: { task_id: -2 } }
    expect(dependents([project, task, entry, other, start], [project])).toEqual([task, entry, start])
    expect(dependents([project, task, entry, other], [entry])).toEqual([])
    const edit = { seq: 6, kind: 'tasks', action: 'update', id: -2, body: { project_id: -1 } }
    expect(dependents([project, task, edit], [task])).toEqual([edit])
  })

  it('lets a create through with its own temporary id, but not with unresolved references', () => {
    expect(tempIdsOf({ kind: 'entries', action: 'create', id: -3, body: { task_id: 5 } })).toEqual([])
    expect(tempIdsOf({ kind: 'entries', action: 'create', id: -3, body: { task_id: -2 } })).toEqual([-2])
    expect(tempIdsOf({ kind: 'entries', action: 'update', id: -3, body: { task_id: 5 } })).toEqual([-3])
  })

  it('recognises an update the server already has (its reply was lost)', () => {
    const current = { id: 8, note: 'done', duration: 90, version: 4, task_name: 'Design' }
    expect(alreadyApplied({ note: ' done ', duration: 90, version: 3 }, current)).toBe(true)
    expect(alreadyApplied({ note: 'other', duration: 90 }, current)).toBe(false)
    expect(differences({ note: 'other', duration: 90, version: 3 }, current)).toEqual(['note'])
  })
})
