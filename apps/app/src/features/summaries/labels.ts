import { CircleCheck, Clock, RefreshCw, type LucideIcon } from 'lucide-react'
import { AI_PROVIDER_NAMES, isAiProvider } from '@hub/shared/ai'
import { SUMMARY_LANGUAGE_NAMES, splitFigures, type SummaryLanguage, type SummaryStatus } from '@hub/shared/summaries'
import type { Fact, Highlight, Paragraph, SummaryEvent } from './queries'

/* Words and looks of the written emissions summary */

/** Always icon + label. Amber = someone has to do something, as everywhere in the app. */
export const SUMMARY_STATUS_STYLE: Record<
  SummaryStatus,
  { label: string; icon: LucideIcon; pill: string; iconClass: string }
> = {
  to_review: {
    label: 'To review',
    icon: Clock,
    pill: 'bg-amber-50 text-amber-900 ring-amber-300/70 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800',
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
  check_again: {
    label: 'Check again',
    icon: RefreshCw,
    pill: 'bg-amber-50 text-amber-900 ring-amber-300/70 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800',
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
  approved: {
    label: 'Approved',
    icon: CircleCheck,
    pill: 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
}

export const figureValues = (facts: Fact[]) =>
  new Map(facts.flatMap((fact) => (fact.kind === 'figure' ? [[fact.id, fact.value] as const] : [])))

/** The text with its figures, as people read (and copy) it */
export function plainText(paragraphs: Paragraph[], facts: Fact[]) {
  const values = figureValues(facts)
  return paragraphs
    .map(({ text }) =>
      splitFigures(text, values)
        .map((part) => (part.kind === 'figure' ? part.value : part.text))
        .join(''),
    )
    .join('\n\n')
}

/** What someone has to check about a highlighted point */
export function highlightText({ code, detail }: Highlight) {
  switch (code) {
    case 'number_not_in_sources':
      return `"${detail}" isn't in this paragraph's sources.`
    case 'figure_typed_out':
      return `"${detail}" is typed in, so it won't change when the figure does.`
    case 'no_source':
      return 'This paragraph has no source.'
    case 'compliance_claim':
      return 'This could be read as saying that your company meets a standard or law.'
    case 'not_plain_text':
      return 'This contains a link or formatting.'
    case 'english_words':
      return `These English words may need translating: ${detail}. Names can stay as they are.`
    case 'facts_changed':
      return `This has changed: ${detail}. Check that the text still fits.`
    case 'unknown_source':
    case 'unknown_figure':
    case 'figure_not_in_sources':
      return 'This uses something that is no longer one of the sources.'
    default:
      return 'Check this.'
  }
}

/** One line of the history: "drafted it in Malay with AI (Qwen3.8 27B, DeepInfra)" */
export function eventText({ action, details }: SummaryEvent) {
  switch (action) {
    case 'drafted': {
      const language = details.language as SummaryLanguage
      const provider = isAiProvider(details.provider) ? AI_PROVIDER_NAMES[details.provider] : null
      const by = [details.model, provider].filter((part) => typeof part === 'string').join(', ')
      const what = details.revision
        ? 'Asked AI to change the text'
        : `Drafted it in ${SUMMARY_LANGUAGE_NAMES[language] ?? 'another language'} with AI`
      return by ? `${what} (${by})` : what
    }
    case 'draft_used':
      return 'Used the new draft'
    case 'draft_declined':
      return 'Kept the text and dropped the new draft'
    case 'edited':
      return 'Edited the text'
    case 'figures_updated':
      return 'Updated the figures'
    case 'approved': {
      const points = typeof details.confirmed === 'number' ? details.confirmed : 0
      return points > 0 ? `Approved it, after checking ${points} highlighted ${points === 1 ? 'point' : 'points'}` : 'Approved it'
    }
    default:
      return 'Changed it'
  }
}
