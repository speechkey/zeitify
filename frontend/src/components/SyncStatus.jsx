import { useEffect, useState, useSyncExternalStore } from 'react'
import { CloudSync, CloudXmark, WarningTriangle } from '../icons'
import { droppedWith, getState, queued, reconnect, resolve, subscribe } from '../offline/sync'
import { differences } from '../offline/local'
import { fmtHM, fromUnix, toDateInput, toTimeInput } from '../utils'
import Modal from './Modal'

export const useSyncState = () => useSyncExternalStore(subscribe, getState)

const when = (unix) => `${toDateInput(fromUnix(unix)).split('-').reverse().join('.')} ${toTimeInput(fromUnix(unix))}`

// A field of a queued change or server record, readable.
function show(field, value) {
  if (value === null || value === undefined || value === '') return '—'
  if (['start', 'end', 'at', 'started_at'].includes(field)) return when(value)
  if (field === 'duration' || field === 'planned_minutes') return fmtHM(value)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return String(value)
}
const fieldName = (f) => f.replace(/_id$/, '').replace(/_/g, ' ')

function TimerState({ timer }) {
  if (!timer?.running) return <>no timer running</>
  return (
    <>
      timer on <strong>{timer.task_name}</strong> since {when(timer.started_at)}
    </>
  )
}

const EXPLAIN = {
  changed: {
    update: 'Changed on the server (another tab, device or Raycast) after you edited it here.',
    delete: 'Changed on the server after you deleted it here.',
    create: 'Refused by the server.',
    start: 'The timer was started or stopped elsewhere meanwhile.',
    stop: 'The timer was stopped or replaced elsewhere meanwhile.',
    note: 'The timer was started or stopped elsewhere meanwhile.',
  },
  deleted: 'Deleted on the server after you edited it here.',
  rejected: 'The server refused this change.',
  missing: 'It belongs to a record that was not uploaded.',
}

const MINE = {
  update: 'Keep mine (overwrite the server)',
  delete: 'Delete it anyway',
  start: 'Keep mine (start anyway)',
  stop: 'Keep mine',
  note: 'Keep mine',
}

function Conflict({ op, onDone }) {
  const [dropped, setDropped] = useState([])
  const [busy, setBusy] = useState(false)
  const { type, error, current } = op.conflict
  useEffect(() => {
    droppedWith(op).then(setDropped)
  }, [op])
  const decide = async (choice) => {
    setBusy(true)
    try {
      await resolve(op, choice)
    } finally {
      setBusy(false)
      onDone()
    }
  }
  const fields = type === 'changed' && op.kind !== 'timer' && op.body ? differences(op.body, current) : []
  const explanation = type === 'changed' ? EXPLAIN.changed[op.action] : EXPLAIN[type]
  const canKeepMine = type === 'changed' || (type === 'deleted' && op.action === 'update')

  return (
    <div className="sync-conflict" role="group" aria-label="Conflict">
      <div className="sync-conflict-head">
        <WarningTriangle />
        <strong>{op.label}</strong>
      </div>
      <p>
        {explanation}
        {type !== 'changed' && error && <span className="muted"> ({error})</span>}
      </p>
      {op.kind === 'timer' && type === 'changed' && (
        <p className="muted">
          On the server: <TimerState timer={current} />. Here: {op.action === 'stop' ? `stopped at ${when(op.body.at)}` : op.action === 'start' ? `started at ${when(op.body.at)}` : `note "${op.body.note}"`}.
        </p>
      )}
      {fields.length > 0 && (
        <table className="sync-diff">
          <thead>
            <tr>
              <th />
              <th>Yours</th>
              <th>Server</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f}>
                <th>{fieldName(f)}</th>
                <td>{show(f, op.body[f])}</td>
                <td>{show(f, current[f])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {type === 'changed' && op.action === 'update' && fields.length === 0 && <p className="muted">Your values and the server's differ in fields not shown here.</p>}
      <div className="sync-actions">
        {canKeepMine ? (
          <button className="small primary" disabled={busy} onClick={() => decide('mine')}>
            {type === 'deleted' ? 'Keep mine (create it again)' : MINE[op.action] || 'Keep mine'}
          </button>
        ) : (
          <button className="small" disabled={busy} onClick={() => decide('mine')}>
            Try again
          </button>
        )}
        <button className="small" disabled={busy} onClick={() => decide('server')}>
          {canKeepMine ? "Keep the server's" : 'Discard my change'}
        </button>
      </div>
      {dropped.length > 0 && (
        <p className="muted small-text">
          Discarding also drops {dropped.length} later change{dropped.length === 1 ? '' : 's'} that use{dropped.length === 1 ? 's' : ''} it.
        </p>
      )}
    </div>
  )
}

/** The list of changes waiting for the server, with the conflict to decide (if any). */
function SyncDialog({ onClose }) {
  const sync = useSyncState()
  const [ops, setOps] = useState([])
  useEffect(() => {
    queued().then(setOps)
  }, [sync])

  return (
    <Modal title="Offline changes" onClose={onClose} wide>
      <p className="muted">
        {sync.online
          ? sync.syncing
            ? 'Uploading your changes…'
            : ops.length
              ? 'The server is reachable; the upload continues once the conflict below is decided.'
              : 'Everything is uploaded.'
          : 'The server is not reachable. You can keep working: changes are saved in this browser and uploaded in order when the server is back.'}
        {sync.error && <span className="sync-error"> {sync.error}</span>}
      </p>
      {sync.conflict && <Conflict op={sync.conflict} onDone={() => queued().then(setOps)} />}
      {ops.length > 0 && (
        <ol className="sync-list">
          {ops.map((op) => (
            <li key={op.seq} className={op.conflict ? 'has-conflict' : ''}>
              <span>{op.label}</span>
              <span className="muted">{new Date(op.created).toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
      {!sync.online && (
        <div className="sync-actions">
          <button className="small" onClick={reconnect}>
            Try to connect now
          </button>
        </div>
      )}
    </Modal>
  )
}

/**
 * Header badge: shown while offline, uploading, or when a change needs a decision. Opens the
 * list of waiting changes.
 */
export default function SyncStatus() {
  const sync = useSyncState()
  const [open, setOpen] = useState(false)
  // Conflicts ask for attention: the dialog opens by itself once per conflict.
  useEffect(() => {
    if (sync.conflict) setOpen(true)
  }, [sync.conflict?.seq])

  let badge = null
  if (sync.conflict) badge = { cls: 'conflict', Icon: WarningTriangle, text: 'Decide a conflict' }
  else if (!sync.online) badge = { cls: 'offline', Icon: CloudXmark, text: sync.pending ? `Offline · ${sync.pending} waiting` : 'Offline' }
  else if (sync.syncing || sync.pending) badge = { cls: 'syncing', Icon: CloudSync, text: `Uploading · ${sync.pending}` }
  else if (sync.error) badge = { cls: 'conflict', Icon: WarningTriangle, text: 'Upload problem' }

  return (
    <>
      {badge && (
        <button className={`small sync-badge ${badge.cls}`} onClick={() => setOpen(true)} title="Changes made while the server was not reachable">
          <badge.Icon />
          <span>{badge.text}</span>
        </button>
      )}
      {open && <SyncDialog onClose={() => setOpen(false)} />}
    </>
  )
}
