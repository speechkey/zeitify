import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import Projects from './screens/Projects'
import Entries from './screens/Entries'
import Analytics from './screens/Analytics'
import Customers from './screens/Customers'
import Modal from './components/Modal'
import CommandPalette from './components/CommandPalette'
import SyncStatus from './components/SyncStatus'
import { init as initOffline, onDataChanged } from './offline/sync'
import { SHORTCUTS, useHotkeys } from './hotkeys'
import { Clock, Folder, Group, KeyCommand, Search, Square, StatsReport } from './icons'
import { DEFAULT_FILTER, filterQuery, isFiltered, isId, parseFilter, screenHash } from './filterUrl'
import { dayKey, fmtClock, useNow } from './utils'
import { isMac } from './palette'

const SCREENS = [
  ['customers', 'Customers', Group],
  ['projects', 'Projects', Folder],
  ['entries', 'Time entries', Clock],
  ['analytics', 'Analytics', StatsReport],
]

function ShortcutHelp({ onClose }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} wide>
      <div className="shortcut-help">
        {SHORTCUTS.map(([group, rows]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {rows.map(([keys, label]) => (
                <div key={keys + label}>
                  <dt>
                    {keys.split(' / ').map((k, i) => (
                      <span key={k}>
                        {i > 0 && <span className="muted"> / </span>}
                        {k.split(' ').map((part, j) => (
                          <kbd key={j}>{part}</kbd>
                        ))}
                      </span>
                    ))}
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}

/**
 * Deep links: "#<screen>?<params>".
 *   #customers?customer=3                         expand and select that customer
 *   #projects?task=9 | ?project=4 | ?category=2   expand and select that item
 *   #entries?entry=123                            select that entry (shows its day)
 *   #entries?view=calendar|list                   switch the entries view (combines with the others)
 *   #entries|#analytics?preset=week&from=YYYY-MM-DD&to=YYYY-MM-DD&project=4,7&task=9   set the filters
 * On entries and analytics the URL always holds the whole filter (filterUrl.js), so back and
 * forward step through the filters. The parameters that only select something (customer, project,
 * category, entry, view) are removed once applied.
 */
function parseHash() {
  const [name, query = ''] = location.hash.slice(1).split('?')
  return { screen: SCREENS.some(([s]) => s === name) ? name : null, params: new URLSearchParams(query) }
}

function TimerBar({ timer, onStop, onNote }) {
  const now = useNow(1000)
  const [note, setNote] = useState(timer.note || '')
  // Follow the server's note when it changes (another timer, a note set from Raycast, …).
  useEffect(() => setNote(timer.note || ''), [timer.note, timer.started_at])
  if (!timer.running) return null
  const save = () => {
    if (note.trim() !== (timer.note || '')) onNote(note.trim())
  }
  return (
    <div className="timer-bar">
      <span className="dot pulse" style={{ background: timer.project_color }} />
      <span className="timer-label">
        <strong>{timer.project_name}</strong> · {timer.task_name}
      </span>
      <input
        className="timer-note"
        aria-label="Note for the running timer"
        placeholder="Add a note…"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setNote(timer.note || '')
            e.currentTarget.blur()
          }
        }}
      />
      <span className="clock">{fmtClock(now - timer.started_at)}</span>
      <button className="small stop-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => onStop(note.trim())}>
        <Square fill="currentColor" />
        Stop
      </button>
    </div>
  )
}

export default function App() {
  const [initialLink] = useState(parseHash)
  const [screen, setScreen] = useState(initialLink.screen || 'projects')
  const [focus, setFocus] = useState(null) // deep-link target for the current screen, e.g. { task: 9 }
  const [filter, setFilterState] = useState(() => (isFiltered(initialLink.screen) ? parseFilter(initialLink.params) : DEFAULT_FILTER))
  const [timer, setTimer] = useState({ running: false })
  const [version, setVersion] = useState(0)
  const [toast, setToast] = useState(null)
  const [help, setHelp] = useState(false)
  const [palette, setPalette] = useState(false)
  const fileRef = useRef(null)

  const refresh = useCallback(() => setVersion((v) => v + 1), [])
  const notify = useCallback((text, kind = 'info') => {
    setToast({ text, kind })
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 6000)
  }, [])

  // The timer is loaded on start, and again when data changed underneath (offline changes
  // uploaded, another tab).
  useEffect(() => {
    api.timer.get().then(setTimer).catch(() => {})
  }, [version])

  // Offline mode: local copy, outbox and uploads (offline/sync.js); screens reload when the
  // data changes underneath them.
  useEffect(() => {
    initOffline()
    return onDataChanged(refresh)
  }, [refresh])

  // Where the app is, readable right away: handlers can fire again before the next render.
  const place = useRef({ screen, filter })

  // Shows a screen with a filter and puts both into the URL, as a new step in the browser
  // history (or, with `replace`, in place of the current one).
  const show = useCallback((target, nextFilter, { replace = false } = {}) => {
    const hash = screenHash(target, nextFilter)
    if (location.hash !== hash) history[replace ? 'replaceState' : 'pushState'](null, '', hash)
    // The same filter stays the same object, so nothing reloads and the selection is kept.
    if (filterQuery(nextFilter) === filterQuery(place.current.filter)) nextFilter = place.current.filter
    place.current = { screen: target, filter: nextFilter }
    setScreen(target)
    setFilterState(nextFilter)
  }, [])
  const setFilter = useCallback((next) => show(place.current.screen, next), [show])
  const goTo = useCallback((target) => show(target, place.current.filter), [show])

  const applyLink = useCallback(
    async ({ screen: target, params }) => {
      if (!target) return
      if (!isFiltered(target)) {
        for (const kind of target === 'customers' ? ['customer'] : ['task', 'project', 'category']) {
          if (!isId(params.get(kind))) continue
          setFocus({ screen: target, [kind]: Number(params.get(kind)) })
          break
        }
        return show(target, place.current.filter, { replace: true })
      }
      if (target === 'entries' && isId(params.get('entry'))) {
        const link = location.hash
        place.current = { ...place.current, screen: target }
        setScreen(target)
        try {
          // Show the entry's day so it is in the list, then select it.
          const entry = await api.entries.get(params.get('entry'))
          if (location.hash !== link) return // moved on meanwhile
          const day = dayKey(entry.start)
          show(target, { ...DEFAULT_FILTER, preset: 'custom', from: day, to: day }, { replace: true })
          setFocus({ screen: target, entry: entry.id, view: params.get('view') })
        } catch (err) {
          notify(`Time entry ${params.get('entry')}: ${err.message}`, 'error')
          if (location.hash === link) show(target, place.current.filter, { replace: true })
        }
        return
      }
      if (target === 'entries' && params.has('view')) setFocus({ screen: target, view: params.get('view') })
      show(target, parseFilter(params), { replace: true })
    },
    [notify, show]
  )

  // Apply the URL the page was opened with, then follow it: back/forward, links, edited URLs.
  // (show() itself changes the URL without a hashchange event.)
  useEffect(() => {
    if (initialLink.screen) applyLink(initialLink)
    else show(place.current.screen, place.current.filter, { replace: true })
    const onHash = () => applyLink(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [applyLink, initialLink, show])

  const focusFor = (name) => (focus?.screen === name ? focus : null)
  const focusDone = useCallback(() => setFocus(null), [])

  const startTimer = async (taskId, note) => {
    try {
      setTimer(await api.timer.start(taskId, note))
      refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  // `note` replaces the running timer's note; without one the stored note is used.
  const stopTimer = async (note) => {
    try {
      await api.timer.stop(typeof note === 'string' ? note : '')
      setTimer({ running: false })
      refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  // ← / →: the previous / next screen, wrapping around.
  const switchScreen = (delta) => {
    const i = SCREENS.findIndex(([id]) => id === place.current.screen)
    goTo(SCREENS[(i + delta + SCREENS.length) % SCREENS.length][0])
  }

  // Global shortcuts; screens bind list keys with a higher priority (and may override "s").
  // Labelled ones are also actions in the command palette.
  useHotkeys(
    {
      'Mod+p': () => setPalette(true),
      'g c': { run: () => goTo('customers'), label: 'Go to Customers' },
      'g p': { run: () => goTo('projects'), label: 'Go to Projects' },
      'g e': { run: () => goTo('entries'), label: 'Go to Time entries' },
      'g a': { run: () => goTo('analytics'), label: 'Go to Analytics' },
      ArrowLeft: { run: () => switchScreen(-1), label: 'Previous screen' },
      ArrowRight: { run: () => switchScreen(1), label: 'Next screen' },
      '?': { run: () => setHelp(true), label: 'Show keyboard shortcuts' },
      s: { run: () => timer.running && stopTimer(), label: 'Stop the timer', detail: timer.task_name, enabled: timer.running },
      '@import': { run: () => fileRef.current.click(), label: 'Import CSV' },
    },
    0
  )

  const setTimerNote = async (note) => {
    try {
      setTimer(await api.timer.setNote(note))
    } catch (err) {
      // The timer may have been stopped meanwhile (e.g. Stop clicked right after typing).
      if (!/no timer is running/.test(err.message)) notify(err.message, 'error')
    }
  }

  const importFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const r = await api.importCSV(await file.text())
      const parts = [`Imported ${r.imported} entries`]
      if (r.skipped) parts.push(`${r.skipped} duplicates skipped`)
      if (r.projects_created) parts.push(`${r.projects_created} new projects`)
      if (r.tasks_created) parts.push(`${r.tasks_created} new tasks`)
      if (r.references_inferred) parts.push(`${r.references_inferred} issue keys taken from task names (Refresh to fetch their data)`)
      if (r.errors.length) parts.push(`${r.errors.length} rows failed (${r.errors.slice(0, 3).join('; ')})`)
      notify(parts.join(', '), r.errors.length ? 'error' : 'info')
      refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  const props = { version, refresh, notify, filter, setFilter }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">Zeitify</div>
        <nav>
          {SCREENS.map(([id, label, Icon]) => (
            <button key={id} className={`tab ${screen === id ? 'active' : ''}`} onClick={() => goTo(id)}>
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        <SyncStatus />
        <button
          className="small ghost icon-only"
          title={`Search actions (${isMac() ? '⌘P' : 'Ctrl+P'})`}
          aria-label="Search actions"
          onClick={() => setPalette(true)}
        >
          <Search />
        </button>
        <button className="small ghost icon-only" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" onClick={() => setHelp(true)}>
          <KeyCommand />
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={importFile} />
      </header>

      <TimerBar timer={timer} onStop={stopTimer} onNote={setTimerNote} />

      <main>
        {screen === 'customers' && <Customers {...props} focus={focusFor('customers')} onFocusDone={focusDone} />}
        {screen === 'projects' && (
          <Projects {...props} timer={timer} onStart={startTimer} onStop={stopTimer} focus={focusFor('projects')} onFocusDone={focusDone} />
        )}
        {screen === 'entries' && (
          <Entries {...props} timer={timer} onStart={startTimer} onStop={stopTimer} focus={focusFor('entries')} onFocusDone={focusDone} />
        )}
        {screen === 'analytics' && <Analytics {...props} />}
      </main>

      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </div>
  )
}
