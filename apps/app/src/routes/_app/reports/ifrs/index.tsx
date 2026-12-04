import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@hub/shared/permissions'
import { IfrsListPage } from '@/features/ifrs/ifrs-list-page'

/*
  "/reports/ifrs": the company's IFRS S1 and S2 reports. Admins and Managers
  only, like the other reports: Members are sent to the dashboard (the API
  refuses them too).
*/
export const Route = createFileRoute('/_app/reports/ifrs/')({
  beforeLoad: ({ context: { me } }) => {
    const role = me?.companies.find((company) => company.id === me.activeCompanyId)?.role
    if (!can(role, 'reports', 'update')) throw redirect({ to: '/' })
  },
  head: () => ({ meta: [{ title: 'IFRS S1 & S2 · Sustainability Hub' }] }),
  component: IfrsListPage,
})
