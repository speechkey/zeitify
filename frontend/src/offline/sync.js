/*
 * Offline mode. While the server answers, every request goes to it as usual and its answers are
 * also kept in IndexedDB (the local copy). When the server can't be reached:
 *
 *   - reads are answered from the local copy (offline/local.js filters and joins like the server);
 *   - changes are applied to the local copy and queued in the outbox, in one IndexedDB
 *     transaction, before the UI hears "saved", so closing the tab loses nothing;
 *   - a ping notices when the server is back, and the outbox is sent in order (one tab at a
 *     time). Creates carry a client_id and updates/deletes the version they are based on, so a
 *     change sent twice is applied once and a change based on an outdated version never
 *     overwrites: the upload stops at it and asks (keep mine / keep the server's).
 *
 * Until the outbox is empty, reads keep coming from the local copy, which already contains the
 * queued changes.
 */
import * as idb from './idb'
import {
  KINDS,
  REFERENCES,
  alreadyApplied,
  clientId,
  dependents,
  enrich,
  filterEntries,
  isTemp,
  matchesFilter,
  parsePath,
  substituteIds,
  tempId,
  tempIdsOf,
} from './local'
import { timeZone } from '../timezone'

const TIMEOUT_MS = 10_000 // a request taking longer counts as "server unreachable"
const PING_MS = 10_000 // how often to look for the server while offline
const UNREACHABLE = new Set([502, 503, 504]) // a reverse proxy without its backend
const RECENT_DAYS = 92 // entries kept for offline use when the app starts

/** The server can't be reached (network error, timeout, proxy error). */
class Unreachable extends Error {}

/** A change refused because the record changed elsewhere; `current` is the server's version. */
export class ConflictError extends Error {
  constructor(message, current) {
    super(message)
    this.current = current
  }
}

// ---------- state for the UI ----------

// Replaced (never mutated) on every change, so React sees new snapshots (useSyncExternalStore).
let state = { online: true, syncing: false, pending: 0, conflict: null, error: null }
const listeners = new Set()
const dataListeners = new Set()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('zeitify-sync') : null

function setState(patch) {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

/** Subscribe to the sync state ({ online, syncing, pending, conflict, error }). */
export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export const getState = () => state

/** Called when data changed underneath the UI (an upload finished, another tab changed something). */
export function onDataChanged(fn) {
  dataListeners.add(fn)
  return () => dataListeners.delete(fn)
}
function dataChanged({ broadcast = true } = {}) {
  for (const fn of dataListeners) fn()
  if (broadcast) channel?.postMessage('changed')
}

async function refreshState() {
  const ops = await idb.getAll('outbox')
  setState({ pending: ops.length, conflict: ops.find((op) => op.conflict) || null })
}

// ---------- talking to the server ----------

async function fetchJSON(method, path, body) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  const opts = { method, headers: { 'X-Timezone': timeZone }, signal: ctrl.signal }
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  let res
  try {
    res = await fetch(path, opts)
  } catch {
    throw new Unreachable('The server is not reachable')
  } finally {
    clearTimeout(timer)
  }
  if (UNREACHABLE.has(res.status)) throw new Unreachable(`The server is not reachable (${res.status})`)
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  return { status: res.status, ok: res.ok, data }
}

const errorOf = ({ status, data }) => data?.error || `HTTP ${status}`

function goOffline() {
  if (state.online) setState({ online: false })
  startPing()
}

let pingTimer = null
function startPing() {
  if (pingTimer) return
  pingTimer = setInterval(reconnect, PING_MS)
}

/** Checks whether the server answers again; if so, uploads the outbox. */
export async function reconnect() {
  try {
    await fetchJSON('GET', '/api/timer')
  } catch {
    return
  }
  clearInterval(pingTimer)
  pingTimer = null
  setState({ online: true })
  await drain()
}

// ---------- the local copy ----------

const loadAll = async () => Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await idb.getAll(k)])))

