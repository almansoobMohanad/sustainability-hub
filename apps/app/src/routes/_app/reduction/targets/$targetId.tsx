import { createFileRoute } from '@tanstack/react-router'
import { TargetPage } from '@/features/targets/target-page'

/*
  "/reduction/targets/<id>": one target with its progress. Keyed by id, so
  another target starts with closed dialogs and the chart view.
*/
export const Route = createFileRoute('/_app/reduction/targets/$targetId')({
  head: () => ({ meta: [{ title: 'Target · Sustainability Hub' }] }),
  component: TargetRoute,
})

function TargetRoute() {
  const { targetId } = Route.useParams()
  return <TargetPage key={targetId} targetId={targetId} />
}
