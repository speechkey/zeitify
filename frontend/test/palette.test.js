import { describe, expect, it } from 'vitest'
import { keyParts, search } from '../src/palette'

const cmd = (label, keys = [], detail) => ({ id: label, label, keys, detail })
const commands = [
  cmd('Go to Projects', ['g p']),
  cmd('Go to Time entries', ['g e']),
  cmd('New time entry', ['c']),
  cmd('Delete time entry', ['#'], 'Code review · 1:30'),
  cmd('Select all shown entries', ['Mod+a', '* a']),
  cmd('Show calendar', ['v']),
  cmd('Clear the selection', ['* n']),
  cmd('Export CSV'),
  cmd('Kalender öffnen'),
  cmd('Next screen', ['ArrowRight']),
]
const labels = (query) => search(commands, query).map((c) => c.label)

describe('command palette search', () => {
  it('keeps every command in order for an empty query', () => {
    expect(labels('  ')).toEqual(commands.map((c) => c.label))
  })

  it('puts the exact shortcut first', () => {
    expect(labels('c')[0]).toBe('New time entry')
    expect(labels('#')).toEqual(['Delete time entry'])
    expect(labels('g p')[0]).toBe('Go to Projects')
    expect(labels('gp')[0]).toBe('Go to Projects')
    expect(labels('* n')[0]).toBe('Clear the selection')
  })

  it('finds ⌘/Ctrl shortcuts however they are typed', () => {
    for (const q of ['mod+a', 'cmd+a', 'Ctrl+A', '⌘a', '* a']) expect(labels(q)[0]).toBe('Select all shown entries')
  })

  it('ranks name starts before word starts before substrings', () => {
    expect(labels('sh')).toEqual(['Show calendar', 'Select all shown entries'])
    expect(labels('time')).toEqual(['Go to Time entries', 'New time entry', 'Delete time entry'])
    expect(labels('alen')).toEqual(['Show calendar', 'Kalender öffnen'])
  })

  it('matches every word, in any order, also in the detail', () => {
    expect(labels('entry new')).toEqual(['New time entry'])
    expect(labels('delete review')).toEqual(['Delete time entry'])
    expect(labels('export pdf')).toEqual([])
  })

  it('ignores case and accents', () => {
    expect(labels('OFFNEN')).toEqual(['Kalender öffnen'])
    expect(labels('export')).toEqual(['Export CSV'])
  })

  it('formats keys for <kbd>', () => {
    expect(keyParts('g p', false)).toEqual(['g', 'p'])
    expect(keyParts('Mod+a', true)).toEqual(['⌘A'])
    expect(keyParts('Mod+a', false)).toEqual(['Ctrl+A'])
    expect(keyParts('ArrowRight')).toEqual(['→'])
  })

  it('finds arrow keys by symbol or name', () => {
    for (const q of ['→', 'right', 'ArrowRight']) expect(labels(q)[0]).toBe('Next screen')
  })
})
