import { useLayoutEffect, useMemo, useRef } from 'react'
import { isMultiClick } from './selection'
import { dayKey, fmtHM, fromUnix, parseLocal, toDateInput, toTimeInput, useNow } from '../../utils'
import { DAY_MINUTES, SLOT_MINUTES, layoutDay, minutesInDay, slotStart } from './calendarMath'
import { useCalendarDrag } from './useCalendarDrag'

const SLOT_HEIGHT = 22 // px per 30-minute row
const PX_PER_MINUTE = SLOT_HEIGHT / SLOT_MINUTES
const DEFAULT_SCROLL_HOUR = 7

const clock = (unix) => toTimeInput(fromUnix(unix))
const isCluster = (e) => e.tracking_mode === 'cluster'

/**
 * The expanded view: one column per day with 30-minute rows; entries are blocks placed by their
 * start and end. Blocks can be dragged to another time or day, and resized at either edge;
 * `onReschedule(entry, { start, end, duration })` saves the result.
 * Cluster-mode entries have no clock times, so they are listed in an all-day row instead.
 * A click focuses an entry and selects or unselects it for documents (drags don't).
 * A double-click on free time calls `onCreate(start)` with that time (unix seconds).
 *
 * Presentational: data, selection and saving belong to the Entries screen.
 */
