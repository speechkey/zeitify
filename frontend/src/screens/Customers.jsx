import { useEffect, useState } from 'react'
import { api } from '../api'
import { CustomerForm, previewInvoiceNumber } from '../components/customers'
import { step, useHotkeys, useScrollIntoView } from '../hotkeys'
import { EditPencil, NavArrowDown, NavArrowRight, Plus } from '../icons'
import { fmtHM } from '../utils'

const NONE = 'none' // the group of projects without a customer

const fmtRate = (rate) => rate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * Customers with their rate, invoice numbering and projects. A row expands to its projects; a
 * project links to the Projects screen. Projects without a customer are listed last.
 */
export default function Customers({ version, refresh, notify, focus, onFocusDone }) {
  const [customers, setCustomers] = useState([])
  const [projects, setProjects] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(() => new Set())
  const [selected, setSelected] = useState(null) // "cu:<id|none>"
  const [modal, setModal] = useState(null) // { item? }

  useEffect(() => {
    Promise.all([api.customers.list(), api.projects.list()])
      .then(([cu, p]) => {
        setCustomers(cu)
        setProjects(p)
        setLoaded(true)
      })
      .catch((err) => notify(err.message, 'error'))
  }, [version, notify])

  const byCustomer = {}
  for (const p of projects) (byCustomer[p.customer_id ?? NONE] ||= []).push(p)
  const groups = customers.map((c) => ({ key: `cu:${c.id}`, id: c.id, customer: c, projects: byCustomer[c.id] || [] }))
  if (byCustomer[NONE]) groups.push({ key: `cu:${NONE}`, id: NONE, customer: null, projects: byCustomer[NONE] })
  const current = groups.find((g) => g.key === selected) || null

  useScrollIntoView(selected)

  // After loading, the cursor starts on the first row (unless a deep link selects a customer).
  useEffect(() => {
    if (!loaded || focus) return
    setSelected((sel) => sel ?? groups[0]?.key ?? null)
  }, [loaded]) // only when the list arrives, not on every cursor move

  // Deep link #customers?customer=3: select and expand it.
  useEffect(() => {
    if (!focus || !loaded) return
    onFocusDone()
    if (!customers.some((c) => c.id === focus.customer)) return notify(`customer ${focus.customer} not found`, 'error')
    setSelected(`cu:${focus.customer}`)
    setOpen((prev) => new Set(prev).add(focus.customer))
  }, [focus, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id) =>
    setOpen((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const next = () => setSelected(step(groups.map((g) => g.key), selected, 1))
  const prev = () => setSelected(step(groups.map((g) => g.key), selected, -1))
  const name = current?.customer?.name ?? (current && 'No customer')
  const expand = { run: () => current && toggle(current.id), label: 'Expand or collapse', detail: name, enabled: Boolean(current) }

  // Labelled bindings are also actions in the command palette (⌘P).
  useHotkeys({
    j: next,
    k: prev,
    ArrowDown: next,
    ArrowUp: prev,
    o: expand,
    Enter: expand,
    // Selecting never opens a dialog; editing is explicit.
    e: {
      run: () => current?.customer && setModal({ item: current.customer }),
      label: 'Edit customer',
      detail: name,
      enabled: Boolean(current?.customer),
    },
    Escape: () => setSelected(null),
    c: { run: () => setModal({}), label: 'New customer' },
  })

  return (
    <div className="screen">
      <div className="toolbar">
        <h1>Customers</h1>
        <span className="spacer" />
        <button className="primary" onClick={() => setModal({})}>
          <Plus />
          Customer
        </button>
      </div>

      {loaded && groups.length === 0 && (
        <div className="empty">No customers yet. A customer holds the hourly rate and the templates for timesheets and invoices of its projects.</div>
      )}

      <div className="stack">
        {groups.map((g) => {
          const isOpen = open.has(g.id)
          const c = g.customer
          const n = g.projects.length
          const total = g.projects.reduce((sum, p) => sum + (p.total_minutes || 0), 0)
          return (
            <section key={g.key} className={`category customer ${isOpen ? 'open' : ''}`}>
              <div
                className={`category-head ${selected === g.key ? 'selected' : ''}`}
                data-hk={g.key}
                onClick={() => {
                  setSelected(g.key)
                  toggle(g.id)
                }}
                onDoubleClick={() => c && setModal({ item: c })}
              >
                <span className="caret">{isOpen ? <NavArrowDown /> : <NavArrowRight />}</span>
                <div className="project-title">
                  <div className="category-name">{c ? c.name : 'No customer'}</div>
                  <div className="muted small-text">
                    {n} project{n === 1 ? '' : 's'}
                    {c && (
                      <>
                        {' · '}
                        {c.hourly_rate != null ? `${fmtRate(c.hourly_rate)} / h` : 'no hourly rate'}
                        {' · '}next invoice {previewInvoiceNumber(c.invoice_number_format, c.next_invoice_number)}
                      </>
                    )}
                  </div>
                </div>
                <span className="spacer" />
                <span className="hm">{fmtHM(total)}</span>
                {c ? (
                  <button className="small ghost icon-only" title="Edit customer (e)" aria-label="Edit" onClick={(e) => { e.stopPropagation(); setModal({ item: c }) }}>
                    <EditPencil />
                  </button>
                ) : (
                  // Keeps the hours aligned with the rows that have an edit button.
                  <button className="small ghost icon-only invisible" aria-hidden="true" tabIndex={-1}>
                    <EditPencil />
                  </button>
                )}
              </div>

              {isOpen && (
                <div className="projects">
                  {n === 0 && <div className="empty small">No projects. Assign this customer in a project's settings.</div>}
                  {g.projects.map((p) => (
                    <a key={p.id} className={`project-head customer-project ${p.effectively_archived ? 'archived' : ''}`} href={`#projects?project=${p.id}`}>
                      <span className="dot" style={{ background: p.color }} />
                      <div className="project-title">
                        <div className="project-name">
                          {p.name}
                          {p.archived && <span className="badge">archived</span>}
                        </div>
                        {p.hourly_rate != null && <div className="muted small-text">{fmtRate(p.hourly_rate)} / h</div>}
                      </div>
                      <span className="spacer" />
                      <span className="hm">{fmtHM(p.total_minutes)}</span>
                    </a>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {modal && <CustomerForm item={modal.item} onSaved={refresh} onClose={() => setModal(null)} />}
    </div>
  )
}
