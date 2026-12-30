import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import Filters from '../components/Filters'
import { isNone } from '../projectFilter'
import { dayKey, daysToShow, filterParams, fmtHM, fromUnix, parseLocal, toDateInput, toTimeInput } from '../utils'

const MAX_DAYS = 366
const CHART_HEIGHT = 240
const WORKDAY_MINUTES = 8 * 60 // full ring on the hrs./day gauge
const TRACK = 'var(--ring-track)'

/** SVG donut: `segments` are { value, color, title } with values as fractions of the full ring. */
function Ring({ segments, stroke = 9, className = '', children }) {
  const r = 50 - stroke / 2
  const c = 2 * Math.PI * r
  let offset = 0
  return (
    <div className={`ring ${className}`}>
      <svg viewBox="0 0 100 100" role="img">
        <circle cx="50" cy="50" r={r} fill="none" stroke={TRACK} strokeWidth={stroke} />
        {segments.map((s, i) => {
          const len = Math.max(0, Math.min(1, s.value)) * c
          const el = (
            <circle
              key={i}
              cx="50"
              cy="50"
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={stroke}
              strokeDasharray={`${len} ${c - len}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
            >
              {s.title && <title>{s.title}</title>}
            </circle>
          )
          offset += len
          return el
        })}
      </svg>
      <div className="ring-center">{children}</div>
    </div>
  )
}

export default function Analytics({ filter, setFilter, version, notify }) {
  const [entries, setEntries] = useState([])

  useEffect(() => {
    let stale = false // an answer for an older filter (fast back/forward) is dropped
    api.entries
      .list(filterParams(filter))
      .then((list) => !stale && setEntries(list))
      .catch((err) => !stale && notify(err.message, 'error'))
    return () => {
      stale = true
    }
  }, [filter, version, notify])

  const stats = useMemo(() => {
    const byDay = new Map()
    const byProject = new Map()
    // Chronological order so each day's bar stacks its entries from the first (bottom) to the last (top).
    for (const e of [...entries].sort((a, b) => a.start - b.start)) {
      const k = dayKey(e.start)
      if (!byDay.has(k)) byDay.set(k, { minutes: 0, entries: [] })
      const d = byDay.get(k)
      d.minutes += e.duration
      d.entries.push(e)
      const p = byProject.get(e.project_id) || { id: e.project_id, name: e.project_name, color: e.project_color, minutes: 0 }
      p.minutes += e.duration
      byProject.set(e.project_id, p)
    }
    const worked = entries.reduce((s, e) => s + e.duration, 0)
    const daysWorked = [...byDay.values()].filter((d) => d.minutes > 0).length
    return {
      worked,
      daysWorked,
      perDay: daysWorked ? worked / daysWorked : 0,
      byDay,
      projects: [...byProject.values()].sort((a, b) => b.minutes - a.minutes),
    }
  }, [entries])

  // Days shown on the timeline: the filter's span, or the span of the data for open-ended filters.
  const days = useMemo(() => daysToShow(filter, stats.byDay.keys(), MAX_DAYS), [filter, stats.byDay])
  const noEntries = isNone(filter.projectIds) ? 'No projects are checked in the project filter.' : 'No time entries in this timespan.'

  const maxMinutes = Math.max(60, ...days.map((k) => stats.byDay.get(k)?.minutes || 0))
  const tickStep = maxMinutes <= 6 * 60 ? 120 : maxMinutes <= 12 * 60 ? 240 : 480
  const ticks = []
  for (let m = tickStep; m < maxMinutes; m += tickStep) ticks.push(m)
  const scale = CHART_HEIGHT / maxMinutes
  const labelEvery = days.length > 62 ? Math.ceil(days.length / 31) : 1
  const todayKey = toDateInput(new Date())

  return (
    <div className="screen wide">
      <Filters filter={filter} setFilter={setFilter} version={version} />

      <div className="page-head">
        <h1>Analytics</h1>
      </div>

      <section className="your-days">
        <Ring
          className="ring-xl"
          stroke={6}
          segments={stats.projects.map((p) => ({ value: stats.worked ? p.minutes / stats.worked : 0, color: p.color, title: `${p.name}: ${fmtHM(p.minutes)}` }))}
        >
          <div className="ring-value">{fmtHM(stats.worked)}</div>
          <div className="ring-label">Worked time</div>
        </Ring>

        <div className="ring-pair">
          <Ring segments={[{ value: stats.perDay / WORKDAY_MINUTES, color: 'var(--ring-olive)', title: 'Share of an 8-hour day' }]}>
            <div className="ring-value">{fmtHM(stats.perDay)}</div>
            <div className="ring-label">Hrs. / Day</div>
          </Ring>
          <Ring
            className="ring-offset"
            segments={[{ value: days.length ? stats.daysWorked / days.length : 0, color: 'var(--ring-blue)', title: `${stats.daysWorked} of ${days.length} days in the timespan` }]}
          >
            <div className="ring-value">{stats.daysWorked}</div>
            <div className="ring-label">Days Worked</div>
          </Ring>
        </div>

        <ul className="stat-list">
          {stats.projects.length === 0 && <li className="muted">{noEntries}</li>}
          {stats.projects.map((p) => (
            <li key={p.id}>
              <div className="stat-label">
                <span className="swatch" style={{ background: p.color }} />
                {p.name}
              </div>
              <div className="stat-value">
                {fmtHM(p.minutes)}
                <span className="stat-share">{stats.worked ? Math.round((p.minutes / stats.worked) * 100) : 0}%</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="hours-chart">
        <div className="section-head">
          <h2>Timeline</h2>
          <span className="spacer" />
          <span className="section-total">{fmtHM(stats.worked)}</span>
        </div>
        {days.length === 0 ? (
          <div className="empty">{noEntries}</div>
        ) : (
          <div className="timeline-wrap">
            <div className="timeline" style={{ minWidth: 44 + days.length * 30 }}>
              <div className="plot" style={{ height: CHART_HEIGHT }}>
                {ticks.map((m) => (
                  <div key={m} className="gridline" style={{ bottom: m * scale }}>
                    <span>{fmtHM(m)}</span>
                  </div>
                ))}
                <div className="bars">
                  {days.map((k) => {
                    const d = stats.byDay.get(k)
                    return (
                      <div key={k} className="bar-col" title={`${k}: ${fmtHM(d?.minutes || 0)}`}>
                        {d?.minutes > 0 && <span className="bar-value">{fmtHM(d.minutes)}</span>}
                        <div className="bar">
                          {d?.entries.map((e) => (
                            <div
                              key={e.id}
                              className="segment"
                              style={{ height: Math.max(e.duration > 0 ? 1 : 0, e.duration * scale), background: e.project_color }}
                              title={`${e.project_name} · ${e.task_name}\n${
                                e.tracking_mode === 'cluster' ? '' : `${toTimeInput(fromUnix(e.start))}–${toTimeInput(fromUnix(e.end))} · `
                              }${fmtHM(e.duration)}${e.note ? `\n${e.note}` : ''}`}
                            />
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
              <div className="x-axis">
                {days.map((k, i) => {
                  const date = parseLocal(k)
                  const weekend = date.getDay() === 0 || date.getDay() === 6
                  return (
                    <span key={k} className={`${weekend ? 'weekend' : ''} ${k === todayKey ? 'today' : ''}`}>
                      {i % labelEvery === 0 ? (date.getDate() === 1 || i === 0 ? `${date.getDate()}.${date.getMonth() + 1}.` : date.getDate()) : ''}
                    </span>
                  )
                })}
              </div>
            </div>
          </div>
        )}
        {stats.projects.length > 0 && (
          <ul className="chart-legend">
            {stats.projects.map((p) => (
              <li key={p.id}>
                <span className="swatch" style={{ background: p.color }} />
                {p.name}
                <span className="legend-total">{fmtHM(p.minutes)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
