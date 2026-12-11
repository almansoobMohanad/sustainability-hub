import { describe, expect, test } from 'vitest'
import {
  businessAsUsual,
  countsToward,
  growthProblem,
  initiativeProblem,
  targetPlan,
  waterfallSteps,
  type InitiativeInput,
  type PlanInitiative,
} from './initiatives'

const initiative = (changes: Partial<InitiativeInput> = {}): InitiativeInput => ({
  title: 'Solar panels on the warehouse roof',
  description: null,
  scope: 2,
  kgPerYear: 40_000,
  startYear: 2027,
  status: 'planned',
  progress: 0,
  sourceIds: [],
  assigneeIds: [],
  ...changes,
})

describe('initiative rules', () => {
  test('a filled-in initiative is fine', () => {
    expect(initiativeProblem(initiative())).toBeNull()
  })

  test('each field is checked', () => {
    expect(initiativeProblem(initiative({ title: '  ' }))?.field).toBe('title')
    expect(initiativeProblem(initiative({ title: 'x'.repeat(121) }))?.field).toBe('title')
    expect(initiativeProblem(initiative({ description: 'x'.repeat(2001) }))?.field).toBe('description')
    expect(initiativeProblem(initiative({ scope: 4 as never }))?.field).toBe('scope')
    expect(initiativeProblem(initiative({ kgPerYear: 0 }))?.field).toBe('kgPerYear')
    expect(initiativeProblem(initiative({ kgPerYear: Number.NaN }))?.field).toBe('kgPerYear')
    expect(initiativeProblem(initiative({ kgPerYear: 2e12 }))?.message).toMatch(/more than any company/)
    expect(initiativeProblem(initiative({ startYear: 1989 }))?.field).toBe('startYear')
    expect(initiativeProblem(initiative({ startYear: 2027.5 }))?.field).toBe('startYear')
    expect(initiativeProblem(initiative({ status: 'paused' as never }))?.field).toBe('status')
    expect(initiativeProblem(initiative({ progress: 101 }))?.field).toBe('progress')
    expect(initiativeProblem(initiative({ progress: 12.5 }))?.field).toBe('progress')
    expect(initiativeProblem(initiative({ sourceIds: ['a', 'a'] }))?.field).toBe('sourceIds')
    expect(initiativeProblem(initiative({ sourceIds: Array.from({ length: 21 }, (_, i) => `s${i}`) }))?.field).toBe('sourceIds')
    expect(initiativeProblem(initiative({ assigneeIds: ['a', 'a'] }))?.field).toBe('assigneeIds')
    expect(initiativeProblem(initiative({ assigneeIds: Array.from({ length: 11 }, (_, i) => `p${i}`) }))?.field).toBe('assigneeIds')
  })

  test('growth stays within reason', () => {
    expect(growthProblem(null)).toBeNull()
    expect(growthProblem(3)).toBeNull()
    expect(growthProblem(-50)).toBeNull()
    expect(growthProblem(-51)).toMatch(/-50%/)
    expect(growthProblem(101)).toMatch(/100%/)
    expect(growthProblem(Number.POSITIVE_INFINITY)).not.toBeNull()
  })

  test('an initiative counts toward targets of its scope, unless cancelled', () => {
    expect(countsToward({ scope: 2, status: 'planned' }, [1, 2])).toBe(true)
    expect(countsToward({ scope: 2, status: 'done' }, [2])).toBe(true)
    expect(countsToward({ scope: 3, status: 'in_progress' }, [1, 2])).toBe(false)
    expect(countsToward({ scope: 2, status: 'cancelled' }, [1, 2])).toBe(false)
  })
})

