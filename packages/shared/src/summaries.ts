/*
  The written emissions summary (dashboard): what the API (which enforces it)
  and the app (the form) both need.
*/

export const SUMMARY_LANGUAGES = ['en', 'ms'] as const
export type SummaryLanguage = (typeof SUMMARY_LANGUAGES)[number]

export const SUMMARY_LANGUAGE_NAMES: Record<SummaryLanguage, string> = { en: 'English', ms: 'Malay' }

/**
 * to_review    someone has to check the text before it's approved
 * approved     checked; the only status in which Members see it
 * check_again  its figures have changed since it was written or approved
 */
export const SUMMARY_STATUSES = ['to_review', 'approved', 'check_again'] as const
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number]

export const SUMMARY_LIMITS = {
  paragraphs: 8,
  paragraphLength: 2_000,
  /** "Make it shorter" */
  requestLength: 300,
} as const

/** Placeholders of figures in a text: {{F1}} */
export const FIGURE_PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g

export type TextPart = { kind: 'text'; text: string } | { kind: 'figure'; id: string; value: string }

/** Splits a text into words and figures, to show figures differently. Unknown placeholders stay text. */
export function splitFigures(text: string, values: Map<string, string>): TextPart[] {
  const parts: TextPart[] = []
  let end = 0
  const addText = (piece: string) => {
    const last = parts.at(-1)
    if (piece === '') return
    if (last?.kind === 'text') last.text += piece
    else parts.push({ kind: 'text', text: piece })
  }
  for (const match of text.matchAll(FIGURE_PLACEHOLDER)) {
    addText(text.slice(end, match.index))
    const value = values.get(match[1])
    if (value === undefined) addText(match[0])
    else parts.push({ kind: 'figure', id: match[1], value })
    end = match.index + match[0].length
  }
  addText(text.slice(end))
  return parts
}
