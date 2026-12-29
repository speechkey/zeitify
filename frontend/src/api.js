import { cachedGet, request as synced, getState } from './offline/sync'
import { timeZone } from './timezone'

export { timeZone }

// Requests that only the server can answer (documents, import, integrations, …). Offline they
// fail with an explanation instead of a network error.
async function request(method, path, body) {
  if (!getState().online) throw new Error('This needs the server, which is not reachable right now. It works again once the connection is back.')
  const opts = { method, headers: { 'X-Timezone': timeZone } }
  if (body !== undefined) {
    if (typeof body === 'string') {
      opts.headers['Content-Type'] = 'text/csv'
      opts.body = body
    } else {
      opts.headers['Content-Type'] = 'application/json'
      opts.body = JSON.stringify(body)
    }
  }
  let res
  try {
    res = await fetch(path, opts)
  } catch {
    throw new Error('The server is not reachable.')
  }
  if (res.status === 204) return null
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || `${res.status} ${res.statusText}`)
  return data
}

function query(params) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== null && v !== undefined && v !== '') q.set(k, v)
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

// Records and the timer go through the offline layer: the server while it answers, the local
// copy and the outbox while it doesn't (offline/sync.js).
function resource(base) {
  return {
    list: (params) => synced('GET', base + query(params)),
    get: (id) => synced('GET', `${base}/${id}`),
    create: (body) => synced('POST', base, body),
    update: (id, body) => synced('PUT', `${base}/${id}`, body),
    remove: (id) => synced('DELETE', `${base}/${id}`),
  }
}

/** POST returning HTML (rendered documents); errors come back as JSON like everywhere else. */
async function requestHTML(path, body) {
  if (!getState().online) throw new Error('Documents need the server, which is not reachable right now.')
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'X-Timezone': timeZone, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`
    try {
      message = JSON.parse(text).error || message
    } catch {
      // not JSON
    }
    throw new Error(message)
  }
  return text
}

export const api = {
  customers: {
    ...resource('/api/customers'),
    defaultTemplates: () => cachedGet('/api/customers/default-templates'),
    /** Suggested number for the customer's next invoice on `date` (YYYY-MM-DD) → { number, counter } */
    nextInvoiceNumber: (id, date) => request('GET', `/api/customers/${id}/next-invoice-number${query({ date })}`),
  },
  /** kind: "timesheet" | "invoice"; body: { entry_ids, invoice?: { number, date, due_date, tax_rate } } */
  renderDocument: (kind, body) => requestHTML(`/api/documents/${kind}`, body),
  categories: resource('/api/categories'),
  projects: {
    ...resource('/api/projects'),
    /** Refresh integration metadata of all referencing tasks → { synced, failed: [{task, error}] } */
    sync: (id) => request('POST', `/api/projects/${id}/sync`),
  },
  tasks: {
    ...resource('/api/tasks'),
    /** Refresh one task's integration metadata → task */
    sync: (id) => request('POST', `/api/tasks/${id}/sync`),
  },
  integrations: () => cachedGet('/api/integrations'),
  entries: resource('/api/entries'),
  timer: {
    get: () => synced('GET', '/api/timer'),
    start: (taskId, note) => synced('POST', '/api/timer/start', { task_id: taskId, note: note || '' }),
    // An empty note keeps the note stored on the running timer.
    stop: (note) => synced('POST', '/api/timer/stop', { note: note || '' }),
    setNote: (note) => synced('PATCH', '/api/timer', { note }),
  },
  search: (q, params) => request('GET', '/api/search' + query({ q, ...params })),
  importCSV: (text) => request('POST', '/api/import', text),
  exportURL: (params) => '/api/export' + query({ ...params, tz: timeZone }),
}