describe('plan', () => {
  const target = { baseKg: 1_000_000, baseYear: 2022, targetYear: 2030, reductionPercent: 42 }
  const items: PlanInitiative[] = [
    { id: 'a', title: 'Solar', kgPerYear: 200_000, startYear: 2026 },
    { id: 'b', title: 'Electric forklifts', kgPerYear: 150_000, startYear: 2030 },
    { id: 'c', title: 'New boiler', kgPerYear: 90_000, startYear: 2031 },
  ]

  test('business as usual grows by the same % every year from the base year', () => {
    expect(businessAsUsual(1000, 2022, null, 2030)).toBe(1000)
    expect(businessAsUsual(1000, 2022, 10, 2024)).toBeCloseTo(1210)
    expect(businessAsUsual(1000, 2022, -10, 2024)).toBeCloseTo(810)
    expect(businessAsUsual(1000, 2022, 10, 2020)).toBe(1000)
  })

  test('without growth: base minus what runs by the target year', () => {
    const plan = targetPlan(target, null, items)
    expect(plan.bauKg).toBe(1_000_000)
    expect(plan.growthKg).toBe(0)
    expect(plan.counted.map((item) => item.id)).toEqual(['a', 'b'])
    expect(plan.later.map((item) => item.id)).toEqual(['c'])
    expect(plan.reductionKg).toBe(350_000)
    expect(plan.planKg).toBe(650_000)
    expect(plan.targetKg).toBeCloseTo(580_000)
    expect(plan.gapKg).toBeCloseTo(70_000)
    expect(plan.reaches).toBe(false)
  })

  test('growth makes the gap bigger; enough savings close it', () => {
    const grown = targetPlan(target, 2, items)
    expect(grown.bauKg).toBeCloseTo(1_000_000 * 1.02 ** 8)
    expect(grown.gapKg).toBeGreaterThan(70_000)
    const enough = targetPlan(target, null, [...items, { id: 'd', title: 'Heat pumps', kgPerYear: 70_000, startYear: 2028 }])
    expect(enough.gapKg).toBeCloseTo(0)
    expect(enough.reaches).toBe(true)
  })

  test('savings larger than the emissions stop at zero', () => {
    const plan = targetPlan(target, null, [{ id: 'a', title: 'Everything', kgPerYear: 5_000_000, startYear: 2025 }])
    expect(plan.planKg).toBe(0)
    expect(plan.reaches).toBe(true)
    const steps = waterfallSteps(plan, 2022)
    expect(steps[1]).toMatchObject({ kind: 'initiative', from: 1_000_000, to: 0 })
  })

  test('the waterfall: base, growth, the largest initiatives, the rest together, the plan', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, title: `Initiative ${i}`, kgPerYear: (8 - i) * 10_000, startYear: 2025 }))
    const plan = targetPlan(target, 1, many)
    const steps = waterfallSteps(plan, 2022)
    expect(steps.map((step) => step.kind)).toEqual([
      'base',
      'growth',
      'initiative',
      'initiative',
      'initiative',
      'initiative',
      'initiative',
      'others',
      'plan',
    ])
    expect(steps[2]).toMatchObject({ id: 'i0', from: plan.bauKg })
    expect(steps[7]).toMatchObject({ kind: 'others', count: 3, label: '3 more' })
    // Each bar starts where the one before ended, and the last one lands on the plan
    const moves = steps.filter((step) => 'from' in step)
    for (let i = 1; i < moves.length; i++) expect(moves[i]!.from).toBeCloseTo(moves[i - 1]!.to)
    expect(moves.at(-1)!.to).toBeCloseTo(plan.planKg)
  })

  test('six initiatives all get a bar; no growth bar without growth', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `i${i}`, title: `I${i}`, kgPerYear: 1000, startYear: 2025 }))
    const steps = waterfallSteps(targetPlan(target, null, six), 2022)
    expect(steps.filter((step) => step.kind === 'initiative')).toHaveLength(6)
    expect(steps.some((step) => step.kind === 'growth' || step.kind === 'others')).toBe(false)
    const shrinking = waterfallSteps(targetPlan(target, -3, six), 2022)
    expect(shrinking[1]).toMatchObject({ kind: 'growth', label: 'Shrinking' })
  })
})
