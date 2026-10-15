export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

async function request(method, path, body) {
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
  const res = await fetch(path, opts)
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

function resource(base) {
  return {
    list: (params) => request('GET', base + query(params)),
    get: (id) => request('GET', `${base}/${id}`),
    create: (body) => request('POST', base, body),
    update: (id, body) => request('PUT', `${base}/${id}`, body),
    remove: (id) => request('DELETE', `${base}/${id}`),
  }
}

/** POST returning HTML (rendered documents); errors come back as JSON like everywhere else. */
async function requestHTML(path, body) {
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
    defaultTemplates: () => request('GET', '/api/customers/default-templates'),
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
  integrations: () => request('GET', '/api/integrations'),
  entries: resource('/api/entries'),
  timer: {
    get: () => request('GET', '/api/timer'),
    start: (taskId, note) => request('POST', '/api/timer/start', { task_id: taskId, note: note || '' }),
    // An empty note keeps the note stored on the running timer.
    stop: (note) => request('POST', '/api/timer/stop', { note: note || '' }),
    setNote: (note) => request('PATCH', '/api/timer', { note }),
  },
  search: (q, params) => request('GET', '/api/search' + query({ q, ...params })),
  importCSV: (text) => request('POST', '/api/import', text),
  exportURL: (params) => '/api/export' + query({ ...params, tz: timeZone }),
}