// Keeps the server's answer in the local copy. Whole lists replace what is stored, unless
// queued changes exist (another tab may have just gone offline), which they would hide.
async function remember(kind, method, path, data) {
  const params = new URLSearchParams(path.split('?')[1] || '')
  const { id } = parsePath(path)
  if (kind === 'timer') return idb.put('meta', data?.task_id ? { ...data, stopped: undefined } : { running: false }, 'timer')
  if (method === 'GET' && id === null && Array.isArray(data)) {
    return idb.tx([kind, 'outbox'], 'readwrite', async (s, done) => {
      if ((await done(s.outbox.count())) > 0) return
      if (kind === 'entries') {
        // The list covers its filters: entries matching them but missing from it are gone.
        const seen = new Set(data.map((e) => e.id))
        for (const e of await done(s.entries.getAll())) if (!seen.has(e.id) && matchesFilter(e, params)) s.entries.delete(e.id)
      } else if ([...params.keys()].length === 0) {
        s[kind].clear()
      }
      for (const r of data) s[kind].put(r)
    })
  }
  if (data && typeof data === 'object' && 'id' in data) return idb.put(kind, data)
}

// Removes a record and what the server deletes or detaches with it.
function removeLocally(stores, kind, id, all) {
  stores[kind].delete(id)
  if (kind === 'projects') {
    for (const t of all.tasks.filter((t) => t.project_id === id)) removeLocally(stores, 'tasks', t.id, all)
  }
  if (kind === 'tasks') for (const e of all.entries.filter((e) => e.task_id === id)) stores.entries.delete(e.id)
  if (kind === 'categories' || kind === 'customers') {
    const field = kind === 'categories' ? 'category_id' : 'customer_id'
    for (const p of all.projects.filter((p) => p[field] === id)) stores.projects.put({ ...p, [field]: null })
  }
}

// Defaults the server fills in for new records, so offline creates look like server records.
const DEFAULTS = {
  categories: { archived: false, project_count: 0 },
  customers: { timesheet_template: '', invoice_template: '', invoice_number_format: '{yyyy}-{nnn}', next_invoice_number: 1, hourly_rate: null, project_count: 0 },
  projects: { archived: false, last_worked: null, total_minutes: 0, integration: null, category_id: null, customer_id: null },
  tasks: { archived: false, billable: false, reference: '', customer_account: '', metadata: {}, reference_url: '', last_worked: null, total_minutes: 0 },
  entries: { note: '' },
}

function label(kind, action, record) {
  const name = record?.name || record?.task_name || ''
  const noun = { categories: 'category', customers: 'customer', projects: 'project', tasks: 'task', entries: 'time entry' }[kind]
  if (kind === 'timer') return { start: `Start timer · ${name}`, stop: `Stop timer · ${name}`, note: 'Timer note' }[action]
  return `${{ create: 'New', update: 'Edit', delete: 'Delete' }[action]} ${noun}${name ? ` · ${name}` : ''}`
}

// ---------- requests ----------

/**
 * The entry point for /api requests of the record kinds and the timer (api.js): the server
 * when it answers and nothing is queued, the local copy otherwise.
 */
export async function request(method, path, body) {
  const route = parsePath(path)
  const prepared = prepare(method, route, body)
  if (state.online && idb.available() && (await idb.count('outbox')) === 0) {
    try {
      return await online(method, path, route, prepared)
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      goOffline()
    }
  } else if (state.online && idb.available()) {
    drain() // queued changes first; this request is answered locally meanwhile
  }
  if (!idb.available()) throw new Error('The server is not reachable')
  return offline(method, path, route, prepared)
}

// Values decided before the first attempt, so a retry from the outbox sends the same ones: the
// create's client_id and the time of a timer action.
function prepare(method, route, body) {
  const at = Math.floor(Date.now() / 1000)
  if (method === 'POST' && route.kind !== 'timer') return { ...body, client_id: body?.client_id || clientId() }
  if (route.kind === 'timer' && route.sub === 'stop') return { ...body, client_id: clientId(), at }
  if (route.kind === 'timer' && method !== 'GET') return { ...body, at }
  return body
}

