import { OWN_FACTOR_LIMITS, tidyText } from '@hub/shared/factors'
import type { ValueInput } from './own-factors'

/* What someone types for an own factor (value-fields.tsx shows the fields), and checking it */

export type ValueDraft = { value: string; year: string; reference: string; notes: string }
export type ValueErrors = Partial<Record<'value' | 'reference', string>>

export const emptyValue = (year = new Date().getFullYear()): ValueDraft => ({
  value: '',
  year: String(year),
  reference: '',
  notes: '',
})

/** "0.74" -> 0.74; null when it's empty or not a number (Number('') would be 0) */
export const toNumber = (text: string) => {
  const value = text.trim() === '' ? NaN : Number(text)
  return Number.isFinite(value) ? value : null
}

/** The value to send, or what is wrong with each field (the API checks the same rules) */
export function checkValue(draft: ValueDraft): { value: ValueInput } | { errors: ValueErrors } {
  const errors: ValueErrors = {}
  const kgCo2ePerUnit = toNumber(draft.value)
  if (kgCo2ePerUnit === null) errors.value = 'Enter the factor as a number, e.g. 0.74'
  else if (kgCo2ePerUnit < 0) errors.value = "A factor can't be negative"
  else if (kgCo2ePerUnit > OWN_FACTOR_LIMITS.maxValue) errors.value = 'That factor looks too large'
  const reference = tidyText(draft.reference)
  if (!reference) errors.reference = 'Say where the value comes from, e.g. a certificate or a report'
  if (kgCo2ePerUnit === null || Object.keys(errors).length > 0) return { errors }
  return { value: { year: Number(draft.year), kgCo2ePerUnit, reference, notes: draft.notes.trim() || null } }
}

/** aria attributes of a field with an error */
export const invalidProps = (id: string, error?: string) =>
  ({ 'aria-invalid': Boolean(error), 'aria-describedby': error ? `${id}-error` : undefined }) as const
