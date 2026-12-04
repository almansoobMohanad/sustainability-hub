import { cn } from '@hub/ui/lib/utils'
import type { IfrsSectionStatus } from '@hub/shared/ifrs'
import { SECTION_STATUS } from './labels'

/** A section's status: tinted pill with icon + label (labels.ts) */
export function SectionStatusPill({ status, className }: { status: IfrsSectionStatus; className?: string }) {
  const style = SECTION_STATUS[status]
  const Icon = style.icon
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        style.pill,
        className,
      )}
    >
      <Icon className={cn('size-3.5', style.iconClass)} strokeWidth={status === 'approved' ? 2.5 : 2} aria-hidden />
      {style.label}
    </span>
  )
}