async function online(method, path, route, body) {
  let send = body
  let url = path
  if (route.kind === 'timer' && body) {
    const { at, ...rest } = body // online, the server's clock decides
    send = rest
  }
  if ((method === 'PUT' || method === 'DELETE') && route.kind !== 'timer') {
    // Changes are based on the version the UI shows (the one in the local copy).
    const version = body?.version ?? (await idb.get(route.kind, route.id))?.version
    if (version && method === 'PUT') send = { ...body, version }
    if (version && method === 'DELETE') url = `${path}?version=${version}`
  }
  const res = await fetchJSON(method, url, send)
  if (res.status === 409 && res.data?.conflict) {
    if (res.data.current) await remember(route.kind, 'GET', path, res.data.current)
    dataChanged()
    throw new ConflictError(
      'This was changed elsewhere (another tab, device or Raycast) after you opened it, so nothing was saved. The current version is shown now; please make your change again.',
      res.data.current
    )
  }
  if (method === 'DELETE' && res.status === 404) {
    // Already gone: the delete did what it should.
  } else if (!res.ok) {
    throw new Error(errorOf(res))
  }
  if (method === 'DELETE') {
    const all = await loadAll()
    await idb.tx(KINDS, 'readwrite', (s) => removeLocally(s, route.kind, route.id, all))
  } else if (route.kind === 'timer') {
    await remember('timer', method, path, route.sub === 'stop' ? null : res.data)
    if (res.data?.entry) await idb.put('entries', res.data.entry)
    if (res.data?.stopped) await idb.put('entries', res.data.stopped)
  } else {
    await remember(route.kind, method, path, res.data)
  }
  return res.data
}

async function offline(method, path, route, body) {
  const params = new URLSearchParams(path.split('?')[1] || '')
  if (method === 'GET') {
    if (route.kind === 'timer') return (await idb.get('meta', 'timer')) || { running: false }
    const db = await loadAll()
    if (route.id !== null) {
      const r = db[route.kind].find((x) => x.id === route.id)
      if (!r) throw new Error('not found in the offline copy')
      return enrich(route.kind, r, db)
    }
    const list = db[route.kind].map((r) => enrich(route.kind, r, db))
    if (route.kind === 'entries') return filterEntries(list, params)
    const project = params.get('project_id')
    return list
      .filter((r) => !project || r.project_id === Number(project))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }
  const result = route.kind === 'timer' ? await queueTimer(route.sub || 'note', body) : await queueChange(method, route, body)
  await refreshState()
  dataChanged({ broadcast: true })
  return result
}

// Applies a change to the local copy and queues it, in one transaction.
async function queueChange(method, route, body) {
  const { kind } = route
  const db = await loadAll()
  const now = Date.now()
  if (method === 'POST') {
    const id = tempId()
    const record = enrich(kind, { ...DEFAULTS[kind], ...body, id, version: 0 }, db)
    if (kind === 'entries' && record.duration == null) record.duration = Math.max(0, Math.round((record.end - record.start) / 60))
    await idb.tx([kind, 'outbox'], 'readwrite', (s) => {
      s[kind].put(record)
      s.outbox.add({ kind, action: 'create', id, body, created: now, label: label(kind, 'create', record) })
    })
    return record
  }
  const existing = db[kind].find((r) => r.id === route.id)
  if (method === 'PUT') {
    if (!existing) throw new Error('not found in the offline copy')
    const { version, ...fields } = body
    const record = enrich(kind, { ...existing, ...fields, id: existing.id }, db)
    await idb.tx([kind, 'outbox'], 'readwrite', (s) => {
      s[kind].put(record)
      s.outbox.add({ kind, action: 'update', id: existing.id, body: fields, baseVersion: version ?? existing.version, created: now, label: label(kind, 'update', record) })
    })
    return record
  }
  if (method === 'DELETE') {
    if (!existing) return null // already gone locally
    await idb.tx([...KINDS, 'outbox'], 'readwrite', (s) => {
      removeLocally(s, kind, existing.id, db)
      s.outbox.add({ kind, action: 'delete', id: existing.id, body: null, baseVersion: existing.version, created: now, label: label(kind, 'delete', existing) })
    })
    return null
  }
  throw new Error(`${method} is not available offline`)
}

