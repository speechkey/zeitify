/*
 * Pure logic of the offline mode (no IndexedDB, no fetch), see offline/sync.js:
 * temporary ids, answering reads from the local copy, and preparing queued changes for replay.
 */

export const KINDS = ['categories', 'customers', 'projects', 'tasks', 'entries']

// Fields that point at other records; temporary ids in them are replaced once the record exists.
export const REFERENCES = {
  projects: { category_id: 'categories', customer_id: 'customers', copy_tasks_from: 'projects' },
  tasks: { project_id: 'projects' },
  entries: { task_id: 'tasks' },
  timer: { task_id: 'tasks' },
}

let counter = 0

/** A negative id for a record created offline; the server's id replaces it after the upload. */
export const tempId = () => -(Date.now() * 100 + (counter++ % 100))
export const isTemp = (id) => typeof id === 'number' && id < 0

/** An id for a create, so the server can recognise it when it is sent again (crypto.randomUUID needs HTTPS). */
export function clientId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** "/api/entries/12?x" → { kind: 'entries', id: 12 }; the timer is kind 'timer'. */
export function parsePath(path) {
  const [, name, rest = ''] = path.split('?')[0].match(/^\/api\/([a-z-]+)(?:\/(.*))?$/) || []
  const kind = KINDS.includes(name) || name === 'timer' ? name : null
  const parts = rest.split('/')
  const id = /^-?\d+$/.test(parts[0]) ? Number(parts[0]) : null
  return { kind, id, sub: (id === null ? parts : parts.slice(1)).join('/') || null }
}

/** The entries list's filters (from, to, project_id, task_id) applied to local entries, newest first. */
export function filterEntries(entries, params) {
  const from = params.get('from') ? Number(params.get('from')) : null
  const to = params.get('to') ? Number(params.get('to')) : null
  const projects = params.get('project_id') ? new Set(params.get('project_id').split(',').map(Number)) : null
  const task = params.get('task_id') ? Number(params.get('task_id')) : null
  return entries
    .filter((e) => (from === null || e.start >= from) && (to === null || e.start < to))
    .filter((e) => (!projects || projects.has(e.project_id)) && (task === null || e.task_id === task))
    .sort((a, b) => b.start - a.start || b.id - a.id)
}

/** Does `e` match a list request's filters? (Used to drop entries the server no longer lists.) */
export const matchesFilter = (e, params) => filterEntries([e], params).length === 1

const byId = (list) => new Map(list.map((r) => [r.id, r]))

/**
 * Recomputes the joined, read-only fields the server would send (names, colors, archived state),
 * so records changed offline show up correctly. `db` holds the local lists of every kind.
 */
export function enrich(kind, record, db) {
  const categories = byId(db.categories || [])
  const customers = byId(db.customers || [])
  const projects = byId(db.projects || [])
  const tasks = byId(db.tasks || [])
  const projectOf = (p) => {
    if (!p) return p
    const category = categories.get(p.category_id)
    return { ...p, effectively_archived: Boolean(p.archived || category?.archived) }
  }
  if (kind === 'projects') return projectOf(record)
  if (kind === 'tasks') {
    const project = projectOf(projects.get(record.project_id))
    return { ...record, effectively_archived: Boolean(record.archived || project?.effectively_archived) }
  }
  if (kind === 'entries') {
    const task = tasks.get(record.task_id)
    const project = task && projects.get(task.project_id)
    if (!project) return record
    const customer = customers.get(project.customer_id)
    return {
      ...record,
      task_name: task.name,
      project_id: project.id,
      project_name: project.name,
      project_color: project.color,
      tracking_mode: project.tracking_mode || 'slot',
      category_name: categories.get(project.category_id)?.name ?? null,
      customer_id: project.customer_id ?? null,
      customer_name: customer?.name ?? null,
    }
  }
  return record
}

/** Replaces temporary ids (known in `idMap`, temp id → server id) in a queued change. */
export function substituteIds(op, idMap) {
  const map = (id) => (isTemp(id) && idMap[id] !== undefined ? idMap[id] : id)
  const body = op.body && { ...op.body }
  for (const field of Object.keys(REFERENCES[op.kind] || {})) {
    if (body && body[field] !== undefined && body[field] !== null) body[field] = map(body[field])
  }
  return { ...op, id: op.id === null || op.id === undefined ? op.id : map(op.id), body }
}

/**
 * The temporary ids a queued change depends on: records it references, and for updates and
 * deletes its own record (a create brings its own temporary id).
 */
export function tempIdsOf(op) {
  const ids = []
  if (isTemp(op.id) && op.action !== 'create') ids.push(op.id)
  for (const field of Object.keys(REFERENCES[op.kind] || {})) {
    if (isTemp(op.body?.[field])) ids.push(op.body[field])
  }
  return ids
}

/**
 * The queued changes that can't be sent without the creates being discarded: everything that
 * uses one of their temporary ids, directly or through records created in turn (an entry on a
 * task created in a project created offline).
 */
export function dependents(ops, discarded) {
  const gone = new Set(discarded.filter((op) => op.action === 'create').map((op) => op.id))
  const out = []
  let grew = true
  while (grew) {
    grew = false
    for (const op of ops) {
      if (discarded.includes(op) || out.includes(op)) continue
      if (tempIdsOf(op).some((id) => gone.has(id))) {
        out.push(op)
        if (op.action === 'create') gone.add(op.id)
        grew = true
      }
    }
  }
  return out
}

const norm = (v) => (v === undefined || v === '' ? null : typeof v === 'string' ? v.trim() : v)

/**
 * Whether the server's record already has every value a queued update sets (the update got
 * through, but its reply was lost), so a 409 for it is no conflict.
 */
export function alreadyApplied(body, current) {
  if (!current) return false
  return Object.entries(body).every(([k, v]) => ['version', 'client_id'].includes(k) || current[k] === undefined || norm(v) === norm(current[k]))
}

/** The fields where a queued change and the server's record differ, for the conflict view. */
export function differences(body, current) {
  if (!current) return []
  return Object.keys(body).filter(
    (k) => !['version', 'client_id', 'expect_started_at'].includes(k) && current[k] !== undefined && norm(body[k]) !== norm(current[k])
  )
}
