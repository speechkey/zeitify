import { useEffect, useRef } from 'react'

/*
 * Gmail-style keyboard shortcuts.
 *
 * Components register bindings with useHotkeys({ key: handler }). Keys are KeyboardEvent.key
 * values ('j', '?', '#', 'Enter', 'Escape') or two-key sequences separated by a space ('g p').
 * Shift is part of the key itself ('?', '#', 'E'), except for 'Shift+Enter'. 'Mod+a' means ⌘A on
 * macOS and Ctrl+A elsewhere; only bound Mod keys are captured, others keep their browser action.
 *
 * Shortcuts are ignored while typing in a form field, while a dialog is open (dialogs handle
 * Escape and Ctrl/Cmd+Enter themselves), and when Ctrl, Cmd or Alt is held.
 * When several components bind the same key, the one with the higher priority wins
 * (screens use 1, the app shell 0).
 */

const SEQUENCE_TIMEOUT = 1200
const registry = new Set()
let pending = null
let pendingTimer = null

// Inputs that take no typing: shortcuts keep working while they have focus (e.g. after
// clicking a row checkbox, like in Gmail).
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'range', 'file'])

function isTyping(el) {
  if (!el || el === document.body) return false
  const tag = el.tagName
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has((el.type || 'text').toLowerCase())
  return tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

function bindings() {
  const merged = {}
  for (const entry of [...registry].sort((a, b) => a.priority - b.priority)) {
    Object.assign(merged, entry.ref.current)
  }
  return merged
}

function clearPending() {
  pending = null
  clearTimeout(pendingTimer)
}

function onKeyDown(e) {
  if (e.defaultPrevented || e.altKey || e.isComposing) return
  if (isTyping(e.target) || document.querySelector('[aria-modal="true"]')) return
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return

  if (e.ctrlKey || e.metaKey) {
    const handler = bindings()[`Mod+${e.key.toLowerCase()}`]
    if (handler) {
      e.preventDefault() // e.g. no page-wide text selection for ⌘A
      clearPending()
      handler(e)
    }
    return
  }

  const key = e.key === 'Enter' && e.shiftKey ? 'Shift+Enter' : e.key
  const all = bindings()
  const combo = pending ? `${pending} ${key}` : key
  clearPending()

  if (all[combo]) {
    e.preventDefault()
    all[combo](e)
    return
  }
  // Start of a sequence such as "g p".
  if (Object.keys(all).some((k) => k.startsWith(`${key} `))) {
    e.preventDefault()
    pending = key
    pendingTimer = setTimeout(clearPending, SEQUENCE_TIMEOUT)
  }
}

export function useHotkeys(map, priority = 1) {
  const ref = useRef(map)
  ref.current = map
  useEffect(() => {
    const entry = { ref, priority }
    if (registry.size === 0) window.addEventListener('keydown', onKeyDown)
    registry.add(entry)
    return () => {
      registry.delete(entry)
      if (registry.size === 0) window.removeEventListener('keydown', onKeyDown)
    }
  }, [priority])
}

/** Moves a selection through `keys` (j/k). Returns the new key. */
export function step(keys, current, delta) {
  if (keys.length === 0) return null
  const i = keys.indexOf(current)
  if (i === -1) return delta > 0 ? keys[0] : keys[keys.length - 1]
  return keys[Math.max(0, Math.min(keys.length - 1, i + delta))]
}

/** Keeps the selected row visible. */
export function useScrollIntoView(selected) {
  useEffect(() => {
    if (!selected) return
    document.querySelector(`[data-hk="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])
}

/** Shown in the help dialog (?). */
export const SHORTCUTS = [
  ['Navigation', [
    ['g p', 'Go to Projects'],
    ['g e', 'Go to Time entries'],
    ['g a', 'Go to Analytics'],
    ['?', 'Show these shortcuts'],
  ]],
  ['Lists', [
    ['j / k, ↓ / ↑', 'Next / previous item'],
    ['o / Enter', 'Expand or collapse the selected category or project'],
    ['e', 'Edit the selected item (or double-click it)'],
    ['Esc', 'Clear the cursor'],
  ]],
  ['Actions', [
    ['c', 'Projects: new task in the selected project (on a category: new project) · Time entries: new entry'],
    ['d', 'Duplicate the selected time entry (opens a prefilled dialog)'],
    ['s', 'Start or stop the timer on the selection (or stop the running timer)'],
    ['y', 'Archive or unarchive the selection'],
    ['#', 'Delete the selected time entry'],
  ]],
  ['Time entries', [
    ['v', 'Switch between list and calendar'],
    ['Click', 'Move the cursor to an entry'],
    ['⌘-click / Ctrl-click', 'Select or unselect an entry for a timesheet or invoice (on a day header: the whole day)'],
    ['⌘A / Ctrl+A', 'Select all shown entries'],
    ['x', 'Select or unselect the entry under the cursor'],
    ['* a / * n', 'Select all / clear the selection'],
    ['Esc', 'Clear the selection (again: clear the cursor)'],
    ['⌘-drag / Ctrl-drag', 'Calendar: move an entry'],
    ['Drag an edge', 'Calendar: resize an entry (asks before changing the duration)'],
    ['Esc', 'Calendar: cancel a drag'],
  ]],
  ['Dialogs', [
    ['Ctrl+Enter / ⌘+Enter', 'Save'],
    ['Esc', 'Close'],
  ]],
]
