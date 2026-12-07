import { createFileRoute } from '@tanstack/react-router'
import { CosiriPage } from '@/features/certifications/cosiri-page'

/*
  "/reports/cosiri": the company's COSIRI assessments and their documents.
  Everyone in the company can open it (Members read and download; the page
  shows the actions each role may take, and the API checks them again).
*/
export const Route = createFileRoute('/_app/reports/cosiri')({
  head: () => ({ meta: [{ title: 'COSIRI · Sustainability Hub' }] }),
  component: CosiriPage,
})
