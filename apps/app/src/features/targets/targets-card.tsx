import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@hub/ui/components/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@hub/ui/components/card'
import { coverageText } from './format'
import { targetsQueryOptions } from './queries'
import { TargetProgressBar, TargetStatusPill } from './target-parts'

/*
  The dashboard's view of the reduction targets: the current ones (up to 3),
  each with where it stands. Not shown when the company has no current target,
  so the dashboard stays as it was for companies that don't set any.
*/

const SHOWN = 3

export function TargetsCard({ companyId }: { companyId: string }) {
  const query = useQuery(targetsQueryOptions(companyId))
  const current = query.data?.targets.filter((target) => !target.archivedAt) ?? []
  if (current.length === 0) return null

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>Reduction targets</CardTitle>
          <CardDescription>Verified emissions of complete years against each target&apos;s path</CardDescription>
        </div>
        <Button asChild size="sm" variant="outline" className="rounded-full">
          <Link to="/reduction/targets">{current.length > SHOWN ? `View all ${current.length}` : 'View targets'}</Link>
        </Button>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-5 md:grid-cols-3">
          {current.slice(0, SHOWN).map((target) => (
            <li key={target.id} className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <Link
                  to="/reduction/targets/$targetId"
                  params={{ targetId: target.id }}
                  className="min-w-0 font-medium underline-offset-2 hover:underline"
                >
                  <span className="line-clamp-2">{target.name}</span>
                </Link>
                <TargetStatusPill status={target.progress.status} />
              </div>
              <p className="truncate text-xs text-muted-foreground">{coverageText(target)}</p>
              <TargetProgressBar target={target} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
