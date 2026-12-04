import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { AI_PROVIDER_NAMES } from '@hub/shared/ai'
import { callAi } from '../ai/call'
import { DraftAnswer, checkDraft, draftPrompt, fillFigures, isBlocking } from '../ai/draft'
import { AI_MODELS, costOf, findModel, highestCost, type AiModel } from '../ai/models'
import { callWithRetries } from '../ai/retry'
import { answerSchema } from '../ai/run'
import { AiError, type AiRequest } from '../ai/types'
import { env } from '../env'
import { COMPARE_CASES, checkExpectations, type CompareCase } from './ai-compare-cases'

/*
  Compares models on made-up companies (ai-compare-cases.ts), before one is
  offered to people:

    pnpm --filter @hub/api ai:compare                 what it would do and cost at most; sends nothing
    pnpm --filter @hub/api ai:compare --run           our AI's model (AI_HUB_PROVIDER + AI_HUB_MODEL)
    ... --run --models anthropic:claude-sonnet-5-5    other models (comma separated, provider:model)
    ... --run --runs 3                                each case 3 times (answers vary)
    ... --max-usd 1                                   never spend more than this (default 0.50)

  Keys come from the environment or apps/api/.env: AI_COMPARE_<PROVIDER>_API_KEY,
  e.g. AI_COMPARE_ANTHROPIC_API_KEY. Our AI's provider also uses AI_HUB_API_KEY.

  The report (apps/api/ai-reports/, git-ignored) shows the automatic checks, the
  time and the cost, and every text, for people to judge. If a model is good
  enough, set its `tested` date in ai/models.ts. It doesn't touch the database.
*/

const MICRO = 1_000_000
const TIMEOUT_MS = 120_000
const MAX_OUTPUT_TOKENS = 4_000

const { values: options } = parseArgs({
  options: {
    run: { type: 'boolean', default: false },
    models: { type: 'string' },
    runs: { type: 'string', default: '1' },
    'max-usd': { type: 'string', default: '0.50' },
  },
})

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const runs = Number(options.runs)
if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail('--runs must be a whole number from 1 to 10')
const maxUsd = Number(options['max-usd'])
if (!(maxUsd > 0 && maxUsd <= 50)) fail('--max-usd must be more than 0 and at most 50')

const models: AiModel[] = options.models
  ? options.models.split(',').map((name) => {
      const [provider, ...id] = name.trim().split(':')
      return (
        findModel(provider, id.join(':')) ??
        fail(`Unknown model "${name.trim()}". Known:\n${AI_MODELS.map((model) => `  ${model.provider}:${model.id}`).join('\n')}`)
      )
    })
  : [
      findModel(env.AI_HUB_PROVIDER, env.AI_HUB_MODEL) ??
        fail(`AI_HUB_PROVIDER "${env.AI_HUB_PROVIDER}" with AI_HUB_MODEL "${env.AI_HUB_MODEL}" isn't in ai/models.ts`),
    ]

const isHubProvider = (model: AiModel) => model.provider === env.AI_HUB_PROVIDER

const settingFor = (model: AiModel) =>
  isHubProvider(model) ? 'AI_HUB_API_KEY' : `AI_COMPARE_${model.provider.toUpperCase()}_API_KEY`

function keyFor(model: AiModel) {
  const key = process.env[`AI_COMPARE_${model.provider.toUpperCase()}_API_KEY`]?.trim()
  return key || (isHubProvider(model) ? env.AI_HUB_API_KEY : undefined)
}

function requestFor({ task, facts, language, revision }: CompareCase): AiRequest {
  return {
    ...draftPrompt({ task, facts, language, revision }),
    schema: answerSchema('report_draft', DraftAnswer),
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  }
}

