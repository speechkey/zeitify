import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { pluginFor, registeredTypes } from '../src/integrations'
import { register } from '../src/integrations/registry'

const task = {
  id: 1,
  reference: 'BWEBMK-6775',
  reference_url: 'https://jira.example.com/browse/BWEBMK-6775',
  metadata: { summary: 'WSDL anpassen', status: 'In Progress', components: 'Backend, SOAP' },
}
const render = (Component, props) => renderToStaticMarkup(<Component {...props} />)

describe('integration plugin registry', () => {
  it('has both Jira plugins, sharing one presentation', () => {
    expect(registeredTypes()).toEqual(expect.arrayContaining(['jira-cloud', 'jira-server']))
    const cloud = pluginFor('jira-cloud')
    const server = pluginFor('jira-server')
    expect([cloud.name, server.name]).toEqual(['Jira Cloud', 'Jira Server'])
    expect(cloud.shortName).toBe('Jira')
    expect(cloud.TaskBadge).toBe(server.TaskBadge)
    expect(cloud.referencePlaceholder).toMatch(/ABC-123/)
  })

  it('falls back to the generic presentation for types without a frontend plugin', () => {
    const p = pluginFor('github')
    expect(p.name).toBe('github')
    expect(p.shortName).toBe('github')
    expect(p.referencePlaceholder).toBe('')
    const html = render(p.MetadataView, { task })
    expect(html).toContain('<dt>components</dt><dd>Backend, SOAP</dd>')
    expect(render(p.TaskBadge, { task })).toContain('href="https://jira.example.com/browse/BWEBMK-6775"')
  })

  it('rejects duplicate and nameless registrations', () => {
    expect(() => register('jira-cloud', { name: 'again' })).toThrow(/twice/)
    expect(() => register('x', {})).toThrow(/needs a name/)
  })
})

describe('Jira presentation', () => {
  const jira = pluginFor('jira-server')

  it('task rows show key, summary and a status chip', () => {
    const html = render(jira.TaskBadge, { task })
    expect(html).toContain('>BWEBMK-6775</a>')
    expect(html).toContain('task-summary">WSDL anpassen<')
    expect(html).toContain('status-chip active">In Progress<')
    expect(render(jira.TaskBadge, { task: { ...task, metadata: { status: 'Erledigt' } } })).toContain('status-chip done')
    expect(render(jira.TaskBadge, { task: { ...task, reference: '' } })).toBe('')
  })

  it('the form shows summary and status first, other fields below', () => {
    const html = render(jira.MetadataView, { task })
    expect(html.indexOf('WSDL anpassen')).toBeLessThan(html.indexOf('components'))
    expect(html).not.toContain('<dt>summary</dt>')
    expect(html).toContain('<dt>components</dt>')
    expect(render(jira.MetadataView, { task: { ...task, metadata: {} } })).toContain('No issue data fetched yet')
  })
})
