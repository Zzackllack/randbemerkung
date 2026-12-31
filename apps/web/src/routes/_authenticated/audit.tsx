import { type AuditQuery, auditQuerySchema } from '@randbemerkung/core'
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, RefreshCw } from 'lucide-react'
import { AuditEntry } from '@/components/audit-entry'
import { auditQueryOptions } from '@/lib/queries'

export const Route = createFileRoute('/_authenticated/audit')({
  validateSearch: (search): AuditQuery => auditQuerySchema.parse(search),
  beforeLoad: ({ context }) => {
    if (context.actor.role !== 'admin') throw redirect({ to: '/' })
  },
  loaderDeps: ({ search }) => ({ before: search.before }),
  loader: ({ context, deps }) =>
    context.queryClient.fetchQuery(auditQueryOptions(deps.before)),
  head: ({ match }) => ({
    meta: [{ title: `Audit log · ${match.context.branding.name}` }],
  }),
  component: AuditPage,
})

function AuditPage() {
  const { before } = Route.useSearch()
  const { data, refetch, isFetching, isRefetchError } = useSuspenseQuery(
    auditQueryOptions(before),
  )
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Administration</p>
          <h1 className="page-title mt-1">Audit log</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
            Settings, installation access, model changes and runs queued by
            operators. Newest first.
          </p>
        </div>
        {before ? (
          <Link to="/audit" search={{}} className="btn">
            <ArrowUp className="size-4" aria-hidden="true" /> Latest events
          </Link>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            <RefreshCw
              aria-hidden="true"
              className={
                isFetching ? 'size-4 motion-safe:animate-spin' : 'size-4'
              }
            />
            {isFetching ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </header>
      {isRefetchError ? (
        <p role="alert" className="text-sm text-bad">
          Could not refresh the log. Showing the previous result.
        </p>
      ) : null}
      {data.events.length ? (
        <ol className="card divide-y divide-line">
          {data.events.map((event) => (
            <AuditEntry key={event.id} event={event} />
          ))}
        </ol>
      ) : (
        <div className="card px-6 py-12 text-center">
          <h2 className="section-title">
            {before ? 'No older events' : 'No operator actions yet'}
          </h2>
          {!before ? (
            <p className="mt-2 text-sm text-muted">
              Automatic reviews and seeded demo runs stay in Reviews.
            </p>
          ) : null}
        </div>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-4">
        <p className="hint max-w-lg">
          Actor details come from the dashboard. Private API clients can omit or
          supply these details.
        </p>
        {data.nextBefore !== null ? (
          <Link
            className="btn btn-sm"
            to="/audit"
            search={{ before: data.nextBefore }}
          >
            Older events <ArrowDown className="size-3.5" aria-hidden="true" />
          </Link>
        ) : null}
      </footer>
    </div>
  )
}
