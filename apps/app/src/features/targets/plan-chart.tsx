import { useState } from 'react'
import { waterfallSteps, type TargetPlan, type WaterfallStep } from '@hub/shared/initiatives'
import { cn } from '@hub/ui/lib/utils'
import { useElementWidth } from '@/hooks/use-element-width'
import { ACTUAL_FILL, ESTIMATE_FILL, ESTIMATE_STROKE, PATH_STROKE, SAVING_FILL, tonnesText } from './format'
import { stepDescription } from './plan-text'

/*
  A target's plan as a waterfall, lying on its side so long initiative names
  fit (names on the left in HTML, so they can truncate; bars in one SVG):
  the base year, business-as-usual growth, what each initiative saves, and the
  result in the target year, with the target as a dashed line across.

  Follows the project's data-viz rules: bars at most 24px thick with 4px
  rounded corners; one value axis (t CO2e) with hairline gridlines; told apart
  by form and a legend (in the parent): solid neutral totals, a pale dashed
  bar for the assumed growth, emerald savings, the target dashed; values as
  text in ink colours at the bar ends; hover or keyboard focus on a row shows
  its tooltip and dims the others. The table view lives in the parent.
*/

const ROW = 36
const BAR = 20
const TOP = 22
const AXIS = 24
const RIGHT = 56
const RADIUS = 4

function niceScale(maxValue: number, targetTicks = 4) {
  if (maxValue <= 0) return { max: 1, step: 0.25 }
  const rough = maxValue / targetTicks
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough)!
  return { max: Math.ceil(maxValue / step) * step, step }
}

/** Where a step's bar starts and ends (kg), and the value text at its end */
function extent(step: WaterfallStep) {
  if (step.kind === 'base' || step.kind === 'plan') return { from: 0, to: step.value, text: tonnesText(step.value) }
  const change = step.to - step.from
  return { from: step.from, to: step.to, text: `${change > 0 ? '+' : '−'}${tonnesText(Math.abs(change))}` }
}

