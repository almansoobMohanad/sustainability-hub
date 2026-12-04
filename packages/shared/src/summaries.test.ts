import { describe, expect, test } from 'vitest'
import { splitFigures } from './summaries'

describe('splitFigures', () => {
  const values = new Map([
    ['F1', '2,406.3 tonnes CO2e'],
    ['F2', '$& 5'],
  ])

  test('separates figures from words', () => {
    expect(splitFigures('Total: {{F1}}, then {{ F2 }}.', values)).toEqual([
      { kind: 'text', text: 'Total: ' },
      { kind: 'figure', id: 'F1', value: '2,406.3 tonnes CO2e' },
      { kind: 'text', text: ', then ' },
      { kind: 'figure', id: 'F2', value: '$& 5' },
      { kind: 'text', text: '.' },
    ])
  })

  test('leaves unknown and broken placeholders as they are', () => {
    expect(splitFigures('{{F9}} and {{F1', values)).toEqual([{ kind: 'text', text: '{{F9}} and {{F1' }])
    expect(splitFigures('', values)).toEqual([])
    expect(splitFigures('{{F1}}', values)).toEqual([{ kind: 'figure', id: 'F1', value: '2,406.3 tonnes CO2e' }])
  })
})
