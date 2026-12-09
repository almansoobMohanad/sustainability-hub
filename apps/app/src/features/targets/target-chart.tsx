import { useState } from 'react'
import { plannedPercent, sortedMilestones } from '@hub/shared/targets'
import { useElementWidth } from '@/hooks/use-element-width'
import { ACTUAL_FILL, ACTUAL_SWATCH, PATH_FILL, PATH_STROKE, PATH_SWATCH, reductionText, tonnesText, valueUnit } from './format'
import type { Target } from './queries'

/*
  A target over the years: verified emissions of each complete year as
  columns, and the target's path as a line from the base year through the
  milestones to the target year (flat after it).

  Follows the project's data-viz rules:
  - columns at most 24px wide, 4px rounded tops, square at the baseline
  - one y-axis (tonnes CO2e, or tonnes per unit for an intensity target),
    hairline gridlines, recessive axis text
  - two series told apart by form (column vs line) AND a legend (in the parent)
  - hover or keyboard focus on a year shows one tooltip; other years dim
  - selective direct labels: the base year, the latest year and the target
  - text in ink colours, never the series colours
  The table view lives in the parent.
*/

const HEIGHT = 280
const MARGIN = { top: 28, right: 24, bottom: 28, left: 64 }
const MAX_BAR_WIDTH = 24
const CORNER = 4
const MARKER = 4.5


function niceScale(maxValue: number, targetTicks = 4) {
  if (maxValue <= 0) return { max: 1, step: 0.25 }
  const rough = maxValue / targetTicks
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough)!
  return { max: Math.ceil(maxValue / step) * step, step }
}

function topRoundedRect(x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, h, w / 2)
  return [`M${x},${y + h}`, `V${y + radius}`, `Q${x},${y} ${x + radius},${y}`, `H${x + w - radius}`, `Q${x + w},${y} ${x + w},${y + radius}`, `V${y + h}`, 'Z'].join(' ')
}

const TOOLTIP_WIDTH = 224
const TOOLTIP_HEIGHT = 120

