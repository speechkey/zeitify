import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import Select from '../src/components/Select'
import { search } from '../src/palette'

const options = [
  { value: '', label: '— none —' },
  { value: 4, label: 'Website' },
  { value: 7, label: 'Büro' },
]
const render = (props) => renderToStaticMarkup(<Select label="Project" options={options} onChange={() => {}} {...props} />)

describe('Select', () => {
  it('shows the name of the selected option, matching ids given as strings', () => {
    expect(render({ value: '4' })).toContain('value="Website"')
    expect(render({ value: '' })).toContain('value="— none —"')
  })

  it('is empty with the placeholder when nothing is selected, so "required" applies', () => {
    const html = render({ value: '', options: options.slice(1), required: true, placeholder: 'Select a project' })
    expect(html).toContain('value=""')
    expect(html).toContain('required=""')
    expect(html).toContain('placeholder="Select a project"')
  })

  it('finds options without keys, ignoring accents, the best match first', () => {
    const find = (labels, q) => search(labels.map((label) => ({ label, keys: [] })), q).map((o) => o.label)
    expect(find(['Website', 'Büro'], 'buro')).toEqual(['Büro'])
    expect(find(['1 minutes', '15 minutes', '5 minutes'], '5')).toEqual(['5 minutes', '15 minutes'])
  })
})
