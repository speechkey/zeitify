import { api } from '../../api'

/**
 * Renders a timesheet or invoice for the given entries and shows it in a new tab; invoices (and
 * timesheets with `pdf`) open the print dialog (Save as PDF). Must be called from a user action (click, key press, form
 * submit): the tab is opened synchronously, before the request, so pop-up blockers allow it.
 * Throws with the server's message (e.g. "entries belong to several customers").
 */
export async function openDocument(kind, entryIds, invoice, { pdf = kind === 'invoice' } = {}) {
  const win = window.open('', '_blank')
  if (!win) throw new Error('The browser blocked the new tab. Allow pop-ups for Zeitify and try again.')
  win.document.write('<!doctype html><title>Zeitify</title><p style="font:14px system-ui;color:#666;padding:24px">Generating…</p>')
  try {
    const html = await api.renderDocument(kind, { entry_ids: entryIds, invoice })
    win.document.open()
    win.document.write(html)
    win.document.close()
    if (pdf) {
      // Let fonts and images settle, then open the print dialog for "Save as PDF".
      await Promise.race([win.document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))])
      win.focus()
      win.print()
    }
  } catch (err) {
    win.close()
    throw err
  }
}

const INVOICE_KEY = 'zeitify.invoice'

/** Last used VAT rate and payment days; only kept in this browser. */
export function loadInvoiceSettings() {
  try {
    return JSON.parse(localStorage.getItem(INVOICE_KEY)) || {}
  } catch {
    return {}
  }
}

export function saveInvoiceSettings(settings) {
  try {
    localStorage.setItem(INVOICE_KEY, JSON.stringify(settings))
  } catch {
    // Not remembered; nothing else depends on it.
  }
}