export default function EntryCalendar({ days, entries, selectedId, onSelect, onOpen, onCreate, onReschedule, checkedIds, onCheck }) {
  const scrollRef = useRef(null)
  const columnsRef = useRef([])
  const now = useNow(60_000)
  const todayKey = toDateInput(new Date())

  const { drag, begin } = useCalendarDrag({
    pxPerMinute: PX_PER_MINUTE,
    columnsRef,
    onClick: (entry, ev) => {
      onSelect(entry.id)
      if (isMultiClick(ev)) onCheck([entry.id], !checkedIds.has(entry.id))
    },
    onCommit: onReschedule,
  })

  // While dragging, the entry is drawn at its preview time (possibly in another day column).
  const byDay = useMemo(() => {
    const map = new Map(days.map((k) => [k, { timed: [], cluster: [], total: 0 }]))
    for (const e of entries) {
      const shown = drag?.preview && drag.entry.id === e.id ? { ...e, ...drag.preview } : e
      const day = map.get(dayKey(shown.start))
      if (!day) continue
      day.total += shown.duration
      if (isCluster(shown)) day.cluster.push(shown)
      else day.timed.push(shown)
    }
    for (const [key, day] of map) day.blocks = layoutDay(day.timed, key)
    return map
  }, [days, entries, drag])

  const hasCluster = [...byDay.values()].some((d) => d.cluster.length > 0)

  // Start scrolled to the earliest entry (with an hour of context), or 07:00.
  const firstMinute = useMemo(() => {
    const starts = entries.filter((e) => !isCluster(e) && days.includes(dayKey(e.start))).map((e) => minutesInDay(e.start, dayKey(e.start)))
    return starts.length ? Math.max(0, Math.min(...starts) - 60) : DEFAULT_SCROLL_HOUR * 60
  }, [entries, days])
  const scrolledFor = useRef(null)
  useLayoutEffect(() => {
    const key = days.join()
    if (!scrollRef.current || scrolledFor.current === key) return
    scrolledFor.current = key
    scrollRef.current.scrollTop = firstMinute * PX_PER_MINUTE
    // Long timespans scroll sideways: start at the latest days (today at the right edge).
    const el = scrollRef.current
    const today = columnsRef.current[days.indexOf(todayKey)]
    el.scrollLeft = today ? today.offsetLeft + today.offsetWidth - el.clientWidth : el.scrollWidth
  }, [days, firstMinute]) // eslint-disable-line react-hooks/exhaustive-deps

  const columns = { gridTemplateColumns: `var(--cal-gutter) repeat(${days.length}, minmax(var(--cal-col-min), 1fr))` }
  const hours = Array.from({ length: 24 }, (_, h) => h)

  return (
    <div className="calendar" ref={scrollRef}>
      <div className="cal-sticky">
        <div className="cal-head" style={columns}>
          <div className="cal-corner" />
          {days.map((key) => {
            const date = parseLocal(key)
            const weekend = date.getDay() === 0 || date.getDay() === 6
            return (
              <div key={key} className={`cal-day-head ${weekend ? 'weekend' : ''} ${key === todayKey ? 'today' : ''}`}>
                <span className="cal-weekday">{date.toLocaleDateString('en-GB', { weekday: 'short' })}</span>
                <span className="cal-date">{date.getDate()}.{date.getMonth() + 1}.</span>
                <span className="cal-total">{byDay.get(key).total ? fmtHM(byDay.get(key).total) : ''}</span>
              </div>
            )
          })}
        </div>

        {hasCluster && (
          <div className="cal-allday" style={columns}>
            <div className="cal-gutter-label">all-day</div>
            {days.map((key) => (
              <div key={key} className="cal-allday-cell">
                {byDay.get(key).cluster.map((e) => (
                  <button
                    key={e.id}
                    data-hk={`e:${e.id}`}
                    className={`cal-chip ${selectedId === e.id ? 'selected' : ''} ${checkedIds.has(e.id) ? 'checked' : ''}`}
                    style={{ '--c': e.project_color }}
                    title={`${e.project_name} · ${e.task_name} · ${fmtHM(e.duration)}${e.note ? `\n${e.note}` : ''}\nCluster mode: no clock times. Double-click or press e to edit.`}
                    onClick={(ev) => {
                      onSelect(e.id)
                      if (isMultiClick(ev)) onCheck([e.id], !checkedIds.has(e.id))
                    }}
                    onDoubleClick={() => onOpen(e)}
                  >
                    <span className="cal-chip-task">{e.task_name}</span>
                    <span className="cal-chip-dur">{fmtHM(e.duration)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="cal-body" style={{ ...columns, height: DAY_MINUTES * PX_PER_MINUTE }}>
        <div className="cal-gutter">
          {hours.map((h) => (
            <span key={h} style={{ top: h * 60 * PX_PER_MINUTE }}>
              {h === 0 ? '' : `${String(h).padStart(2, '0')}:00`}
            </span>
          ))}
        </div>
        {days.map((key, i) => {
          const date = parseLocal(key)
          const weekend = date.getDay() === 0 || date.getDay() === 6
          return (
            <div
              key={key}
              ref={(el) => (columnsRef.current[i] = el)}
              className={`cal-day ${weekend ? 'weekend' : ''}`}
              style={{ '--slot': `${SLOT_HEIGHT}px` }}
              title="Double-click to add a time entry here"
              onDoubleClick={(ev) => {
                if (ev.target.closest('.cal-entry')) return // entries open their own dialog
                const minute = (ev.clientY - ev.currentTarget.getBoundingClientRect().top) / PX_PER_MINUTE
                onCreate(slotStart(key, minute))
              }}
            >
              {byDay.get(key).blocks.map(({ entry: e, top, bottom, lane, lanes }) => {
                const dragging = drag?.moved && drag.entry.id === e.id
                const height = (bottom - top) * PX_PER_MINUTE
                return (
                  <div
                    key={e.id}
                    data-hk={`e:${e.id}`}
                    className={`cal-entry ${selectedId === e.id ? 'selected' : ''} ${checkedIds.has(e.id) ? 'checked' : ''} ${dragging ? 'dragging' : ''} ${height < 34 ? 'compact' : ''}`}
                    style={{
                      '--c': e.project_color,
                      top: top * PX_PER_MINUTE,
                      height,
                      left: `calc(${(lane / lanes) * 100}% + 2px)`,
                      width: `calc(${100 / lanes}% - 4px)`,
                    }}
                    title={`${e.project_name} · ${e.task_name}\n${clock(e.start)}–${clock(e.end)} · ${fmtHM(e.duration)}${e.note ? `\n${e.note}` : ''}\nClick to focus, ⌘/Ctrl-click to select, ⌘/Ctrl-drag to move, drag an edge to resize, double-click or press e to edit.`}
                    onPointerDown={(ev) => begin(ev, e, 'move')}
                    onDoubleClick={() => onOpen(e)}
                  >
                    <div className="cal-handle cal-handle-top" onPointerDown={(ev) => begin(ev, e, 'start')} />
                    <div className="cal-entry-body">
                      <span className="cal-entry-time">
                        {clock(e.start)}–{clock(e.end)}
                        {e.duration !== Math.round((e.end - e.start) / 60) && <> · {fmtHM(e.duration)}</>}
                      </span>
                      <span className="cal-entry-task">{e.task_name}</span>
                      <span className="cal-entry-project">{e.project_name}</span>
                      {e.note && <span className="cal-entry-note">{e.note}</span>}
                    </div>
                    <div className="cal-handle cal-handle-bottom" onPointerDown={(ev) => begin(ev, e, 'end')} />
                  </div>
                )
              })}
              {key === todayKey && (
                <div className="cal-now" style={{ top: minutesInDay(now, key) * PX_PER_MINUTE }} aria-hidden="true" />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
