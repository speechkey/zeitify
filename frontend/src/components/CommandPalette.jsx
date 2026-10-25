import { useEffect, useRef, useState } from 'react'
import { commands } from '../hotkeys'
import { keyParts, search } from '../palette'
import { Search } from '../icons'

/**
 * ⌘P: search the current screen's and the app's actions by name or shortcut and run one.
 * The actions are read once on open; while the palette is open (aria-modal) no other shortcut
 * fires, so they can't change underneath it.
 */
export default function CommandPalette({ onClose }) {
  const [all] = useState(commands)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const returnFocus = useRef(document.activeElement)
  const listRef = useRef(null)
  const shown = search(all, query)
  const active = Math.min(cursor, shown.length - 1)

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => {
    onClose()
    returnFocus.current?.focus?.()
  }
  // Close first, so the action's own dialog (edit, confirm) doesn't open behind the palette.
  const run = (command) => {
    close()
    setTimeout(() => command.run())
  }

  const onKeyDown = (e) => {
    const togglesPalette = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p'
    if (e.key === 'ArrowDown') setCursor(Math.min(active + 1, shown.length - 1))
    else if (e.key === 'ArrowUp') setCursor(Math.max(active - 1, 0))
    else if (e.key === 'Enter') shown[active] && run(shown[active])
    else if (e.key === 'Escape' || togglesPalette) close()
    else if (e.key !== 'Tab') return // Tab: the focus stays in the search field
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <Search />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={shown[active] ? `palette-${shown[active].id}` : undefined}
            aria-label="Search actions"
            placeholder="Search actions or shortcuts…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(0)
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <ul id="palette-list" className="palette-list" role="listbox" ref={listRef}>
          {shown.map((c, i) => (
            <li
              key={c.id}
              id={`palette-${c.id}`}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => i !== active && setCursor(i)}
              onMouseDown={(e) => e.preventDefault()} // keep the focus in the search field
              onClick={() => run(c)}
            >
              <span className="palette-label">
                {c.label}
                {c.detail && <span className="muted"> · {c.detail}</span>}
              </span>
              <span className="palette-keys">
                {c.keys.map((key, k) => (
                  <span key={key}>
                    {k > 0 && <span className="muted"> / </span>}
                    {keyParts(key).map((part, j) => (
                      <kbd key={j}>{part}</kbd>
                    ))}
                  </span>
                ))}
              </span>
            </li>
          ))}
          {shown.length === 0 && <li className="palette-empty">No matching actions</li>}
        </ul>
      </div>
    </div>
  )
}