// Timer actions offline: the local timer changes at once; stops show a provisional entry until
// the server records the real one (its rounding and cluster merging apply then).
async function queueTimer(action, body) {
  const db = await loadAll()
  const timer = (await idb.get('meta', 'timer')) || { running: false }
  const at = body.at
  const now = Date.now()
  const provisional = (note) => {
    const minutes = Math.max(0, Math.round((at - timer.started_at) / 60))
    return enrich('entries', { id: tempId(), task_id: timer.task_id, start: timer.started_at, end: Math.max(at, timer.started_at), duration: minutes, note: note || timer.note || '', version: 0, provisional: true }, db)
  }
  if (action === 'start') {
    const task = db.tasks.find((t) => t.id === body.task_id)
    const project = task && db.projects.find((p) => p.id === task.project_id)
    const next = { running: true, task_id: body.task_id, started_at: at, task_name: task?.name, project_id: project?.id, project_name: project?.name, project_color: project?.color, note: body.note || '' }
    const stopped = timer.running ? provisional('') : null
    await idb.tx(['entries', 'meta', 'outbox'], 'readwrite', (s) => {
      if (stopped) s.entries.put(stopped)
      s.meta.put(next, 'timer')
      s.outbox.add({
        kind: 'timer',
        action: 'start',
        id: null,
        body: { task_id: body.task_id, note: body.note || '', at, expect_started_at: timer.running ? timer.started_at : 0 },
        provisionalId: stopped?.id,
        created: now,
        label: label('timer', 'start', task),
      })
    })
    return next
  }
  if (!timer.running) {
    if (action === 'stop') return { entry: null }
    throw new Error('no timer is running')
  }
  if (action === 'stop') {
    const entry = provisional(body.note)
    await idb.tx(['entries', 'meta', 'outbox'], 'readwrite', (s) => {
      s.entries.put(entry)
      s.meta.put({ running: false }, 'timer')
      s.outbox.add({
        kind: 'timer',
        action: 'stop',
        id: null,
        body: { note: body.note || '', at, client_id: body.client_id, expect_started_at: timer.started_at },
        provisionalId: entry.id,
        created: now,
        label: label('timer', 'stop', { name: timer.task_name }),
      })
    })
    return { entry }
  }
  const next = { ...timer, note: body.note || '' }
  await idb.tx(['meta', 'outbox'], 'readwrite', (s) => {
    s.meta.put(next, 'timer')
    s.outbox.add({ kind: 'timer', action: 'note', id: null, body: { note: body.note || '', expect_started_at: timer.started_at }, created: now, label: label('timer', 'note') })
  })
  return next
}

/**
 * A GET of server-only data that rarely changes (default templates, integrations): fetched
 * while the server answers and kept, so the last answer is available offline.
 */
export async function cachedGet(path) {
  const key = `GET ${path}`
  if (state.online) {
    try {
      const res = await fetchJSON('GET', path)
      if (!res.ok) throw new Error(errorOf(res))
      if (idb.available()) await idb.put('meta', res.data, key)
      return res.data
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      goOffline()
    }
  }
  const cached = idb.available() ? await idb.get('meta', key) : undefined
  if (cached === undefined) throw new Error('Not available offline yet (it is kept once loaded while the server answers).')
  return cached
}

// ---------- uploading the outbox ----------

let draining = null

/** Sends the queued changes in order, until done, unreachable or stopped at a conflict. */
export function drain() {
  draining ||= withLock(async () => {
    setState({ syncing: true, error: null })
    try {
      while (true) {
        const ops = (await idb.getAll('outbox')).sort((a, b) => a.seq - b.seq)
        const op = ops[0]
        if (!op) {
          await finished()
          break
        }
        if (op.conflict) break
        const idMap = (await idb.get('meta', 'idMap')) || {}
        const ready = substituteIds(op, idMap)
        if (tempIdsOf(ready).length > 0) {
          await markConflict(op, { type: 'missing', error: 'It refers to a record that was not uploaded.' })
          break
        }
        let res
        try {
          res = await send(ready)
        } catch (err) {
          if (err instanceof Unreachable) goOffline()
          else setState({ error: err.message })
          break
        }
        const outcome = classify(ready, res)
        if (outcome.ok) {
          await commit(op, ready, outcome.record, ops.slice(1))
          dataChanged()
        } else if (res.status >= 500) {
          setState({ error: `Upload failed (${errorOf(res)}); retrying later.` })
          startPing() // retried by the ping
          break
        } else {
          await markConflict(op, outcome)
          break
        }
      }
    } finally {
      setState({ syncing: false })
      await refreshState()
      draining = null
    }
  })
  return draining
}

