import { useEffect, useRef, useState } from 'react'
import { dragResult, sameTimes } from './calendarMath'

const DRAG_THRESHOLD_PX = 4 // below this a press is a click (select), not a drag

/**
 * Pointer drag for calendar entries: moving (also across day columns) and resizing either edge.
 *
 *   const { drag, begin } = useCalendarDrag({ pxPerMinute, columnsRef, onClick, onCommit })
 *   <div onPointerDown={(e) => begin(e, entry, 'move' | 'start' | 'end')} />
 *
 * `drag.preview` holds the entry's new { start, end, duration } while dragging, so the view can
 * draw it at its new place. On release `onCommit(entry, times)` is called if anything changed;
 * a press without movement calls `onClick(entry, pointerEvent)`. Escape cancels the drag.
 * Moving needs ⌘ (macOS) or Ctrl held on press (user decision), so a plain press can't shift an
 * entry by accident; it only clicks. Resizing an edge works without a modifier.
 */
export function useCalendarDrag({ pxPerMinute, columnsRef, onClick, onCommit }) {
  const [drag, setDrag] = useState(null)
  const dragRef = useRef(null)
  const callbacks = useRef({ onClick, onCommit })
  callbacks.current = { onClick, onCommit }

  // Index of the day column under the pointer, clamped to the first/last column.
  const columnAt = (clientX) => {
    const cols = (columnsRef.current || []).filter(Boolean)
    if (cols.length === 0) return 0
    const i = cols.findIndex((el) => {
      const r = el.getBoundingClientRect()
      return clientX >= r.left && clientX < r.right
    })
    if (i !== -1) return i
    return clientX < cols[0].getBoundingClientRect().left ? 0 : cols.length - 1
  }

  const begin = (event, entry, mode) => {
    if (event.button !== 0) return
    event.preventDefault() // no text selection or native drag
    event.stopPropagation() // an edge handle must not also start a move
    const state = {
      entry,
      mode,
      x0: event.clientX,
      y0: event.clientY,
      column0: columnAt(event.clientX),
      moved: false,
      preview: null,
      locked: mode === 'move' && !(event.metaKey || event.ctrlKey), // a click, never a move
    }
    dragRef.current = state
    setDrag(state)
  }

  const active = drag !== null
  useEffect(() => {
    if (!active) return
    const update = (next) => {
      dragRef.current = next
      setDrag(next)
    }
    const onMove = (e) => {
      const d = dragRef.current
      if (!d || d.locked) return
      if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_THRESHOLD_PX) return
      const deltaMinutes = Math.round((e.clientY - d.y0) / pxPerMinute)
      const dayDelta = d.mode === 'move' ? columnAt(e.clientX) - d.column0 : 0
      update({ ...d, moved: true, preview: dragResult(d.entry, d.mode, deltaMinutes, dayDelta) })
    }
    const onUp = (e) => {
      const d = dragRef.current
      update(null)
      if (!d) return
      if (!d.moved) callbacks.current.onClick(d.entry, e)
      else if (d.preview && !sameTimes(d.entry, d.preview)) callbacks.current.onCommit(d.entry, d.preview)
    }
    const onCancel = () => update(null) // e.g. the browser took over the touch for scrolling
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      // Cancel the drag only; keep the global Escape shortcut (clear selection) from running.
      e.stopImmediatePropagation()
      e.preventDefault()
      update(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    document.body.classList.add('cal-dragging')
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      document.body.classList.remove('cal-dragging')
    }
    // columnAt reads refs only; pxPerMinute is a constant of the view.
  }, [active, pxPerMinute])

  return { drag, begin }
}
