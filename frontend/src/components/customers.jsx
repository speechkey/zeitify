import { useEffect, useState } from 'react'
import { api } from '../api'
import Modal from './Modal'
import { useConfirm } from './Confirm'
import { EditPencil, Plus, Trash } from '../icons'

/** List of customers with "+ Customer" and Edit; opened from the Projects page. */
export function CustomersDialog({ onClose, onChanged, notify }) {
  const [customers, setCustomers] = useState(null)
  const [editing, setEditing] = useState(null) // { item? }

  const load = () => api.customers.list().then(setCustomers).catch((err) => notify(err.message, 'error'))
  useEffect(() => {
    load()
  }, [])

  const saved = () => {
    load()
    onChanged()
  }

  if (editing) return <CustomerForm item={editing.item} onSaved={saved} onClose={() => setEditing(null)} />

  return (
    <Modal title="Customers" onClose={onClose}>
      <div className="customers">
        {customers === null ? (
          <div className="muted">Loading…</div>
        ) : customers.length === 0 ? (
          <div className="empty small">
            No customers yet. A customer holds the templates for timesheets and invoices of its projects.
          </div>
        ) : (
          <ul className="customer-list">
            {customers.map((c) => (
              <li key={c.id}>
                <span className="customer-name">{c.name}</span>
                <span className="muted small-text">
                  {c.project_count} project{c.project_count === 1 ? '' : 's'}
                </span>
                <span className="spacer" />
                <button className="small ghost icon-only" title="Edit customer" aria-label="Edit" onClick={() => setEditing({ item: c })}>
                  <EditPencil />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="form-actions">
          <span className="muted small-text">Assign customers to projects in the project settings.</span>
          <span className="spacer" />
          <button className="primary" onClick={() => setEditing({})}>
            <Plus />
            Customer
          </button>
        </div>
      </div>
    </Modal>
  )
}

const PLACEHOLDERS = [
  ['{{customer.name}}', 'customer name'],
  ['{{today}}', "today's date"],
  ['{{period.from}} {{period.to}}', 'first and last day of the selected entries; also from_short, to_short (dd.mm.yy), month, month_de'],
  ['{{#days}} … {{/days}}', 'per day: date, date_short, iso_date, weekday, weekday_de, weekday_de_short, duration, hours, entries'],
  ['{{#entries}} … {{/entries}}', 'per entry: date, date_short, iso_date, weekday, weekday_de, weekday_de_short, start, end (empty in cluster mode), duration, hours, project, category, task, note, billable, rate, amount, issue_key, issue_summary'],
  ['{{#lines}} … {{/lines}}', 'per project + task + rate: project, task, duration, hours, rate, amount, billable'],
  ['{{#billable_lines}} … {{/billable_lines}}', 'only lines that are billable with an hourly rate (what an invoice charges), numbered: pos'],
  ['{{#rates}} … {{/rates}}', 'one line per hourly rate: pos, rate, duration, hours, amount; totals for them in rate_totals'],
  ['{{de.amount}} {{totals.de.gross}}', 'German number format (11.601,70) for every number'],
  ['{{#projects}} … {{/projects}}', 'per project: name, duration, hours, amount'],
  ['{{totals.entries}} {{totals.duration}} {{totals.hours}}', 'count and total time'],
  ['{{totals.net}} {{totals.tax_rate}} {{totals.tax}} {{totals.gross}}', 'invoice amounts; {{#totals.has_tax}}…{{/totals.has_tax}} shows VAT only when set'],
  ['{{invoice.number}} {{invoice.date}} {{invoice.due_date}}', 'entered when generating an invoice'],
  ['{{^billable_lines}} … {{/billable_lines}}', 'shown when the list is empty'],
]

/** Same rules as the backend's formatInvoiceNumber, for the live preview in the form. */
function previewInvoiceNumber(format, counter, date = new Date()) {
  const pad = (v, n) => String(v).padStart(n, '0')
  return format
    .replace(/\{(n+)\}/g, (_, n) => pad(counter, n.length))
    .replaceAll('{yyyy}', String(date.getFullYear()))
    .replaceAll('{yy}', String(date.getFullYear()).slice(-2))
    .replaceAll('{mm}', pad(date.getMonth() + 1, 2))
}

/** Name, invoice numbering and the two HTML templates. New customers start from the built-in defaults. */
export function CustomerForm({ item, onSaved, onClose }) {
  const [name, setName] = useState(item?.name || '')
  const [numbering, setNumbering] = useState({
    format: item?.invoice_number_format || '{yyyy}-{nnn}',
    next: String(item?.next_invoice_number ?? 1),
  })
  const [templates, setTemplates] = useState({
    timesheet_template: item?.timesheet_template || '',
    invoice_template: item?.invoice_template || '',
  })
  const [defaults, setDefaults] = useState(null)
  const [error, setError] = useState(null)
  const confirm = useConfirm()

  useEffect(() => {
    api.customers.defaultTemplates().then((d) => {
      setDefaults(d)
      // Empty templates fall back to the defaults when rendering; show what will be used.
      setTemplates((t) => ({
        timesheet_template: t.timesheet_template || d.timesheet_template,
        invoice_template: t.invoice_template || d.invoice_template,
      }))
    })
  }, [])

  const run = async (fn) => {
    setError(null)
    try {
      await fn()
      onSaved()
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    // Store "" for templates identical to the default, so future default improvements apply.
    const body = {
      name,
      invoice_number_format: numbering.format,
      next_invoice_number: Number(numbering.next),
      timesheet_template: templates.timesheet_template === defaults?.timesheet_template ? '' : templates.timesheet_template,
      invoice_template: templates.invoice_template === defaults?.invoice_template ? '' : templates.invoice_template,
    }
    run(() => (item ? api.customers.update(item.id, body) : api.customers.create(body)))
  }

  const remove = async () => {
    const ok = await confirm({
      title: `Delete customer "${item.name}"?`,
      message: `Its ${item.project_count} project${item.project_count === 1 ? '' : 's'} and their time entries are kept; they just have no customer afterwards.`,
    })
    if (ok) run(() => api.customers.remove(item.id))
  }

  const templateField = (key, label) => (
    <label className="template-field">
      <span className="template-head">
        {label}
        <span className="spacer" />
        {defaults && templates[key] !== defaults[key] && (
          <button type="button" className="small ghost" onClick={() => setTemplates((t) => ({ ...t, [key]: defaults[key] }))}>
            Reset to default
          </button>
        )}
      </span>
      <textarea
        className="code"
        spellCheck={false}
        rows={12}
        value={templates[key]}
        onChange={(e) => setTemplates((t) => ({ ...t, [key]: e.target.value }))}
      />
    </label>
  )

  return (
    <Modal title={item ? 'Edit customer' : 'New customer'} onClose={onClose} wide>
      <form
        className="form"
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            e.currentTarget.requestSubmit()
          }
        }}
      >
        <label>
          Name *
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="row">
          <label>
            Invoice number format
            <input value={numbering.format} onChange={(e) => setNumbering((n) => ({ ...n, format: e.target.value }))} />
            <small className="hint">
              {'{n}'} counter, {'{nn}'}/{'{nnn}'} zero-padded, {'{yyyy}'} {'{yy}'} {'{mm}'} from the invoice date. Next:{' '}
              <strong>{previewInvoiceNumber(numbering.format, Number(numbering.next) || 1)}</strong>
            </small>
          </label>
          <label>
            Next invoice number
            <input type="number" min="1" step="1" value={numbering.next} onChange={(e) => setNumbering((n) => ({ ...n, next: e.target.value }))} />
            <small className="hint">Counts up with every invoice created with the suggested number.</small>
          </label>
        </div>
        {templateField('timesheet_template', 'Timesheet template (HTML)')}
        {templateField('invoice_template', 'Invoice template (HTML)')}
        <details className="placeholders">
          <summary>Placeholders</summary>
          <p className="hint">
            Mustache syntax: <code>{'{{value}}'}</code> is inserted HTML-escaped, <code>{'{{#list}}…{{/list}}'}</code> repeats for every item
            (inside it, use the item's fields directly), <code>{'{{^list}}…{{/list}}'}</code> shows when the list is empty. Dates are dd.mm.yyyy,
            durations h:mm, hours and amounts have two decimals. Don't put tags in HTML comments: Mustache reads them there too.
          </p>
          <dl>
            {PLACEHOLDERS.map(([code, text]) => (
              <div key={code}>
                <dt><code>{code}</code></dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </details>
        {error && <div className="error">{error}</div>}
        <div className="form-actions">
          {item && (
            <button type="button" className="danger" onClick={remove}>
              <Trash />
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary">Save</button>
        </div>
      </form>
    </Modal>
  )
}
