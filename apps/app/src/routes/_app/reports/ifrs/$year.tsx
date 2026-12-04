import { createFileRoute, redirect } from '@tanstack/react-router'
import { IFRS_SECTIONS } from '@hub/shared/ifrs'
import { can } from '@hub/shared/permissions'
import { IfrsReportPage } from '@/features/ifrs/report-page'

/*
  "/reports/ifrs/2026?section=governance": the IFRS report of the financial
  year ending in 2026, open at one section (default: the first). Keyed by
  year, so switching reports starts fresh (the autosave sends the last
  changes first).
*/
type ReportSearch = { section?: string }

export const Route = createFileRoute('/_app/reports/ifrs/$year')({
  validateSearch: (search: Record<string, unknown>): ReportSearch => ({
    section: IFRS_SECTIONS.some((section) => section.id === search.section) ? (search.section as string) : undefined,
  }),
  beforeLoad: ({ context: { me } }) => {
    const role = me?.companies.find((company) => company.id === me.activeCompanyId)?.role
    if (!can(role, 'reports', 'update')) throw redirect({ to: '/' })
  },
  head: ({ params }) => ({ meta: [{ title: `IFRS report ${params.year} · Sustainability Hub` }] }),
  component: ReportRoute,
})

function ReportRoute() {
  const { year } = Route.useParams()
  const { section } = Route.useSearch()
  // Anything that isn't a year shows "There is no report for this financial year" (the API answers 404)
  const number = /^\d{4}$/.test(year) ? Number(year) : 0
  return <IfrsReportPage key={number} year={number} sectionId={section} />
}
