import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

/**
 * In-app confirmation dialog (instead of window.confirm):
 *
 *   const confirm = useConfirm()
 *   if (!(await confirm({ title: 'Delete task "Design"?', message: 'Its time entries are deleted too.' }))) return
 *
 * Options: title, message, confirmLabel ("Delete"), cancelLabel ("Cancel"), danger (true).
 * Enter confirms (the confirm button has focus), Escape or a click outside cancels. Escape is
 * consumed here, so a dialog underneath (e.g. an edit form) stays open.
 */
const ConfirmContext = createContext(null)

export function useConfirm() {
  const confirm = useContext(ConfirmContext)
  if (!confirm) throw new Error('useConfirm must be used inside <ConfirmProvider>')
  return confirm
}

export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null) // { options, resolve }

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setRequest((current) => {
          current?.resolve(false) // a newer request replaces an open one
          return { options, resolve }
        })
      }),
    []
  )

  const close = (result) => {
    request?.resolve(result)
    setRequest(null)
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && <ConfirmDialog {...request.options} onClose={close} />}
    </ConfirmContext.Provider>
  )
}

function ConfirmDialog({ title, message, confirmLabel = 'Delete', cancelLabel = 'Cancel', danger = true, onClose }) {
  const dialogRef = useRef(null)
  const confirmRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Runs once per dialog: focus, keyboard handling, and restoring focus afterwards.
  useEffect(() => {
    const previous = document.activeElement
    confirmRef.current?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation() // keep the dialog underneath (and global shortcuts) unaffected
        onCloseRef.current(false)
      } else if (e.key === 'Tab') {
        // Keep focus inside the dialog.
        const buttons = [...dialogRef.current.querySelectorAll('button')]
        const i = buttons.indexOf(document.activeElement)
        const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length
        e.preventDefault()
        buttons[next].focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])

  return (
    <div className="modal-backdrop confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose(false)}>
      <div
        ref={dialogRef}
        className="confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={message ? 'confirm-message' : undefined}
      >
        <div className={`confirm-icon ${danger ? 'danger' : ''}`} aria-hidden="true">{danger ? '!' : '?'}</div>
        <div className="confirm-body">
          <h2 id="confirm-title">{title}</h2>
          {message && <p id="confirm-message">{message}</p>}
          <div className="confirm-actions">
            <button type="button" onClick={() => onClose(false)}>
              {cancelLabel}
            </button>
            <button type="button" ref={confirmRef} className={danger ? 'danger-solid' : 'primary'} onClick={() => onClose(true)}>
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
