import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import Filters from '../components/Filters'
import { Calendar, Download, List, Plus } from '../icons'
import { useConfirm } from '../components/Confirm'
import { EntryForm } from '../components/forms'
import EntryCalendar from '../components/entries/EntryCalendar'
import EntryList from '../components/entries/EntryList'
import InvoiceDialog from '../components/entries/InvoiceDialog'
import SelectionBar from '../components/entries/SelectionBar'
import { openDocument, saveInvoiceSettings } from '../components/entries/documents'
import { step, useHotkeys, useScrollIntoView } from '../hotkeys'
import { useSyncState } from '../components/SyncStatus'
import { isNone } from '../projectFilter'
import { dayKey, daysToShow, filterParams, fmtHM, fromUnix, toTimeInput } from '../utils'

export const VIEWS = ['list', 'calendar']
const VIEW_KEY = 'zeitify.entriesView'

function loadView() {
  try {
    const v = localStorage.getItem(VIEW_KEY)
    return VIEWS.includes(v) ? v : 'list'
  } catch {
    return 'list'
  }
}

function saveView(view) {
  try {
    localStorage.setItem(VIEW_KEY, view)
  } catch {
    // Not persisted; the view still switches for this visit.
  }
}

/**
 * Time entries screen. Owns the data (entries of the filter), the cursor (j/k, arrows, click), the
 * entries selected for timesheets and invoices (⌘/Ctrl-click, ⌘/Ctrl+A, x), dialogs, hotkeys and saving;
 * the two views are presentational:
 *   list:     EntryList, day groups with one row per entry
 *   calendar: EntryCalendar, days as columns with 30-minute rows; drag to move or resize
 */
