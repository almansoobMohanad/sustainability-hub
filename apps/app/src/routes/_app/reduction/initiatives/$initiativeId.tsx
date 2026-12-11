import { createFileRoute } from '@tanstack/react-router'
import { InitiativePage } from '@/features/initiatives/initiative-page'

/*
  "/reduction/initiatives/<id>": one initiative with its progress log. Keyed by
  id, so another initiative starts with closed dialogs.
*/
export const Route = createFileRoute('/_app/reduction/initiatives/$initiativeId')({
  head: () => ({ meta: [{ title: 'Initiative · Sustainability Hub' }] }),
  component: InitiativeRoute,
})

function InitiativeRoute() {
  const { initiativeId } = Route.useParams()
  return <InitiativePage key={initiativeId} initiativeId={initiativeId} />
}
