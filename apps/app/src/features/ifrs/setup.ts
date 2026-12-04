import type { SetupInput } from './queries'

/** What "New report" starts with: an IFRS S2 report of a company not yet required to report */
export const DEFAULT_SETUP: SetupInput = { type: 's2', nsrfGroup: 'voluntary', firstReport: true, reliefs: [] }

/** Reliefs ticked without a reason */
export const reliefsWithoutReason = (value: SetupInput) =>
  new Set(value.reliefs.filter((use) => use.reason.trim() === '').map((use) => use.relief))

/** The reasons as the API takes them (trimmed) */
export const cleanSetup = (value: SetupInput): SetupInput => ({
  ...value,
  reliefs: value.reliefs.map((use) => ({ ...use, reason: use.reason.trim() })),
})
