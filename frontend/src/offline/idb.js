/*
 * A minimal promise wrapper around IndexedDB for the offline mode (offline/sync.js).
 * Stores: one per record kind (keyed by id), "outbox" (queued changes, in order) and "meta"
 * (the timer, id mappings and cached responses, by key).
 */
import { KINDS } from './local'

const NAME = 'zeitify'
const VERSION = 1

let opening = null

function open() {
  opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      for (const kind of KINDS) if (!db.objectStoreNames.contains(kind)) db.createObjectStore(kind, { keyPath: 'id' })
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('The local database is blocked by another Zeitify tab'))
  })
  opening.catch(() => (opening = null))
  return opening
}

const done = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

/**
 * Runs `fn(stores)` in one transaction over `names` and resolves with its result once the
 * transaction has committed, so a change counts as saved only when it is on disk.
 */
export async function tx(names, mode, fn) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const t = db.transaction(names, mode)
    const stores = Object.fromEntries(names.map((n) => [n, t.objectStore(n)]))
    let result
    Promise.resolve(fn(stores, done)).then(
      (r) => (result = r),
      (err) => {
        reject(err)
        try {
          t.abort()
        } catch {
          // already finished
        }
      }
    )
    t.oncomplete = () => resolve(result)
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error || new Error('transaction aborted'))
  })
}

export const getAll = (name) => tx([name], 'readonly', (s, d) => d(s[name].getAll()))
export const get = (name, key) => tx([name], 'readonly', (s, d) => d(s[name].get(key)))
export const put = (name, value, key) => tx([name], 'readwrite', (s, d) => d(key === undefined ? s[name].put(value) : s[name].put(value, key)))
export const count = (name) => tx([name], 'readonly', (s, d) => d(s[name].count()))
export const del = (name, key) => tx([name], 'readwrite', (s, d) => d(s[name].delete(key)))

/** Replaces all records of a store (a full list from the server). */
export const replaceAll = (name, records) =>
  tx([name], 'readwrite', (s) => {
    s[name].clear()
    for (const r of records) s[name].put(r)
  })

export const available = () => typeof indexedDB !== 'undefined'
