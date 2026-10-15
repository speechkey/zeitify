import { useEffect, useState } from 'react'
import { api } from '../../api'
import Modal from '../Modal'
import { addDays, toDateInput } from '../../utils'
import { loadInvoiceSettings } from './documents'

/**
 * Asks for the invoice number, dates and VAT before rendering. The number is suggested from the
 * customer's numbering (format + counter); creating the invoice with the suggested number
 * advances the counter, a number typed by hand (e.g. to reprint) doesn't. The browser remembers
 * the VAT rate and payment days.
 */
export default function InvoiceDialog({ count, customer, customerId, onSubmit, onClose }) {
  const last = loadInvoiceSettings()
  const today = new Date()
  const [suggestion, setSuggestion] = useState(null) // { number, counter }
  const [f, setF] = useState(() => ({
    number: '',
    date: toDateInput(today),
    due_date: toDateInput(addDays(today, last.paymentDays ?? 14)),
    tax_rate: String(last.taxRate ?? 19),
  }))
  const [error, setError] = useState(null)
  const set = (patch) => setF((prev) => ({ ...prev, ...patch }))

  // The suggestion depends on the invoice date (formats can contain the year or month). Replace the
  // number only while it is still the previous suggestion (or empty), never a hand-typed one.
  useEffect(() => {
    let active = true
    api.customers
      .nextInvoiceNumber(customerId, f.date)
      .then((next) => {
        if (!active) return
        setF((prev) => (prev.number === '' || prev.number === suggestion?.number ? { ...prev, number: next.number } : prev))
        setSuggestion(next)
      })
      .catch((err) => active && setError(err.message))
    return () => {
      active = false
    }
    // Only the customer and the date change the suggestion.
  }, [customerId, f.date])

  const submit = (e) => {
    e.preventDefault()
    const tax = Number(f.tax_rate.replace(',', '.'))
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) return setError('VAT must be a number between 0 and 100')
    const number = f.number.trim()
    onSubmit({
      number,
      date: f.date,
      due_date: f.due_date,
      tax_rate: tax,
      // Only the suggested number advances the customer's counter.
      counter: suggestion && number === suggestion.number ? suggestion.counter : 0,
    })
  }

  return (
    <Modal title={`Invoice for ${customer}`} onClose={onClose}>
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
        <p className="hint">
          From {count} selected time entr{count === 1 ? 'y' : 'ies'}. The invoice opens in a new tab with the print dialog: choose
          "Save as PDF". Nothing is saved in Zeitify.
        </p>
        <div className="row">
          <label>
            Invoice number
            <input autoFocus value={f.number} placeholder={suggestion ? '' : 'Loading…'} onChange={(e) => set({ number: e.target.value })} />
            {suggestion && f.number.trim() !== suggestion.number && (
              <small className="hint">Typed by hand: the customer's next number ({suggestion.number}) stays unused.</small>
            )}
          </label>
          <label>
            VAT %
            <input inputMode="decimal" value={f.tax_rate} onChange={(e) => set({ tax_rate: e.target.value })} />
          </label>
        </div>
        <div className="row">
          <label>
            Invoice date
            <input type="date" required value={f.date} onChange={(e) => set({ date: e.target.value })} />
          </label>
          <label>
            Due date
            <input type="date" required value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} />
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="form-actions">
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary">Create PDF</button>
        </div>
      </form>
    </Modal>
  )
}
