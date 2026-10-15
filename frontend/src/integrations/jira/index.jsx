// Jira plugins for the frontend: one presentation for both backend types, "jira-cloud" and
// "jira-server" (like the backend, where both share the Jira client).
import { register } from '../registry'
import { ReferenceBadge } from '../generic'
import { KanbanBoard } from '../../icons'

// Jira status categories roughly map to these names; anything else is neutral.
const statusTone = (status = '') => {
  const s = status.toLowerCase()
  if (/(done|closed|resolved|erledigt|geschlossen|fertig)/.test(s)) return 'done'
  if (/(progress|review|bearbeitung|test)/.test(s)) return 'active'
  return 'open'
}

function StatusChip({ status }) {
  if (!status) return null
  return <span className={`status-chip ${statusTone(status)}`}>{status}</span>
}

/** Task rows: issue key (linked), summary and status. */
function JiraTaskBadge({ task }) {
  if (!task.reference) return null
  const { summary, status } = task.metadata || {}
  return (
    <>
      <ReferenceBadge task={task} title={[summary, status].filter(Boolean).join(' · ') || task.reference} />
      {summary && <span className="muted small-text task-summary">{summary}</span>}
      <StatusChip status={status} />
    </>
  )
}

/** Task form: summary first, status as a chip, the other mapped fields below. */
function JiraMetadataView({ task }) {
  const { summary, status, ...rest } = task.metadata || {}
  const others = Object.entries(rest)
  if (!summary && !status && others.length === 0) return <div className="muted small-text">No issue data fetched yet.</div>
  return (
    <div className="jira-meta">
      {(summary || status) && (
        <div className="jira-meta-head">
          {summary && <strong>{summary}</strong>}
          <StatusChip status={status} />
        </div>
      )}
      {others.length > 0 && (
        <dl>
          {others.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v || <span className="muted">–</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

const jira = {
  shortName: 'Jira',
  Icon: KanbanBoard,
  referencePlaceholder: 'ABC-123 or a Jira link',
  // The backend takes the key from a task name like "MYC-111: Attachments" when this is empty.
  referenceHint: 'Leave empty to take the key from the task name, e.g. "MYC-111: Attachments".',
  TaskBadge: JiraTaskBadge,
  MetadataView: JiraMetadataView,
}

register('jira-cloud', { ...jira, name: 'Jira Cloud' })
register('jira-server', { ...jira, name: 'Jira Server' })