function send(op) {
  const base = `/api/${op.kind}`
  if (op.kind === 'timer') {
    return op.action === 'note' ? fetchJSON('PATCH', '/api/timer', op.body) : fetchJSON('POST', `/api/timer/${op.action}`, op.body)
  }
  if (op.action === 'create') return fetchJSON('POST', base, op.body)
  if (op.action === 'update') return fetchJSON('PUT', `${base}/${op.id}`, { ...op.body, version: op.baseVersion || 0 })
  return fetchJSON('DELETE', `${base}/${op.id}?version=${op.baseVersion || 0}`)
}

// What a reply means for a queued change: done (ok), or a conflict for the user to decide.
function classify(op, res) {
  const current = res.data?.current
  if (res.ok) return { ok: true, record: res.data }
  if (op.action === 'delete' && res.status === 404) return { ok: true, record: null } // already deleted
  if (res.status === 409 && op.action === 'update' && alreadyApplied(op.body, current)) return { ok: true, record: current }
  if (res.status === 409 && op.action === 'start' && current?.running && current.task_id === op.body.task_id) return { ok: true, record: current }
  if (res.status === 409) return { type: 'changed', error: errorOf(res), current }
  if (res.status === 404) return { type: 'deleted', error: 'It was deleted on the server meanwhile.' }
  return { type: 'rejected', error: errorOf(res) }
}

async function markConflict(op, { type, error, current = null }) {
  await idb.put('outbox', { ...op, conflict: { type, error, current } })
  await refreshState()
}

// Records a sent change: the local copy gets the server's ids and versions, later changes of
// the same record are based on the new version, and the change leaves the outbox.
async function commit(op, ready, record, later) {
  const stores = [...KINDS, 'meta', 'outbox']
  const all = await loadAll()
  await idb.tx(stores, 'readwrite', async (s, done) => {
    const idMap = (await done(s.meta.get('idMap'))) || {}
    const mapId = (from, to) => {
      if (!isTemp(from) || to === undefined || to === null) return
      idMap[from] = to
      // References in the local copy follow the record to its server id.
      for (const [kind, refs] of Object.entries(REFERENCES)) {
        if (kind === 'timer') continue
        for (const r of all[kind]) {
          const changed = Object.entries(refs).filter(([field, target]) => target === (op.kind === 'timer' ? 'entries' : op.kind) && r[field] === from)
          if (changed.length) s[kind].put({ ...r, ...Object.fromEntries(changed.map(([f]) => [f, to])) })
        }
      }
    }
    const pendingFor = (kind, id) => later.some((o) => o.kind === kind && (o.id === id || substituteIds(o, idMap).id === id))
    const keep = (kind, localId, server) => {
      if (!server) return
      const local = all[kind].find((r) => r.id === localId)
      if (localId !== server.id) s[kind].delete(localId)
      // Later queued changes of this record are already shown locally: keep them, take id and version.
      s[kind].put(local && pendingFor(kind, localId) ? { ...local, id: server.id, version: server.version } : server)
    }

    s.outbox.delete(op.seq)
    if (op.kind === 'timer') {
      if (op.action === 'start') {
        if (!later.some((o) => o.kind === 'timer')) s.meta.put({ ...record, stopped: undefined }, 'timer')
        mapId(op.provisionalId, record?.stopped?.id)
        if (op.provisionalId !== undefined) keep('entries', op.provisionalId, record?.stopped)
      } else if (op.action === 'stop') {
        mapId(op.provisionalId, record?.entry?.id)
        if (record?.entry) keep('entries', op.provisionalId, record.entry)
        else if (op.provisionalId !== undefined) s.entries.delete(op.provisionalId)
      }
    } else if (op.action === 'create') {
      mapId(op.id, record.id)
      keep(op.kind, op.id, record)
    } else if (op.action === 'update') {
      keep(op.kind, ready.id, record)
    }
    s.meta.put(idMap, 'idMap')

    // Later changes of this record were based on the version the server just replaced: the
    // record's own (updates), or 0 for records that only existed locally (creates, and the
    // entries a timer stop recorded).
    const chain =
      op.kind !== 'timer'
        ? record && { kind: op.kind, id: record.id, from: op.action === 'create' ? 0 : ready.baseVersion, to: record.version }
        : (record?.entry || record?.stopped) && { kind: 'entries', id: (record.entry || record.stopped).id, from: 0, to: (record.entry || record.stopped).version }
    if (chain && chain.to !== undefined) {
      for (const o of later) {
        if (o.kind === chain.kind && substituteIds(o, idMap).id === chain.id && (o.baseVersion ?? 0) === (chain.from ?? 0)) {
          s.outbox.put({ ...o, baseVersion: chain.to })
        }
      }
    }
  })
}