export default function Entries({ filter, setFilter, version, refresh, notify, timer, onStart, onStop, focus, onFocusDone }) {
  const [entries, setEntries] = useState([])
  const [loadedFor, setLoadedFor] = useState(null) // the filter the current list was loaded for
  const [modal, setModal] = useState(null)
  const [selected, setSelected] = useState(null) // entry id under the cursor (j/k, click)
  const [checked, setChecked] = useState(() => new Set()) // entry ids marked for documents
  const [view, setViewState] = useState(loadView)
  const confirm = useConfirm()
  const { online } = useSyncState()

  const setView = (next) => {
    setViewState(next)
    saveView(next)
  }

  // A new timespan or project filter starts a new selection.
  useEffect(() => setChecked(new Set()), [filter])

  useEffect(() => {
    let stale = false // an answer for an older filter (fast back/forward) is dropped
    api.entries
      .list(filterParams(filter))
      .then((list) => {
        if (stale) return
        setEntries(list)
        setLoadedFor(filter)
      })
      .catch((err) => !stale && notify(err.message, 'error'))
    return () => {
      stale = true
    }
  }, [filter, version, notify])

  // Deep links: #entries?view=calendar switches the view; #entries?entry=123 (App switches the
  // filter to the entry's day) selects the entry once that list is loaded, without opening it.
  useEffect(() => {
    if (!focus) return
    if (VIEWS.includes(focus.view)) setView(focus.view)
    if (!focus.entry) return onFocusDone()
    if (loadedFor !== filter) return
    onFocusDone()
    const entry = entries.find((e) => e.id === focus.entry)
    if (!entry) return notify(`Time entry ${focus.entry} not found`, 'error')
    setSelected(entry.id)
  }, [focus, loadedFor, filter, entries, notify, onFocusDone])

  // List view: day groups, newest day first, entries in time order within a day.
  const listDays = useMemo(() => {
    const m = new Map()
    for (const e of entries) {
      const k = dayKey(e.start)
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(e)
    }
    return [...m.entries()].map(([key, list]) => {
      list.sort((a, b) => a.start - b.start || a.id - b.id)
      const slots = list.filter((e) => e.tracking_mode !== 'cluster')
      return {
        key,
        list,
        total: list.reduce((s, e) => s + e.duration, 0),
        range: slots.length ? [Math.min(...slots.map((e) => e.start)), Math.max(...slots.map((e) => e.end))] : null,
      }
    })
  }, [entries])

  // Calendar view: every day of the filter's timespan, the same entries as the list (it scrolls
  // sideways; open-ended timespans span the data).
  const shownDays = useMemo(() => daysToShow(filter, new Set(entries.map((e) => dayKey(e.start))), Infinity), [filter, entries])

  const total = entries.reduce((s, e) => s + e.duration, 0)

  // Keyboard navigation follows the on-screen order of the current view.
  const ordered = useMemo(() => {
    if (view === 'list') return listDays.flatMap((d) => d.list)
    const visible = new Set(shownDays)
    return entries.filter((e) => visible.has(dayKey(e.start))).sort((a, b) => a.start - b.start || a.id - b.id)
  }, [view, listDays, entries, shownDays])
  const current = ordered.find((e) => e.id === selected) || null
  useScrollIntoView(selected ? `e:${selected}` : null)

  // A freshly loaded list (screen opened, filter changed) puts the cursor on its first entry,
  // unless the cursor is already on a shown entry or a deep link is about to select one.
  useEffect(() => {
    if (loadedFor === null || focus?.entry) return
    setSelected((sel) => (ordered.some((e) => e.id === sel) ? sel : (ordered[0]?.id ?? null)))
  }, [loadedFor]) // only when a list arrives, not on every cursor move

  // Checked entries that still exist (deleted ones drop out after a reload).
  const checkedEntries = useMemo(() => entries.filter((e) => checked.has(e.id)).sort((a, b) => a.start - b.start), [entries, checked])
  const checkedIds = useMemo(() => new Set(checkedEntries.map((e) => e.id)), [checkedEntries])
  const check = (ids, on) =>
    setChecked((prev) => {
      const next = new Set(prev)
      for (const id of ids) on ? next.add(id) : next.delete(id)
      return next
    })

  const documentProblem = () => {
    const customers = new Set(checkedEntries.map((e) => e.customer_id))
    if (checkedEntries.length === 0) return 'Select time entries first (⌘/Ctrl-click them, ⌘/Ctrl+A or x).'
    if (customers.has(null) || customers.has(undefined)) return 'Some selected entries belong to projects without a customer.'
    if (customers.size > 1) return 'The selected entries belong to several customers.'
    return null
  }

  const makeDocument = async (kind, invoice, options) => {
    try {
      await openDocument(
        kind,
        checkedEntries.map((e) => e.id),
        invoice,
        options
      )
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  // `pdf` opens the print dialog right away (Save as PDF), like invoices.
  const timesheet = (pdf = false) => {
    const problem = documentProblem()
    if (problem) return notify(problem, 'error')
    makeDocument('timesheet', undefined, { pdf })
  }

  const invoice = () => {
    const problem = documentProblem()
    if (problem) return notify(problem, 'error')
    setModal({ invoice: true })
  }

  const createInvoice = (details) => {
    saveInvoiceSettings({
      taxRate: details.tax_rate,
      paymentDays: Math.round((new Date(details.due_date) - new Date(details.date)) / 86_400_000),
    })
    setModal(null)
    makeDocument('invoice', details)
  }

  const noEntries = isNone(filter.projectIds) ? 'No projects are checked in the project filter.' : 'No time entries in this timespan.'

  // With exactly one project (or a task) filtered, new entries default to it; `start` (unix
  // seconds: a double-click in the calendar, or the end of the entry under the cursor for `c`)
  // presets the date and time.
  const newEntry = (start) => {
    const taskEntry = filter.taskId && entries.find((e) => e.task_id === filter.taskId)
    const project_id = taskEntry ? taskEntry.project_id : filter.projectIds.length === 1 ? filter.projectIds[0] || '' : ''
    setModal({ defaults: { project_id, task_id: taskEntry ? taskEntry.task_id : '', start } })
  }

  // Deletes the checked entries, or without any the one under the cursor (after asking).
  const remove = async () => {
    const list = checkedEntries.length ? checkedEntries : current ? [current] : []
    if (list.length === 0) return
    const [one] = list
    const ok = await confirm(
      list.length === 1
        ? {
            title: 'Delete this time entry?',
            message: `${one.task_name} · ${one.project_name} · ${fmtHM(one.duration)}. This cannot be undone.`,
          }
        : {
            title: `Delete ${list.length} time entries?`,
            message: `The selected entries, ${fmtHM(list.reduce((s, e) => s + e.duration, 0))} in total. This cannot be undone.`,
            confirmLabel: `Delete ${list.length}`,
          }
    )
    if (!ok) return
    // The cursor moves to the next entry that stays (or the previous one).
    const gone = new Set(list.map((e) => e.id))
    if (gone.has(selected)) {
      const ids = ordered.map((e) => e.id)
      const i = ids.indexOf(selected)
      setSelected(ids.slice(i + 1).find((id) => !gone.has(id)) ?? ids.slice(0, i).reverse().find((id) => !gone.has(id)) ?? null)
    }
    try {
      for (const e of list) await api.entries.remove(e.id)
      notify(list.length === 1 ? 'Time entry deleted' : `${list.length} time entries deleted`)
    } catch (err) {
      notify(err.message, 'error')
    }
    setChecked((prev) => new Set([...prev].filter((id) => !gone.has(id))))
    refresh()
  }

  // Calendar drag/resize: show the new times right away, then save; on failure reload.
  // A resize changes the duration, so it asks first; cancelling puts the entry back.
  const reschedule = async (entry, times) => {
    setEntries((list) => list.map((e) => (e.id === entry.id ? { ...e, ...times } : e)))
    setSelected(entry.id)
    if (times.duration !== entry.duration) {
      const clock = (unix) => toTimeInput(fromUnix(unix))
      const ok = await confirm({
        title: 'Change the duration?',
        message: `${entry.task_name}: ${clock(times.start)}–${clock(times.end)}, duration ${fmtHM(entry.duration)} → ${fmtHM(times.duration)}.`,
        confirmLabel: 'Change',
        danger: false,
      })
      if (!ok) {
        setEntries((list) => list.map((e) => (e.id === entry.id ? entry : e)))
        return
      }
    }
    try {
      await api.entries.update(entry.id, { task_id: entry.task_id, note: entry.note, ...times })
      const clock = (unix) => toTimeInput(fromUnix(unix))
      notify(`${entry.task_name}: ${clock(times.start)}–${clock(times.end)} · ${fmtHM(times.duration)}`)
    } catch (err) {
      notify(err.message, 'error')
    }
    refresh()
  }

  const next = () => setSelected(step(ordered.map((e) => e.id), selected, 1))
  const prev = () => setSelected(step(ordered.map((e) => e.id), selected, -1))
  const selectAll = { run: () => check(ordered.map((e) => e.id), true), label: 'Select all shown entries', enabled: ordered.length > 0 }
  const startStop = () => {
    if (current) {
      if (timer.running && timer.task_id === current.task_id) onStop()
      else onStart(current.task_id)
    } else if (timer.running) onStop()
  }
  const stopsTimer = current ? timer.running && timer.task_id === current.task_id : timer.running
  const name = current && `${current.task_name} · ${fmtHM(current.duration)}`
  const documents = checkedEntries.length > 0 && `${checkedEntries.length} selected`
  const deleteBinding = {
    run: remove,
    label: checkedEntries.length > 1 ? 'Delete the selected time entries' : 'Delete time entry',
    detail: documents || name,
    enabled: checkedEntries.length > 0 || Boolean(current),
  }

  // Labelled bindings are also actions in the command palette (⌘P).
  useHotkeys({
    j: next,
    k: prev,
    ArrowDown: next,
    ArrowUp: prev,
    // Selecting never opens a dialog; editing is explicit.
    e: { run: () => current && setModal({ item: current }), label: 'Edit time entry', detail: name, enabled: Boolean(current) },
    // Esc clears the document selection first, then the cursor.
    Escape: () => (checkedIds.size > 0 ? setChecked(new Set()) : setSelected(null)),
    c: {
      run: () => newEntry(current?.end),
      label: current ? 'New time entry after this one' : 'New time entry',
      detail: current && `${current.task_name}, from ${toTimeInput(fromUnix(current.end))}`,
    },
    p: {
      run: () => current && (location.hash = `projects?task=${current.task_id}`),
      label: 'Show the task in Projects',
      detail: current?.task_name,
      enabled: Boolean(current),
    },
    d: { run: () => current && setModal({ copyOf: current }), label: 'Duplicate time entry', detail: name, enabled: Boolean(current) },
    // Delete (Backspace on Mac keyboards) and # delete the checked entries, or the one under the cursor.
    Delete: deleteBinding,
    Backspace: deleteBinding,
    '#': deleteBinding,
    v: { run: () => setView(view === 'list' ? 'calendar' : 'list'), label: view === 'list' ? 'Show calendar' : 'Show list' },
    // Selecting entries for documents: ⌘/Ctrl+A or * a all shown, x the one under the cursor,
    // * n none (⌘/Ctrl-clicks are handled by the views).
    'Mod+a': selectAll,
    x: {
      run: () => current && check([current.id], !checkedIds.has(current.id)),
      label: current && checkedIds.has(current.id) ? 'Unselect time entry' : 'Select time entry',
      detail: name,
      enabled: Boolean(current),
    },
    '* a': selectAll,
    '* n': { run: () => setChecked(new Set()), label: 'Clear the selection', detail: documents, enabled: checkedIds.size > 0 },
    s: {
      run: startStop,
      label: stopsTimer ? 'Stop the timer' : 'Start the timer',
      detail: current?.task_name ?? timer.task_name,
      enabled: Boolean(current) || timer.running,
    },
    '@timesheet': { run: () => timesheet(), label: 'Create timesheet', detail: documents, enabled: checkedEntries.length > 0 },
    '@timesheet-pdf': { run: () => timesheet(true), label: 'Create timesheet PDF', detail: documents, enabled: checkedEntries.length > 0 },
    '@invoice': { run: invoice, label: 'Create invoice', detail: documents, enabled: checkedEntries.length > 0 },
    '@export': { run: () => window.location.assign(api.exportURL(filterParams(filter))), label: 'Export CSV', detail: 'the shown timespan', enabled: online },
  })

  const viewProps = {
    selectedId: selected,
    onSelect: setSelected,
    onOpen: (e) => setModal({ item: e }),
    checkedIds,
    onCheck: check,
  }

  return (
    <div className="screen wide">
      <Filters
        filter={filter}
        setFilter={setFilter}
        version={version}
        entries={entries}
        center={
          <div className="segmented" role="group" aria-label="View">
            {VIEWS.map((v) => (
              <button key={v} className="small" aria-pressed={view === v} title="Switch view (v)" onClick={() => setView(v)}>
                {v === 'list' ? <List /> : <Calendar />}
                {v === 'list' ? 'List' : 'Calendar'}
              </button>
            ))}
          </div>
        }
      >
        {online ? (
          <a className="button small icon-only" href={api.exportURL(filterParams(filter))} title="Export CSV" aria-label="Export CSV">
            <Download />
          </a>
        ) : (
          <button className="small icon-only" disabled title="Export CSV needs the server" aria-label="Export CSV">
            <Download />
          </button>
        )}
        <button className="small primary icon-only" onClick={() => newEntry()} title="New time entry (c)" aria-label="New time entry">
          <Plus />
        </button>
      </Filters>

      <div className="page-head">
        <h1>Time entries</h1>
        <span className="muted">{entries.length} entr{entries.length === 1 ? 'y' : 'ies'}</span>
        <span className="spacer" />
        <span className="hm big">{fmtHM(total)}</span>
      </div>

      {checkedEntries.length > 0 && (
        <SelectionBar entries={checkedEntries} onTimesheet={() => timesheet()} onTimesheetPdf={() => timesheet(true)} onInvoice={invoice} onClear={() => setChecked(new Set())} />
      )}

      {view === 'list' ? (
        <>
          {listDays.length === 0 && <div className="empty">{noEntries}</div>}
          <EntryList days={listDays} {...viewProps} />
        </>
      ) : (
        <>
          {shownDays.length === 0 ? (
            <div className="empty">{noEntries}</div>
          ) : (
            <EntryCalendar days={shownDays} entries={entries} onReschedule={reschedule} onCreate={newEntry} {...viewProps} />
          )}
        </>
      )}

      {modal?.invoice && (
        <InvoiceDialog
          count={checkedEntries.length}
          customer={checkedEntries[0]?.customer_name}
          customerId={checkedEntries[0]?.customer_id}
          onSubmit={createInvoice}
          onClose={() => setModal(null)}
        />
      )}
      {modal && !modal.invoice && (
        <EntryForm item={modal.item} copyOf={modal.copyOf} defaults={modal.defaults} onSaved={refresh} onClose={() => setModal(null)} />
      )}
    </div>
  )
}
