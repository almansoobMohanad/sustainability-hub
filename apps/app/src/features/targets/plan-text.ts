import type { TargetPlan, WaterfallStep } from '@hub/shared/initiatives'
import { tonnesText } from './format'

/* How a target's plan reads (the waterfall's tooltips, screen-reader labels and table) */

/** "Base year 2022", "Growth to 2030"... for tooltips and screen readers */
export function stepDescription(step: WaterfallStep, plan: TargetPlan) {
  switch (step.kind) {
    case 'base':
      return `Base year ${step.label}: ${tonnesText(step.value)} t CO2e`
    case 'growth':
      return `${step.label} to ${plan.year} (business as usual): ${step.to > step.from ? '+' : '−'}${tonnesText(Math.abs(step.to - step.from))} t, to ${tonnesText(step.to)} t`
    case 'initiative':
      return `${step.label} saves ${tonnesText(step.from - step.to)} t a year, down to ${tonnesText(step.to)} t`
    case 'others':
      return `${step.count} more initiatives save ${tonnesText(step.from - step.to)} t a year, down to ${tonnesText(step.to)} t`
    case 'plan':
      return `With your plan in ${plan.year}: ${tonnesText(step.value)} t CO2e; the target is ${tonnesText(plan.targetKg)} t`
  }
}