// After the last queued change: drop leftovers of the offline session (provisional entries and
// records whose temporary ids were replaced), reload the lists and let the UI refresh.
async function finished() {
  await idb.tx(KINDS, 'readwrite', async (s, done) => {
    for (const kind of KINDS) for (const r of await done(s[kind].getAll())) if (isTemp(r.id)) s[kind].delete(r.id)
  })
  await idb.put('meta', {}, 'idMap')
  await warmUp()
  dataChanged()
}

// ---------- conflicts ----------

/** The queued changes, oldest first (for the sync dialog). */
export const queued = async () => (await idb.getAll('outbox')).sort((a, b) => a.seq - b.seq)

/** The queued changes that would be dropped together with `op` (they use records it creates). */
export async function droppedWith(op) {
  return op.action === 'create' ? dependents(await queued(), [op]) : []
}

/**
 * Resolves the conflict at `op`. "mine" sends the change again on top of the server's current
 * version (an edit of a record deleted on the server creates it again; a refused change is
 * retried as it is); "server" drops the change (and the changes that depend on it) and takes
 * the server's version into the local copy.
 */
export async function resolve(op, choice) {
  const { type, current } = op.conflict
  if (choice === 'mine') {
    let next = { ...op, conflict: null }
    if (op.kind === 'timer') {
      if (op.action === 'stop' && !current?.running) {
        // The timer was stopped elsewhere: keep this run as its own entry.
        next = { ...next, kind: 'entries', action: 'create', id: op.provisionalId ?? tempId(), body: { task_id: (await idb.get('entries', op.provisionalId))?.task_id ?? current?.task_id, start: op.body.expect_started_at, end: op.body.at, note: op.body.note, client_id: clientId() }, provisionalId: undefined }
        if (!next.body.task_id) return discard(op).then(afterResolve)
      } else if (op.action === 'note' && !current?.running) {
        return discard(op).then(afterResolve) // no timer to put the note on
      } else {
        next.body = { ...op.body, expect_started_at: current?.running ? current.started_at : 0 }
      }
    } else if (type === 'changed') {
      next.baseVersion = current?.version ?? 0
    } else if (type === 'deleted' && op.action === 'update') {
      // Create it again under a new temporary id, which later changes follow.
      const record = await idb.get(op.kind, op.id)
      const fresh = tempId()
      await rekey(op.kind, op.id, fresh)
      next = { ...next, action: 'create', id: fresh, body: { ...stripComputed(record || op.body), client_id: clientId() }, baseVersion: undefined }
    }
    await idb.put('outbox', next)
  } else {
    await discard(op)
  }
  await afterResolve()
}

async function afterResolve() {
  await refreshState()
  dataChanged()
  drain()
}

async function discard(op) {
  const dropped = [op, ...(await droppedWith(op))]
  const current = op.conflict?.current
  await idb.tx([...KINDS, 'meta', 'outbox'], 'readwrite', (s) => {
    for (const o of dropped) {
      s.outbox.delete(o.seq)
      if (o.action === 'create' && o.kind !== 'timer') s[o.kind].delete(o.id)
    }
    if (op.kind === 'timer') {
      s.meta.put(current?.running ? current : { running: false }, 'timer')
      if (op.provisionalId !== undefined) s.entries.delete(op.provisionalId)
    } else if (op.conflict?.type === 'deleted') {
      s[op.kind].delete(op.id)
    } else if (current && 'id' in current) {
      s[op.kind].put(current)
    }
  })
}

