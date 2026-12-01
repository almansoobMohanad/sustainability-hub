/*
  Writes the Malaysian grid electricity factors (packages/db/seed/my-grid), in
  the same format as the UK library, so loadFactorLibrary loads both the same way.

    pnpm --filter @hub/db factors:my-grid

  Source: Energy Commission of Malaysia (Suruhanjaya Tenaga), "Grid Emission
  Factor (GEF) in Malaysia, 2022-2024 (Provisional)", published 23-02-2026.
  The document gives Gg CO2e/GWh, which is the same number as kg CO2e/kWh.

  Good to know:
  - The figures are PROVISIONAL: check them against each new publication (it
    can also revise earlier years), edit VALUES, run this and commit the files.
    Databases reload a changed year by themselves; existing entries keep the
    factor they were calculated with.
  - Per NET generation (gross minus the power plants' own use), so grid losses
    between the power plants and the company aren't included.
  - Sarawak's figures come from Sarawak Energy's reports.
*/
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_URL =
  'https://myenergystats.st.gov.my/documents/d/guest/grid-emission-factor-gef-in-malaysia-2022-2024-provisional-'
const VERSION = 'provisional, 23-02-2026'

/** kg CO2e per kWh */
const VALUES = {
  2022: { 'Peninsular Malaysia': 0.769, Sabah: 0.531, Sarawak: 0.199 },
  2023: { 'Peninsular Malaysia': 0.76, Sabah: 0.545, Sarawak: 0.206 },
  2024: { 'Peninsular Malaysia': 0.74, Sabah: 0.539, Sarawak: 0.199 },
}

const folder = join(dirname(fileURLToPath(import.meta.url)), '../seed/my-grid')
const refOf = (key) => createHash('sha1').update(key).digest('hex').slice(0, 12)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]\n`

const category = 'Malaysia electricity'
const regions = [...new Set(Object.values(VALUES).flatMap((values) => Object.keys(values)))]
const sources = regions.map((region) => {
  const path = ['Grid electricity', `Electricity: ${region}`]
  // Keys are lower case and never change (GRID_SOURCES in @hub/shared/factors uses them)
  const key = ['2', category, ...path].join(' > ').toLowerCase()
  return { ref: refOf(key), key, scope: 2, category, path }
})
const refByRegion = new Map(regions.map((region, index) => [region, sources[index].ref]))

mkdirSync(folder, { recursive: true })
const sourcesContent = lines(sources)
writeFileSync(join(folder, 'sources.json'), sourcesContent)

const sets = Object.entries(VALUES).map(([year, values]) => {
  const factors = Object.entries(values).map(([region, value]) => [refByRegion.get(region), 'kWh', value])
  const file = `factors-${year}.json`
  const content = lines(factors)
  writeFileSync(join(folder, file), content)
  return {
    year: Number(year),
    version: VERSION,
    file,
    factorCount: factors.length,
    contentSha256: sha256(content),
    sourceUrl: SOURCE_URL,
  }
})

const manifest = {
  format: 1,
  publisher: 'Energy Commission of Malaysia (Suruhanjaya Tenaga)',
  title: 'Grid Emission Factor (GEF) in Malaysia, 2022-2024 (Provisional)',
  // The publication states no licence (the site: all rights reserved): credited, and linked to the document
  licence: 'source document',
  licenceUrl: SOURCE_URL,
  sourcesSha256: sha256(sourcesContent),
  sets,
}
writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Wrote ${sources.length} sources and ${sets.length} years to ${folder}`)
