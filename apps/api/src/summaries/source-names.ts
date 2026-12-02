import { sourceLabel } from '@hub/shared/imports'

/*
  Source names as readers (and the AI) should see them. Library names are
  paths from general to specific, e.g. "Business travel- air · Flights ·
  Short-haul, to/from UK · Economy class · With RF". Given those, the AI named
  sources differently every time, copied the path into brackets, or dropped a
  detail that matters ("Peninsular"). So the app writes one name that reads
  well in the middle of a sentence, because the AI often copies it as it is:
  "business flights (short-haul, to/from UK, economy class)".

  The category matters: "Fuels · Liquid fuels · Diesel" and "WTT- fuels ·
  Liquid fuels · Diesel" are different sources (burning diesel, and producing
  and delivering it). Names that would still be the same within one summary
  fall back to the full label (readableSourceNames).
*/

type Style = {
  /** What the source is, in front of the details, e.g. "freight" */
  lead?: string
  /** The first part of the path only groups sources: "Liquid fuels" in "Liquid fuels · Diesel" */
  dropFirst?: boolean
  /** The details are places ("Sabah", "Thailand"): keep their capitals */
  places?: boolean
}

const WELL_TO_TANK: Style = { lead: 'well-to-tank fuel supply' }

/** The UK and Malaysian library categories. Others (a new library) get the category in front. */
const LIBRARY_CATEGORIES: Record<string, Style> = {
  Bioenergy: { dropFirst: true },
  'Business travel- air': { lead: 'business flights', dropFirst: true },
  'Business travel- land': { lead: 'business travel' },
  'Business travel- sea': { lead: 'business travel' },
  'Delivery vehicles': { lead: 'own delivery vehicles' },
  'Freighting goods': { lead: 'freight' },
  Fuels: { dropFirst: true },
  'Heat and steam': { dropFirst: true },
  Homeworking: { lead: 'homeworking', dropFirst: true },
  'Hotel stay': { lead: 'hotel stays', dropFirst: true, places: true },
  'Malaysia electricity': { lead: 'grid electricity', dropFirst: true, places: true },
  'Managed assets- electricity': { lead: 'electricity of managed assets', dropFirst: true, places: true },
  'Managed assets- vehicles': {},
  'Material use': { lead: 'material use' },
  'Passenger vehicles': { lead: 'own vehicles' },
  'Refrigerant & other': { lead: 'refrigerant', dropFirst: true },
  'Transmission and distribution': { lead: 'transmission and distribution losses', places: true },
  'UK electricity': { lead: 'grid electricity', dropFirst: true, places: true },
  'UK electricity for EVs': { lead: 'electricity for electric vehicles' },
  'UK electricity T&D for EVs': { lead: 'transmission and distribution losses of electricity for electric vehicles' },
  'Waste disposal': { lead: 'waste' },
  'Water supply': {},
  'Water treatment': {},
  'WTT- bioenergy': WELL_TO_TANK,
  'WTT- business travel- air': WELL_TO_TANK,
  'WTT- business travel- sea': WELL_TO_TANK,
  'WTT- delivery vehs & freight': WELL_TO_TANK,
  'WTT- fuels': WELL_TO_TANK,
  'WTT- heat and steam': WELL_TO_TANK,
  'WTT- pass vehs & travel- land': WELL_TO_TANK,
  'WTT- UK electricity': { ...WELL_TO_TANK, places: true },
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/*
  Lower case for ordinary words, so a name reads well mid-sentence: "Economy
  class", "Diesel". Names keep their capitals: abbreviations ("UK", "CNG"),
  several capitalised words ("London Underground"), and places in the
  categories that name them ("Sabah", "Peninsular Malaysia").
*/
function sentenceCase(part: string) {
  const [first, ...rest] = part.split(' ')
  const name = rest.length > 0 && rest.every((word) => !/^[a-z]/.test(word))
  return /^[A-Z][a-z]/.test(first) && !name ? part.charAt(0).toLowerCase() + part.slice(1) : part
}

function tidyPart(part: string, places: boolean) {
  const tidy = part
    .replace(/^(?:WTT|T&D)- ?/i, '')
    .replace(/^Electricity: /i, '')
    .replace(/ \((?:by market segment|by size)\)/i, '')
    .trim()
  return places ? tidy : sentenceCase(tidy)
}

/** A detail readers don't need: "With RF" (radiative forcing, a calculation choice) */
const LEFT_OUT = /^With(?:out)? RF$/i

export function readableSourceName({ category, name, own }: { category: string; name: string; own: boolean }) {
  // People named their own sources themselves
  if (own) return `${name} (${category})`
  const style = LIBRARY_CATEGORIES[category] ?? { lead: category }
  const path = name.split(' · ')
  const parts: string[] = []
  const earlier = () => [style.lead ?? '', ...parts].join(' ')
  for (const raw of style.dropFirst && path.length > 1 ? path.slice(1) : path) {
    const part = tidyPart(raw, style.places === true)
    if (part === '' || LEFT_OUT.test(part)) continue
    // Already said: "UK" after "UK electricity (generation)"
    if (new RegExp(`(?:^|\\W)${escapeRegExp(part)}(?:\\W|$)`, 'i').test(earlier())) continue
    parts.push(part)
  }
  const [head, ...details] = style.lead ? [style.lead, ...parts] : parts
  if (head === undefined) return sourceLabel({ category, name })
  return details.length > 0 ? `${head} (${details.join(', ')})` : head
}

/** Readable names for the sources of one summary; never the same name for two of them */
export function readableSourceNames(sources: { category: string; name: string; own: boolean }[]) {
  const names = sources.map(readableSourceName)
  return names.map((name, index) =>
    names.indexOf(name) !== names.lastIndexOf(name) ? sourceLabel(sources[index]) : name,
  )
}