export function PlanChart({ plan, baseYear }: { plan: TargetPlan; baseYear: number }) {
  const { ref, width } = useElementWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const steps = waterfallSteps(plan, baseYear)
  const height = TOP + steps.length * ROW + AXIS
  const highest = Math.max(plan.baseKg, plan.bauKg, plan.targetKg)
  const { max, step: tick } = niceScale(highest / 1000)
  const plotW = Math.max(0, width - RIGHT)
  const x = (kg: number) => (Math.max(0, kg) / 1000 / max) * plotW
  const rowY = (index: number) => TOP + index * ROW
  const ticks = Array.from({ length: Math.round(max / tick) + 1 }, (_, index) => index * tick)
  const targetX = x(plan.targetKg)

  return (
    <div className="grid min-w-0 grid-cols-[minmax(5.5rem,30%)_minmax(0,1fr)] gap-x-3">
      {/* Names, row by row (HTML, so long ones truncate) */}
      <ol className="min-w-0" style={{ paddingTop: TOP }} aria-hidden>
        {steps.map((step, index) => (
          <li
            key={index}
            className={cn(
              'flex items-center truncate text-sm transition-opacity duration-150 motion-reduce:transition-none',
              (step.kind === 'base' || step.kind === 'plan') && 'font-medium',
              active !== null && active !== index && 'opacity-35',
            )}
            style={{ height: ROW }}
            title={step.label}
          >
            <span className="truncate">{step.kind === 'base' ? `Base year ${step.label}` : step.label}</span>
          </li>
        ))}
      </ol>

      <div ref={ref} className="relative min-w-0">
        {width > 0 && (
          <svg
            width={width}
            height={height}
            role="group"
            aria-label={`Your plan for ${plan.year} in t CO2e, step by step. Use Tab to move between steps.`}
            className="block overflow-visible"
            onPointerLeave={() => setActive(null)}
          >
            {ticks.map((value) => (
              <g key={value}>
                <line
                  x1={x(value * 1000)}
                  x2={x(value * 1000)}
                  y1={TOP - 4}
                  y2={height - AXIS}
                  className={value === 0 ? 'stroke-foreground/25' : 'stroke-border'}
                  strokeWidth={1}
                  shapeRendering="crispEdges"
                />
                <text x={x(value * 1000)} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[11px] tabular-nums">
                  {value.toLocaleString('en')}
                </text>
              </g>
            ))}

            {steps.map((step, index) => {
              const { from, to } = extent(step)
              const left = x(Math.min(from, to))
              const barW = Math.max(1, Math.abs(x(to) - x(from)))
              const top = rowY(index) + (ROW - BAR) / 2
              const dimmed = active !== null && active !== index
              const next = steps[index + 1]
              const fill =
                step.kind === 'base' || step.kind === 'plan'
                  ? ACTUAL_FILL
                  : step.kind === 'growth'
                    ? `${ESTIMATE_FILL} ${ESTIMATE_STROKE}`
                    : SAVING_FILL
              return (
                <g key={index} className="transition-opacity duration-150 motion-reduce:transition-none" opacity={dimmed ? 0.35 : 1}>
                  <rect
                    x={left}
                    y={top}
                    width={barW}
                    height={BAR}
                    rx={Math.min(RADIUS, barW / 2)}
                    className={fill}
                    strokeWidth={step.kind === 'growth' ? 1.5 : 0}
                    strokeDasharray={step.kind === 'growth' ? '4 3' : undefined}
                  />
                  {/* A hairline from where this bar ends to where the next one starts */}
                  {next && next.kind !== 'plan' ? (
                    <line
                      x1={x(to)}
                      x2={x(to)}
                      y1={top + BAR}
                      y2={rowY(index + 1) + (ROW - BAR) / 2}
                      className="stroke-foreground/30"
                      strokeWidth={1}
                      shapeRendering="crispEdges"
                    />
                  ) : null}
                </g>
              )
            })}

            {/* The target: a dashed line across every row, labelled at the top */}
            <line x1={targetX} x2={targetX} y1={TOP - 6} y2={height - AXIS} className={PATH_STROKE} strokeWidth={2} strokeDasharray="6 4" />
            <text
              x={Math.min(Math.max(targetX, 0), width)}
              y={TOP - 10}
              textAnchor={targetX > width - 70 ? 'end' : targetX < 70 ? 'start' : 'middle'}
              className="fill-foreground text-[11px] font-medium tabular-nums"
            >
              Target {tonnesText(plan.targetKg)}
            </text>

            {/* Values at the bar ends, last, with a halo so the target line doesn't cut through them */}
            {steps.map((step, index) => {
              const { from, to, text } = extent(step)
              const end = x(Math.max(from, to))
              const inside = end + 6 + text.length * 7 > width
              return (
                <text
                  key={`value-${index}`}
                  x={inside ? x(Math.min(from, to)) - 6 : end + 6}
                  y={rowY(index) + ROW / 2}
                  dy="0.32em"
                  textAnchor={inside ? 'end' : 'start'}
                  className={cn(
                    'fill-foreground stroke-background text-[11px] tabular-nums [paint-order:stroke] [stroke-linejoin:round] [stroke-width:4px] transition-opacity duration-150 motion-reduce:transition-none',
                    (step.kind === 'base' || step.kind === 'plan') && 'font-medium',
                  )}
                  opacity={active !== null && active !== index ? 0.35 : 1}
                >
                  {text}
                </text>
              )
            })}

            {/* Hit targets: the whole row, hover + keyboard */}
            {steps.map((step, index) => (
              <rect
                key={`hit-${index}`}
                x={0}
                y={rowY(index)}
                width={width}
                height={ROW}
                fill="transparent"
                tabIndex={0}
                role="img"
                aria-label={stepDescription(step, plan)}
                className="cursor-default outline-none focus-visible:fill-foreground/5"
                onPointerEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              />
            ))}
          </svg>
        )}

        {active !== null && steps[active] ? (
          <div
            aria-hidden
            className="pointer-events-none absolute z-10 w-60 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
            style={{
              top: Math.min(rowY(active) + ROW, height - 40),
              left: Math.max(0, Math.min(width - 240, x(extent(steps[active]).to) - 120)),
            }}
          >
            {stepDescription(steps[active], plan)}
          </div>
        ) : null}
      </div>
    </div>
  )
}
