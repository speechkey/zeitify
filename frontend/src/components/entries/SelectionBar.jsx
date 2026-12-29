import { Printer, Table, Xmark } from '../../icons'
import { fmtHM } from '../../utils'

/**
 * Shown while time entries are checked: count, total time, the customer they belong to, and
 * the document actions. Documents need all entries to belong to one customer's projects.
 */
export default function SelectionBar({ entries, onTimesheet, onTimesheetPdf, onInvoice, onClear }) {
  const total = entries.reduce((s, e) => s + e.duration, 0)
  const customers = [...new Set(entries.filter((e) => e.customer_id).map((e) => e.customer_name))]
  const withoutCustomer = [...new Set(entries.filter((e) => !e.customer_id).map((e) => e.project_name))]

  let problem = null
  if (withoutCustomer.length > 0) {
    problem = `No customer for ${withoutCustomer.join(', ')}. Assign one in the project settings.`
  } else if (customers.length > 1) {
    problem = `Several customers selected (${customers.join(', ')}). Documents are made per customer.`
  }

  return (
    <div className="selection-bar" role="region" aria-label="Selected time entries">
      <strong>{entries.length} selected</strong>
      <span className="hm">{fmtHM(total)}</span>
      {problem ? <span className="selection-problem">{problem}</span> : <span className="muted">{customers[0]}</span>}
      <span className="spacer" />
      <button className="small" disabled={!!problem} onClick={onTimesheet} title={problem || 'Open a timesheet for the selected entries'}>
        <Table />
        Timesheet
      </button>
      <button className="small" disabled={!!problem} onClick={onTimesheetPdf} title={problem || 'Create a timesheet PDF (opens the print dialog: Save as PDF)'}>
        <Printer />
        Timesheet PDF
      </button>
      <button className="small primary" disabled={!!problem} onClick={onInvoice} title={problem || 'Create an invoice PDF'}>
        <Printer />
        Invoice
      </button>
      <button className="small ghost" onClick={onClear} title="Clear the selection (Esc)">
        <Xmark />
        Clear
      </button>
    </div>
  )
}
