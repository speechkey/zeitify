import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NavArrowDown } from '../icons'
import { search } from '../palette'

const LIST_HEIGHT = 260 // max-height of .select-list

/**
 * A select box that is searched by typing. Used instead of <select> everywhere.
 *
 * `options` is [{ value, label }]; `value` and the argument of `onChange` are strings, as with
 * <select>. `placeholder` shows while nothing is selected. The ref is the text field, so
 * `ref.current.focus()` works. `label` names the field for screen readers; it is needed inside
 * a <label> too, whose text would otherwise include the open list.
 *
 * Typing, a click, Space or ↓/↑ open the list. Enter takes the highlighted option, and so
 * does Tab after typing or moving; Esc and leaving the field otherwise keep the old value.
 */
const Select = forwardRef(function Select({ options, value, onChange, label, placeholder, required, disabled }, ref) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [above, setAbove] = useState(false)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const id = useId()
  useImperativeHandle(ref, () => inputRef.current)

  const isCurrent = (o) => String(o.value) === String(value)
  const current = options.find(isCurrent)
  const text = current?.label ?? ''
  const shown = search(options.map((o) => ({ ...o, keys: [] })), query)
  const active = Math.min(cursor, shown.length - 1)
  const start = Math.max(0, options.findIndex(isCurrent)) // where the highlight is before typing
  // What Tab and ⌘/Ctrl+Enter take: nothing if the list was only opened, not searched or moved in.
  const picked = query.trim() || active !== start ? shown[active] : undefined

  // While closed the whole name stays selected, so that typing replaces it.
  useLayoutEffect(() => {
    if (!open && document.activeElement === inputRef.current) inputRef.current.select()
  }, [open, text])

  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active, query])

  const show = (q = '') => {
    const box = inputRef.current.getBoundingClientRect()
    const below = window.innerHeight - box.bottom
    setAbove(below < LIST_HEIGHT && box.top > below)
    setQuery(q)
    setCursor(q ? 0 : start)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    setQuery('')
  }
  const choose = (option) => {
    close()
    if (option && !isCurrent(option)) onChange(String(option.value))
  }

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return
    const mod = e.ctrlKey || e.metaKey
    if (!open) {
      if (mod || !['ArrowDown', 'ArrowUp', ' '].includes(e.key)) return
      show()
    } else if (e.key === 'ArrowDown') setCursor(Math.min(active + 1, shown.length - 1))
    else if (e.key === 'ArrowUp') setCursor(Math.max(active - 1, 0))
    else if (e.key === 'Escape') close()
    else if (e.key === 'Enter' && mod) {
      // The form saves on ⌘/Ctrl+Enter: apply the choice first, then let the key through.
      return flushSync(() => choose(picked))
    } else if (e.key === 'Enter') {
      if (shown[active]) choose(shown[active])
    } else if (e.key === 'Tab') {
      choose(picked)
      // onChange may have moved the focus on already (project → task); don't skip that field.
      if (document.activeElement !== inputRef.current) e.preventDefault()
      return
    } else return
    e.preventDefault()
    e.stopPropagation() // Esc closes only the list, not the dialog around it
  }

  return (
    <span className="select">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open && shown[active] ? `${id}-${shown[active].value}` : undefined}
        required={required}
        disabled={disabled}
        placeholder={(open && text) || placeholder}
        title={open ? undefined : text || undefined}
        value={open ? query : text}
        onFocus={(e) => e.target.select()}
        onBlur={close}
        // Not onClick: a click on the surrounding label (e.g. its hint) only focuses.
        onMouseDown={(e) => {
          if (e.button !== 0) return
          if (!open) show()
          else if (!query) close()
        }}
        onChange={(e) => {
          const typed = e.target.value
          if (!open) return show(e.nativeEvent.data ?? typed) // only what was typed, not the old name
          setQuery(typed)
          setCursor(typed.trim() ? 0 : start)
        }}
        onKeyDown={onKeyDown}
      />
      <NavArrowDown aria-hidden="true" />
      {open && (
        <span
          id={`${id}-list`}
          className={`select-list ${above ? 'above' : ''}`}
          role="listbox"
          aria-label={label}
          ref={listRef}
          onMouseDown={(e) => e.preventDefault()} // keep the focus in the field
          onClick={(e) => e.preventDefault()} // don't activate the surrounding label
        >
          {shown.map((o, i) => (
            <span
              key={o.value}
              id={`${id}-${o.value}`}
              className={`select-option ${isCurrent(o) ? 'current' : ''}`}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => i !== active && setCursor(i)}
              onClick={() => choose(o)}
            >
              {o.label}
            </span>
          ))}
          {shown.length === 0 && <span className="select-empty">{query ? 'No matches' : 'Nothing to select'}</span>}
        </span>
      )}
    </span>
  )
})

export default Select
