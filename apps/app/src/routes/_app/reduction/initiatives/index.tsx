import { createFileRoute } from '@tanstack/react-router'
import { isInitiativeStatus, type InitiativeStatus } from '@hub/shared/initiatives'
import { InitiativesPage } from '@/features/initiatives/initiatives-page'

/*
  "/reduction/initiatives": the company's reduction initiatives. Everyone in
  the company can open it. Filters live in the URL (?status=done&scope=2&mine=true;
  no status = everything but cancelled), so they survive a reload.
*/
type InitiativesSearch = { status?: InitiativeStatus; scope?: 1 | 2 | 3; mine?: true }

export const Route = createFileRoute('/_app/reduction/initiatives/')({
  validateSearch: (search: Record<string, unknown>): InitiativesSearch => {
    const scope = Number(search.scope)
    return {
      status: isInitiativeStatus(search.status) ? search.status : undefined,
      scope: scope === 1 || scope === 2 || scope === 3 ? scope : undefined,
      mine: search.mine === true || search.mine === 'true' ? true : undefined,
    }
  },
  head: () => ({ meta: [{ title: 'Initiatives · Sustainability Hub' }] }),
  component: InitiativesPage,
})
