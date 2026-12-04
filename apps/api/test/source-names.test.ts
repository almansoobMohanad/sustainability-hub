import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { readableSourceName, readableSourceNames } from '../src/summaries/source-names'

const library = (category: string, ...path: string[]) => ({ category, name: path.join(' · '), own: false })

describe('readableSourceName', () => {
  test.each([
    [library('Malaysia electricity', 'Grid electricity', 'Electricity: Peninsular Malaysia'), 'grid electricity (Peninsular Malaysia)'],
    [library('UK electricity', 'Electricity generated', 'Electricity: UK'), 'grid electricity (UK)'],
    [library('Fuels', 'Liquid fuels', 'Diesel (average biofuel blend)'), 'diesel (average biofuel blend)'],
    [library('Fuels', 'Gaseous fuels', 'CNG'), 'CNG'],
    // Not the same source as burning it
    [library('WTT- fuels', 'Liquid fuels', 'Diesel (average biofuel blend)'), 'well-to-tank fuel supply (liquid fuels, diesel (average biofuel blend))'],
    [
      library('Business travel- air', 'Flights', 'Short-haul, to/from UK', 'Economy class', 'With RF'),
      'business flights (short-haul, to/from UK, economy class)',
    ],
    [library('Passenger vehicles', 'Cars (by market segment)', 'Mini', 'Diesel'), 'own vehicles (cars, mini, diesel)'],
    [library('Business travel- land', 'Rail', 'London Underground'), 'business travel (rail, London Underground)'],
    [library('Hotel stay', 'Taiwan, China'), 'hotel stays (Taiwan, China)'],
    // Places keep their capitals, also as one word
    [library('Hotel stay', 'Thailand'), 'hotel stays (Thailand)'],
    [library('Malaysia electricity', 'Grid electricity', 'Electricity: Sabah'), 'grid electricity (Sabah)'],
    [library('WTT- UK electricity', 'WTT- UK electricity (generation)', 'Electricity: UK'), 'well-to-tank fuel supply (UK electricity (generation))'],
    [library('Water supply', 'Water supply'), 'water supply'],
    [library('A new library category', 'Part', 'Detail'), 'A new library category (part, detail)'],
    [{ category: 'Electricity', name: 'Solar PPA, SunCo', own: true }, 'Solar PPA, SunCo (Electricity)'],
  ])('%j -> %s', (source, expected) => {
    expect(readableSourceName(source)).toBe(expected)
  })

  test('gives every source of the built-in libraries a readable name', () => {
    const sources = ['uk-ghg', 'my-grid'].flatMap(
      (code) =>
        JSON.parse(readFileSync(new URL(`../../../packages/db/seed/${code}/sources.json`, import.meta.url), 'utf8')) as {
          category: string
          path: string[]
        }[],
    )
    expect(sources.length).toBeGreaterThan(1_500)
    const byName = new Map<string, string[]>()
    for (const { category, path } of sources) {
      const name = readableSourceName(library(category, ...(path.length > 0 ? path : [category])))
      expect(name, path.join(' · ')).not.toMatch(/·|\bWTT-|\bT&D-|Electricity: |\bRF\b|by market segment|^\s|\s$|: $/)
      byName.set(name, [...(byName.get(name) ?? []), path.join(' · ')])
    }
    // Only flights with and without "RF" get the same name (readableSourceNames handles that)
    const shared = [...byName.values()].filter((paths) => paths.length > 1)
    expect(shared.length).toBeGreaterThan(0)
    for (const paths of shared) expect(paths.every((path) => / · With(?:out)? RF$/.test(path)), paths.join(' | ')).toBe(true)
  })
})

describe('readableSourceNames', () => {
  test('never gives two sources of one summary the same name', () => {
    expect(
      readableSourceNames([
        library('Business travel- air', 'Flights', 'Short-haul, to/from UK', 'Economy class', 'With RF'),
        library('Business travel- air', 'Flights', 'Short-haul, to/from UK', 'Economy class', 'Without RF'),
        library('Fuels', 'Gaseous fuels', 'Natural gas'),
      ]),
    ).toEqual([
      'Business travel- air · Flights · Short-haul, to/from UK · Economy class · With RF',
      'Business travel- air · Flights · Short-haul, to/from UK · Economy class · Without RF',
      'natural gas',
    ])
  })
})
