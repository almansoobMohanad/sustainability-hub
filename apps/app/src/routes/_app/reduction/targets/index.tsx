import { createFileRoute } from '@tanstack/react-router'
import { TargetsPage } from '@/features/targets/targets-page'

/*
  "/reduction/targets": the company's reduction targets. Everyone in the
  company can open it (Members read; the page shows the actions each role may
  take, and the API checks them again).
*/
export const Route = createFileRoute('/_app/reduction/targets/')({
  head: () => ({ meta: [{ title: 'Targets · Sustainability Hub' }] }),
  component: TargetsPage,
})
