// Generic presentation for integration types without their own frontend plugin.

/** Reference as a badge (linked when the backend provides a URL). */
export function ReferenceBadge({ task, title }) {
  if (!task.reference) return null
  return (
    <a
      className="badge reference-badge"
      href={task.reference_url || undefined}
      target="_blank"
      rel="noreferrer"
      title={title}
      onClick={(e) => e.stopPropagation()}
    >
      {task.reference}
    </a>
  )
}

const metadataTitle = (task) =>
  Object.entries(task.metadata || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n') || task.reference

export function GenericTaskBadge({ task }) {
  return <ReferenceBadge task={task} title={metadataTitle(task)} />
}

/** All metadata as key/value rows. */
export function GenericMetadataView({ task }) {
  const entries = Object.entries(task.metadata || {})
  if (entries.length === 0) return <div className="muted small-text">No data fetched yet.</div>
  return (
    <dl>
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || <span className="muted">–</span>}</dd>
        </div>
      ))}
    </dl>
  )
}
