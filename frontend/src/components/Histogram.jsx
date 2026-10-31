import { useMemo, useRef, useState } from 'react'
import { fmtHM } from '../utils'
import { bucketLabel, buckets, effectiveRange, histogram } from '../timeRange'

const MAX_LABELS = 10

const fmtBucket = (b) => {
  if (b.unit === 'month') return b.from.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  const day = (d) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  if (b.unit === 'day') return day(b.from)
  return `${day(b.from)} – ${day(new Date(b.to.getTime() - 1))}`
}

/**
 * Kibana-style strip of bars over the filter's timespan: hours per day (week, month for long
 * timespans), stacked by project. Click a bar to zoom into it, drag across bars to zoom into
 * that span; `onRange(from, to)` gets the new timespan ([from, to)).
 */
export default function Histogram({ filter, entries, onRange }) {
  const [brush, setBrush] = useState(null) // { a, b } bucket indexes while dragging
  const barsRef = useRef(null)

  const bars = useMemo(() => {
    const range = effectiveRange(filter, entries)
    return range ? histogram(entries, buckets(range.from, range.to)) : []
  }, [filter, entries])
  if (bars.length === 0) return null

  const max = Math.max(...bars.map((b) => b.total), 60)
  const every = Math.ceil(bars.length / MAX_LABELS)

  const indexAt = (ev) => {
    const rect = barsRef.current.getBoundingClientRect()
    return Math.min(bars.length - 1, Math.max(0, Math.floor(((ev.clientX - rect.left) / rect.width) * bars.length)))
  }
  const lo = brush && Math.min(brush.a, brush.b)
  const hi = brush && Math.max(brush.a, brush.b)

  return (
    <div className="histogram">
      <span className="histogram-max" aria-hidden="true">{fmtHM(max)}</span>
      <div
        ref={barsRef}
        className="histogram-bars"
        role="img"
        aria-label="Hours over the timespan; click or drag to zoom in"
        onPointerDown={(ev) => {
          if (ev.button !== 0) return
          ev.currentTarget.setPointerCapture(ev.pointerId)
          const i = indexAt(ev)
          setBrush({ a: i, b: i })
        }}
        onPointerMove={(ev) => brush && setBrush({ ...brush, b: indexAt(ev) })}
        onPointerUp={() => {
          if (!brush) return
          setBrush(null)
          // Zooming into a single day that is already the whole timespan changes nothing.
          if (bars.length > 1 || lo !== hi) onRange(bars[lo].from, bars[hi].to)
        }}
        onPointerCancel={() => setBrush(null)}
      >
        {bars.map((b, i) => (
          <div
            key={b.from.getTime()}
            className={`histogram-bar ${brush && i >= lo && i <= hi ? 'brushed' : ''}`}
            title={`${fmtBucket(b)}: ${fmtHM(b.total)}${b.parts.map((p) => `\n${p.name} ${fmtHM(p.minutes)}`).join('')}`}
          >
            <div className="histogram-stack" style={{ height: `${(b.total / max) * 100}%` }}>
              {b.parts.map((p) => (
                <span key={p.id} style={{ flexGrow: p.minutes, background: p.color }} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="histogram-axis" aria-hidden="true">
        {bars.map((b, i) => (
          <span key={b.from.getTime()}>{i % every === 0 ? bucketLabel(b) : ''}</span>
        ))}
      </div>
    </div>
  )
}