// Moves a record (and the queued changes and local references to it) to another id.
async function rekey(kind, from, to) {
  const all = await loadAll()
  const ops = await idb.getAll('outbox')
  await idb.tx([...KINDS, 'outbox'], 'readwrite', (s) => {
    const r = all[kind].find((x) => x.id === from)
    if (r) {
      s[kind].delete(from)
      s[kind].put({ ...r, id: to, version: 0 })
    }
    for (const [k, refs] of Object.entries(REFERENCES)) {
      if (k === 'timer') continue
      for (const x of all[k]) for (const [field, target] of Object.entries(refs)) if (target === kind && x[field] === from) s[k].put({ ...x, [field]: to })
    }
    for (const o of ops) {
      let changed = false
      const next = { ...o, body: o.body && { ...o.body } }
      if (o.kind === kind && o.id === from) (next.id = to), (next.baseVersion = 0), (changed = true)
      for (const [field, target] of Object.entries(REFERENCES[o.kind] || {})) {
        if (target === kind && next.body?.[field] === from) (next.body[field] = to), (changed = true)
      }
      if (changed) s.outbox.put(next)
    }
  })
}

const COMPUTED = ['id', 'version', 'effectively_archived', 'last_worked', 'total_minutes', 'project_count', 'integration', 'metadata', 'metadata_synced_at', 'reference_url', 'sync_error', 'task_name', 'project_name', 'project_color', 'tracking_mode', 'category_name', 'customer_name', 'provisional']
const stripComputed = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !COMPUTED.includes(k)))

// ---------- one uploading tab at a time ----------

const TAB = clientId()
const LOCK_KEY = 'zeitify.syncLock'
const LOCK_MS = 30_000

async function withLock(fn) {
  if (navigator.locks) return navigator.locks.request('zeitify-sync', { ifAvailable: true }, (lock) => (lock ? fn() : null))
  // Without the Web Locks API (plain http): a lease in localStorage, renewed while uploading.
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(LOCK_KEY) || 'null')
    } catch {
      return null
    }
  }
  const lease = read()
  if (lease && lease.tab !== TAB && lease.until > Date.now()) return null
  const write = () => {
    try {
      localStorage.setItem(LOCK_KEY, JSON.stringify({ tab: TAB, until: Date.now() + LOCK_MS }))
    } catch {
      // no storage: uploads still are safe to repeat
    }
  }
  write()
  const renew = setInterval(write, LOCK_MS / 3)
  try {
    return await fn()
  } finally {
    clearInterval(renew)
    try {
      if (read()?.tab === TAB) localStorage.removeItem(LOCK_KEY)
    } catch {
      // ignore
    }
  }
}

// ---------- start-up ----------

/** Loads the lists the app needs offline into the local copy (only while the server answers). */
export async function warmUp() {
  if (!idb.available()) return
  const from = Math.floor(Date.now() / 1000) - RECENT_DAYS * 86400
  await Promise.all(
    [
      ...['/api/categories', '/api/customers', '/api/projects', '/api/tasks', '/api/timer', `/api/entries?from=${from}`].map((path) => request('GET', path)),
      ...['/api/customers/default-templates', '/api/integrations'].map(cachedGet),
    ].map((p) => p.catch(() => {}))
  )
}

/** Starts the offline mode: state from the outbox, tabs in sync, uploads when the server is back. */
let started = false

export async function init() {
  if (started || !idb.available()) return
  started = true
  try {
    navigator.storage?.persist?.()
  } catch {
    // best effort: the browser may still evict the copy under storage pressure
  }
  channel?.addEventListener('message', async () => {
    await refreshState()
    dataChanged({ broadcast: false })
  })
  window.addEventListener('online', reconnect)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && !state.online && reconnect())
  await refreshState()
  if (state.pending > 0) await reconnect()
  if (state.online && state.pending === 0) warmUp()
}