/*
  Free plans allow only a few requests a minute, and this sends many in a row.
  A refused request that cost nothing (a rate limit) is waited out and sent
  again: up to 4 times, waiting longer each time (Google's free plan counts
  per minute). Anything that may have cost something is never sent again.
*/
const RATE_LIMIT_WAITS = [20, 40, 60, 60]
async function rateLimited<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send()
    } catch (error) {
      const free = error instanceof AiError && error.code === 'rate_limited' && error.spent === 'nothing'
      if (!free || attempt >= RATE_LIMIT_WAITS.length) throw error
      console.log(`  ${''.padEnd(22)} rate limited: waiting ${RATE_LIMIT_WAITS[attempt]} s, then trying again`)
      await wait(RATE_LIMIT_WAITS[attempt] * 1000)
    }
  }
}

const usd = (micro: number) => `US$${(micro / MICRO).toFixed(4)}`
const nameOf = (model: AiModel) => `${model.label} (${AI_PROVIDER_NAMES[model.provider]})`

// 1. The plan, always
const requests = COMPARE_CASES.map(requestFor)
console.log(`${COMPARE_CASES.length} made-up cases, ${runs === 1 ? 'once' : `${runs} times`} each, with:`)
let highestTotal = 0
for (const model of models) {
  const highest = requests.reduce((total, request) => total + highestCost(model, request), 0) * runs
  highestTotal += highest
  console.log(`  ${nameOf(model).padEnd(36)} at most ${usd(highest)}${keyFor(model) ? '' : '   (no API key set)'}`)
}
console.log(`At most ${usd(highestTotal)} altogether, and it stops before spending more than US$${maxUsd.toFixed(2)}.`)
if (!options.run) {
  console.log('Nothing was sent. Add --run to start.')
  process.exit(0)
}
const withoutKey = models.filter((model) => !keyFor(model))
if (withoutKey.length > 0) {
  const settings = [...new Set(withoutKey.map(settingFor))].map((name) => `  ${name}=your-key`)
  fail(
    [
      '',
      `Nothing was sent: there's no API key for ${withoutKey.map(nameOf).join(', ')}.`,
      `Add this to ${resolve(import.meta.dirname, '../../.env')}, save the file and run the command again:`,
      ...settings,
      "(Keys saved in the app can't be used here.)",
    ].join('\n'),
  )
}

// 2. Run them, one at a time: gentle on rate limits, and the spending stays known
type Outcome = {
  problems: string[]
  /** Must be looked at, but a person may accept it */
  notes: string[]
  seconds: number
  cost: number
  texts: { text: string; sources: string[] }[]
  missing: string[]
}
const results: { model: AiModel; testCase: CompareCase; outcomes: Outcome[] }[] = []
let spent = 0
let stopped = false

run: for (const model of models) {
  console.log(`\n${nameOf(model)}`)
  for (const [index, testCase] of COMPARE_CASES.entries()) {
    const request = requests[index]
    const outcomes: Outcome[] = []
    results.push({ model, testCase, outcomes })
    for (let round = 0; round < runs; round++) {
      const highest = highestCost(model, request)
      if (spent + highest > maxUsd * MICRO) {
        console.log(`Stopped: the next request could go over US$${maxUsd.toFixed(2)}.`)
        stopped = true
        break run
      }
      const outcome: Outcome = { problems: [], notes: [], seconds: 0, cost: 0, texts: [], missing: [] }
      const started = performance.now()
      try {
        const connection = { provider: model.provider, model: model.id, apiKey: keyFor(model)! }
        const answer = await rateLimited(() => callWithRetries(callAi, connection, request, AbortSignal.timeout(TIMEOUT_MS)))
        outcome.cost = costOf(model, answer.usage)
        const draft = DraftAnswer.safeParse(answer.json)
        if (!draft.success) {
          outcome.problems.push("the answer doesn't have the right shape")
        } else {
          for (const issue of checkDraft(draft.data, testCase.facts, { language: testCase.language })) {
            const line = issue.code.replaceAll('_', ' ') + (issue.detail ? `: ${issue.detail}` : '')
            if (isBlocking(issue)) outcome.problems.push(line)
            else outcome.notes.push(line)
          }
          outcome.problems.push(...checkExpectations(draft.data, testCase))
          outcome.texts = draft.data.paragraphs.map(({ text, sources }) => ({
            text: fillFigures(text, testCase.facts),
            sources,
          }))
          outcome.missing = draft.data.missing
        }
      } catch (error) {
        const { code, spent: used, status } =
          error instanceof AiError ? error : new AiError('unavailable', 'unknown')
        outcome.cost = used === 'unknown' ? highest : used === 'nothing' ? 0 : costOf(model, used)
        outcome.problems.push(`no answer: ${code.replaceAll('_', ' ')}${status === null ? '' : ` (HTTP ${status})`}`)
      }
      outcome.seconds = (performance.now() - started) / 1000
      spent += outcome.cost
      outcomes.push(outcome)
      const result = outcome.problems.length > 0 ? 'FAILED' : outcome.notes.length > 0 ? 'check' : 'ok'
      console.log(`  ${testCase.id.padEnd(22)} ${result.padEnd(7)} ${outcome.seconds.toFixed(1).padStart(5)} s  ${[...outcome.problems, ...outcome.notes].join('; ')}`)
    }
  }
}

