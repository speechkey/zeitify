import { isMultiClick } from './selection'
import { fmtDayLong, fmtHM, fromUnix, parseLocal, toTimeInput } from '../../utils'

const clock = (unix) => toTimeInput(fromUnix(unix))

/** Width of the project color bar: grows with the duration, saturating at 8 hours. */
const barWidth = (minutes) => (minutes > 0 ? Math.round(4 + 34 * Math.sqrt(Math.min(minutes, 480) / 480)) : 0)

/**
 * The simplified view: day groups (newest first) with one row per entry.
 * `days`: [{ key, list, total, range }] as built by the Entries screen.
 * A click focuses a row (the j/k cursor); ⌘/Ctrl-click also selects it for documents, or
 * unselects it when it was selected. ⌘/Ctrl-click on a day header does that for the whole day.
 * Double-click edits.
 */
export default function EntryList({ days, selectedId, onSelect, onOpen, checkedIds, onCheck }) {
  return days.map((d) => {
    const ids = d.list.map((e) => e.id)
    const allChecked = ids.every((id) => checkedIds.has(id))
    return (
      <section key={d.key} className="day">
        <div className="day-line">
          <div
            className="day-row day-head"
            title="⌘/Ctrl-click to select or unselect the whole day"
            onClick={(ev) => isMultiClick(ev) && onCheck(ids, !allChecked)}
          >
            <span className="day-title">{fmtDayLong(parseLocal(d.key))}</span>
            <span className="col-notes">Notes</span>
            <span className="col-range">{d.range ? `${clock(d.range[0])} - ${clock(d.range[1])}` : ''}</span>
            <span className="col-dur">{fmtHM(d.total)}</span>
          </div>
        </div>
        {d.list.map((e) => (
          <div key={e.id} className="day-line">
            <button
              data-hk={`e:${e.id}`}
              className={`day-row entry-row ${selectedId === e.id ? 'selected' : ''} ${checkedIds.has(e.id) ? 'checked' : ''}`}
              style={{ '--bar': `${barWidth(e.duration)}px` }}
              aria-pressed={checkedIds.has(e.id)}
              title="⌘/Ctrl-click to select or unselect; double-click or press e to edit"
              onClick={(ev) => {
                onSelect(e.id)
                if (isMultiClick(ev)) onCheck([e.id], !checkedIds.has(e.id))
              }}
              onDoubleClick={() => onOpen(e)}
            >
              <span className="entry-bar" style={{ background: e.project_color }} />
              <span className="entry-what">
                <span className="entry-project">
                  {e.category_name ? `${e.category_name}: ` : ''}
                  {e.project_name}
                </span>
                <span className="entry-task">{e.task_name}</span>
              </span>
              <span className="col-notes entry-note">{e.note}</span>
              <span className="col-range">{e.tracking_mode === 'cluster' ? '' : `${clock(e.start)} - ${clock(e.end)}`}</span>
              <span className="col-dur">{fmtHM(e.duration)}</span>
            </button>
          </div>
        ))}
      </section>
    )
  })
}