export function TargetChart({ target, thisYear }: { target: Target; thisYear: number }) {
  const { ref, width } = useElementWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const { progress } = target
  const base = progress.base.value

  const lastYear = Math.max(target.targetYear, thisYear - 1)
  const years = Array.from({ length: lastYear - target.baseYear + 1 }, (_, index) => target.baseYear + index)
  const actual = new Map(progress.years.filter((year) => year.value !== null).map((year) => [year.year, year]))
  const valueAt = (year: number) => base * (1 - plannedPercent(target, year) / 100)

  // Values in kg (or kg per unit); the axis shows tonnes
  const highest = Math.max(base, ...[...actual.values()].map((year) => year.value!))
  const { max, step } = niceScale(highest / 1000)
  const plotW = Math.max(0, width - MARGIN.left - MARGIN.right)
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom
  const band = plotW / years.length
  const barW = Math.min(MAX_BAR_WIDTH, band * 0.56)
  const y = (kg: number) => MARGIN.top + plotH - (Math.max(0, kg) / 1000 / max) * plotH
  const centre = (year: number) => MARGIN.left + band * (year - target.baseYear) + band / 2
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, index) => index * step)

  // The path: base -> milestones -> target year, then flat to the chart's end
  const points = [
    { year: target.baseYear, value: base },
    ...sortedMilestones(target.milestones).map((milestone) => ({ year: milestone.year, value: valueAt(milestone.year) })),
    { year: target.targetYear, value: progress.targetValue },
    ...(lastYear > target.targetYear ? [{ year: lastYear, value: progress.targetValue }] : []),
  ]
  const markers = points.slice(1).filter((point) => point.year <= target.targetYear)

  // Label years so they don't collide: every Nth year when bands are narrow
  const labelEvery = Math.ceil(36 / Math.max(1, band))
  const latestYear = progress.latest?.year
  // The target year and the latest year always get a label; the regular ones keep their distance from them
  const pinned = years.flatMap((year, index) => (year === target.targetYear || year === latestYear ? [index] : []))
  const labelled = new Set(pinned)
  years.forEach((_, index) => {
    if (index % labelEvery === 0 && pinned.every((other) => Math.abs(other - index) >= labelEvery)) labelled.add(index)
  })
  const activeYear = active === null ? null : years.find((year) => year === active)
  const activeActual = activeYear === null || activeYear === undefined ? undefined : actual.get(activeYear)

  function tooltipStyle(year: number) {
    const x = centre(year)
    const right = x + barW / 2 + 12
    const left = right + TOOLTIP_WIDTH <= width ? right : x - barW / 2 - 12 - TOOLTIP_WIDTH
    const top = Math.min(y(Math.max(actual.get(year)?.value ?? 0, valueAt(year))), HEIGHT - TOOLTIP_HEIGHT)
    return { left: Math.max(0, left), top: Math.max(0, top - 8) }
  }

  return (
    <div ref={ref} className="relative w-full">
      {width > 0 && (
        <svg
          width={width}
          height={HEIGHT}
          role="group"
          aria-label={`${target.name}: verified emissions per year against the target path, in ${valueUnit(target)}. Use Tab to move between years.`}
          className="block overflow-visible"
          onPointerLeave={() => setActive(null)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={MARGIN.left}
                x2={MARGIN.left + plotW}
                y1={y(tick * 1000)}
                y2={y(tick * 1000)}
                className={tick === 0 ? 'stroke-foreground/25' : 'stroke-border'}
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
              <text x={MARGIN.left - 10} y={y(tick * 1000)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                {tick.toLocaleString('en')}
              </text>
            </g>
          ))}
          <text x={0} y={MARGIN.top - 14} className="fill-muted-foreground text-[11px]">
            {target.kind === 'intensity' && target.metric ? `t CO2e / ${target.metric.unit}` : 't CO2e'}
          </text>

          {years.map((year, index) =>
            labelled.has(index) ? (
              <text key={year} x={centre(year)} y={HEIGHT - 8} textAnchor="middle" className="fill-muted-foreground text-[11px] tabular-nums">
                {year}
              </text>
            ) : null,
          )}

          {/* Verified emissions of complete years */}
          {years.map((year) => {
            const figures = actual.get(year)
            if (!figures) return null
            const top = y(figures.value!)
            const dimmed = active !== null && active !== year
            const labelled = year === target.baseYear || year === latestYear
            return (
              <g key={year} className="transition-opacity duration-150 motion-reduce:transition-none" opacity={dimmed ? 0.35 : 1}>
                <path d={topRoundedRect(centre(year) - barW / 2, top, barW, Math.max(0, y(0) - top), CORNER)} className={ACTUAL_FILL} />
                {labelled && (
                  <text x={centre(year)} y={top - 8} textAnchor="middle" className="fill-foreground text-[11px] font-medium tabular-nums">
                    {tonnesText(figures.value!)}
                  </text>
                )}
              </g>
            )
          })}

          {/* The target path, with a 2px surface ring around its markers */}
          <polyline
            points={points.map((point) => `${centre(point.year)},${y(point.value)}`).join(' ')}
            fill="none"
            className={PATH_STROKE}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeDasharray="6 4"
          />
          {markers.map((point) => (
            <circle
              key={point.year}
              cx={centre(point.year)}
              cy={y(point.value)}
              r={point.year === target.targetYear ? MARKER + 1 : MARKER}
              className={`${PATH_FILL} stroke-background`}
              strokeWidth={2}
            />
          ))}
          <text
            x={Math.min(centre(target.targetYear), MARGIN.left + plotW - 4)}
            y={y(progress.targetValue) - 12}
            textAnchor={centre(target.targetYear) > MARGIN.left + plotW - 60 ? 'end' : 'middle'}
            className="fill-foreground text-[11px] font-medium tabular-nums"
          >
            Target {tonnesText(progress.targetValue)}
          </text>

          {/* Hit targets: the whole year column, hover + keyboard */}
          {years.map((year) => {
            const figures = actual.get(year)
            const planned = valueAt(year)
            const label = figures
              ? `${year}: ${tonnesText(figures.value!)} ${valueUnit(target)}, ${reductionText(figures.reductionPercent!)}; the path asks ${tonnesText(planned)}.`
              : `${year}: the path asks ${tonnesText(planned)} ${valueUnit(target)}; no complete figures.`
            return (
              <rect
                key={`hit-${year}`}
                x={MARGIN.left + band * (year - target.baseYear)}
                y={MARGIN.top}
                width={band}
                height={plotH}
                fill="transparent"
                tabIndex={0}
                role="img"
                aria-label={label}
                className="cursor-default outline-none focus-visible:fill-foreground/5"
                onPointerEnter={() => setActive(year)}
                onFocus={() => setActive(year)}
                onBlur={() => setActive(null)}
              />
            )
          })}
        </svg>
      )}

      {activeYear !== null && activeYear !== undefined && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-10 w-56 rounded-lg border bg-popover px-3 py-2.5 text-popover-foreground shadow-md"
          style={tooltipStyle(activeYear)}
        >
          <p className="text-xs text-muted-foreground">
            {activeYear}
            {activeYear === target.baseYear ? ' · base year' : activeYear === target.targetYear ? ' · target year' : ''}
          </p>
          <ul className="mt-1.5 space-y-1 text-sm">
            <li className="flex items-center gap-2">
              <span className={`size-2.5 rounded-sm ${ACTUAL_SWATCH}`} />
              <span className="font-semibold tabular-nums">{activeActual ? tonnesText(activeActual.value!) : 'No figures'}</span>
              <span className="text-muted-foreground">Verified</span>
            </li>
            <li className="flex items-center gap-2">
              <span className={`h-0.5 w-2.5 rounded-full ${PATH_SWATCH}`} />
              <span className="font-semibold tabular-nums">{tonnesText(valueAt(activeYear))}</span>
              <span className="text-muted-foreground">Target path</span>
            </li>
          </ul>
          {activeActual && activeYear !== target.baseYear && (
            <p className="mt-1.5 border-t pt-1.5 text-xs text-muted-foreground">{reductionText(activeActual.reductionPercent!)} than the base year</p>
          )}
        </div>
      )}
    </div>
  )
}
