/*
 * Search for the command palette (⌘P): matches actions by shortcut or by name.
 * Commands come from commands() in hotkeys.js: { id, label, detail, keys: ['g p', 'Mod+a'], run }.
 */

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** Lower case without accents, so "kalender" finds "Kalender" and "e" finds "é". */
export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const ARROWS = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

/** The keys of a shortcut as shown in <kbd>s: 'g p' → ['g', 'p'], 'Mod+a' → ['⌘A'] or ['Ctrl+A'], 'ArrowLeft' → ['←']. */
export function keyParts(key, mac = isMac()) {
  return key.split(' ').map((part) => (part.startsWith('Mod+') ? (mac ? '⌘' : 'Ctrl+') + part.slice(4).toUpperCase() : ARROWS[part] || part))
}

// What a shortcut can be typed as: "g p" also as "gp", "Mod+a" as "cmd+a", "ctrl+a", "⌘a",
// "ArrowLeft" as "←" or "left".
function keyForms(key) {
  if (ARROWS[key]) return [fold(key), ARROWS[key], fold(key.slice(5))]
  const k = fold(key).replace(/\s+/g, '')
  if (!k.startsWith('mod+')) return [k]
  const rest = k.slice(4)
  return [k, `cmd+${rest}`, `ctrl+${rest}`, `⌘${rest}`, `⌘+${rest}`]
}

/** 0 = the shortcut itself, 1 = a shortcut or name starting with it, 2 = words starting with it, 3 = contains it. */
function score(command, query) {
  const compact = query.replace(/\s+/g, '')
  const forms = command.keys.flatMap(keyForms)
  if (forms.includes(compact)) return 0
  const label = fold(command.label)
  if (label.startsWith(query) || forms.some((f) => f.length > 1 && f.startsWith(compact))) return 1
  const text = `${label} ${fold(command.detail || '')}`
  const words = text.split(/[^\p{L}\p{N}]+/u)
  const tokens = query.split(/\s+/)
  if (tokens.every((t) => words.some((w) => w.startsWith(t)))) return 2
  if (tokens.every((t) => text.includes(t))) return 3
  return null
}

/** The commands matching `query`, best first; an empty query keeps them all in their order. */
export function search(commands, query) {
  const q = fold(query.trim())
  if (!q) return commands
  return commands
    .map((command, i) => ({ command, i, s: score(command, q) }))
    .filter((r) => r.s !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((r) => r.command)
}