// 3. The report. Texts from a model are shown in code blocks, so nothing in them is rendered.
const codeBlock = (text: string) => `~~~~text\n${text.replaceAll('~~~~', '~ ~ ~ ~')}\n~~~~`
const average = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0) / (numbers.length || 1)

const lines = [
  '# AI model comparison',
  '',
  `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Made-up companies only. Cost: ${usd(spent)} in total.`,
  ...(stopped ? ['', '**Not finished: it stopped at the spending limit, so models may have different numbers of drafts.**'] : []),
  '',
  '| Model | Drafts | Passed | To check | Failed | Average time | Average cost |',
  '|---|---|---|---|---|---|---|',
  ...models.map((model) => {
    const all = results.filter((result) => result.model === model).flatMap((result) => result.outcomes)
    const failed = all.filter((outcome) => outcome.problems.length > 0).length
    const toCheck = all.filter((outcome) => outcome.problems.length === 0 && outcome.notes.length > 0).length
    return `| ${nameOf(model)} | ${all.length} | ${all.length - failed - toCheck} | ${toCheck} | ${failed} | ${average(all.map((o) => o.seconds)).toFixed(1)} s | ${usd(average(all.map((o) => o.cost)))} |`
  }),
  '',
  "The checks can't tell whether a text is true to its sources, clear and natural: read the texts, especially the Malay ones.",
]
for (const testCase of COMPARE_CASES) {
  lines.push('', `## ${testCase.id} (${testCase.language === 'ms' ? 'Malay' : 'English'})`, '', testCase.about, '')
  lines.push(`**Task:** ${testCase.task}`, '', '**Facts:**', '')
  if (testCase.revision) {
    const before = testCase.revision.text.map((paragraph) => paragraph.text).join('\n\n')
    lines.push(codeBlock(`Text before:\n${before}\n\nChange request:\n${testCase.revision.request}`), '')
  }
  lines.push(codeBlock(testCase.facts.map((fact) => `${fact.id} (${fact.kind}) ${fact.label}: ${fact.value}`).join('\n')))
  for (const { model, outcomes } of results.filter((result) => result.testCase === testCase)) {
    outcomes.forEach((outcome, round) => {
      lines.push('', `### ${nameOf(model)}${runs > 1 ? `, run ${round + 1}` : ''}`, '')
      if (outcome.problems.length > 0) lines.push(`**Failed:** ${outcome.problems.join('; ')}`, '')
      if (outcome.notes.length > 0) lines.push(`**Check:** ${outcome.notes.join('; ')}`, '')
      const written = outcome.texts.map(({ text, sources }) => `${text}  [${sources.join(', ')}]`).join('\n\n')
      const missing = outcome.missing.map((item) => `- ${item}`).join('\n')
      lines.push(codeBlock(`${written || '(no text)'}\n\nMissing:\n${missing || '(nothing)'}`))
    })
  }
}

const folder = resolve(import.meta.dirname, '../../ai-reports')
mkdirSync(folder, { recursive: true })
const file = resolve(folder, `comparison-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.md`)
writeFileSync(file, lines.join('\n') + '\n')
console.log(`\nSpent about ${usd(spent)}. Report: ${file}`)
