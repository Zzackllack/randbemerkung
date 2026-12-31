import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  Check,
  CircleAlert,
  GitPullRequest,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useState } from 'react'
import { useActor } from '@/components/auth-context'
import { ModeBadge, RunStatusBadge, VerdictBadge } from '@/components/badges'
import { displayError } from '@/lib/errors'
import { formatDateTime, formatModel } from '@/lib/format'
import { overviewQueryOptions } from '@/lib/queries'
import { simulatePr } from '@/server/functions'

export const Route = createFileRoute('/_authenticated/')({
  head: ({ match }) => ({
    meta: [{ title: `Overview · ${match.context.branding.name}` }],
  }),
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(overviewQueryOptions()),
  component: OverviewPage,
  errorComponent: OverviewUnavailable,
})

function OverviewUnavailable() {
  const actor = useActor()
  return (
    <section className="card p-6">
      <h1 className="section-title">Reviewer unavailable</h1>
      <p className="mt-2 text-sm text-muted">
        {actor.role === 'admin'
          ? 'Open Setup to check the private connection and dashboard token.'
          : 'Ask an administrator to check the reviewer connection.'}
      </p>
      <div className="mt-4 flex gap-2">
        {actor.role === 'admin' ? (
          <Link to="/setup" className="btn btn-primary">
            Open setup
          </Link>
        ) : null}
        <button
          className="btn"
          type="button"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      </div>
    </section>
  )
}

function OverviewPage() {
  const actor = useActor()
  const isAdmin = actor.role === 'admin'
  const overview = useSuspenseQuery(overviewQueryOptions()).data
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [simulateNotice, setSimulateNotice] = useState<string | null>(null)

  const simulate = useMutation({
    mutationFn: () => simulatePr(),
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['overview'] }),
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
      ])
      if (result.status === 'queued' && result.runId) {
        await navigate({
          to: '/runs/$runId',
          params: { runId: result.runId },
        })
        return
      }
      setSimulateNotice(
        result.reason === 'installation_not_allowed'
          ? 'The demo installation is not allowed right now. Enable it under Installations first.'
          : `Simulation was ignored: ${result.reason ?? 'unknown reason'}.`,
      )
    },
    onError: (error) => {
      setSimulateNotice(displayError(error, 'Could not simulate a PR.'))
    },
  })

  const { counts, installations, runtime, recentRuns, models } = overview

  return (
    <div className="space-y-7">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="eyebrow">Operator desk</p>
          <h1 className="page-title mt-1">Overview</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            Track reviews and checks across allowed installations.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ModeBadge mode={runtime.mode} />
          {runtime.mode === 'demo' && isAdmin ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={simulate.isPending}
              aria-busy={simulate.isPending}
              onClick={() => {
                setSimulateNotice(null)
                simulate.mutate()
              }}
            >
              {simulate.isPending ? (
                <RefreshCw aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Play aria-hidden="true" className="size-4" />
              )}
              {simulate.isPending ? 'Queuing…' : 'Simulate pull request'}
            </button>
          ) : null}
        </div>
      </header>

      {simulateNotice ? (
        <div role="alert" className="card border-bad/40 p-4 text-sm text-bad">
          {simulateNotice}
        </div>
      ) : null}

      {runtime.mode === 'demo' ? (
        <section className="card findings-rule p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="max-w-2xl">
              <p className="eyebrow">Demo pipeline</p>
              <h2 className="mt-1 font-display text-2xl text-ink">
                Try the whole review flow without GitHub credentials
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                Demo mode uses a stub GitHub gateway and a local agent runner.
                Simulating a PR queues a run, anchors findings against a sample
                diff, records the review result and posts a demo check.
              </p>
              {isAdmin ? (
                <Link to="/setup" className="btn btn-sm mt-4">
                  Set up the GitHub App
                </Link>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2 rounded-lg bg-paper px-3 py-2 text-xs font-medium text-muted">
              <Sparkles aria-hidden="true" className="size-4 text-accent" />
              Seeded runs on first start
            </div>
          </div>
        </section>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total runs"
          value={counts.total}
          detail={`${counts.queued} queued · ${counts.running} running · ${counts.skipped} skipped`}
          icon={<GitPullRequest aria-hidden="true" className="size-4" />}
        />
        <StatCard
          label="Completed"
          value={counts.completed}
          detail="Verdict and check posted"
          icon={<Check aria-hidden="true" className="size-4" />}
        />
        <StatCard
          label="Failed"
          value={counts.failed}
          detail="Check the run for publication details"
          icon={<CircleAlert aria-hidden="true" className="size-4" />}
        />
        <StatCard
          label="Allowed installs"
          value={`${installations.allowed}/${installations.total}`}
          detail="Public installs gated by allowlist"
          icon={<ShieldCheck aria-hidden="true" className="size-4" />}
        />
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)]">
        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <div>
              <h2 className="font-display text-xl text-ink">Recent reviews</h2>
              <p className="mt-0.5 text-xs text-muted">
                Latest runs across installed repositories
              </p>
            </div>
            <Link to="/runs" className="btn btn-sm">
              All reviews
            </Link>
          </div>
          {recentRuns.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="font-display text-xl text-ink">No reviews yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-muted">
                {runtime.mode === 'demo'
                  ? isAdmin
                    ? 'Simulate a pull request to see the pipeline in action.'
                    : 'No reviews yet. An administrator can simulate a demo pull request.'
                  : 'Open a pull request on an allowed installation to start the first review.'}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {recentRuns.map((run) => (
                <li key={run.id}>
                  <Link
                    to="/runs/$runId"
                    params={{ runId: run.id }}
                    className="block px-5 py-4 transition-colors hover:bg-paper/60"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted">
                        {run.repoFullName} #{run.prNumber}
                      </span>
                      <RunStatusBadge status={run.status} />
                      <VerdictBadge verdict={run.verdict} />
                    </div>
                    <p className="mt-1.5 font-medium text-ink">{run.prTitle}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span>{run.prAuthor}</span>
                      <span>·</span>
                      <span>{formatDateTime(run.createdAt)}</span>
                      <span>·</span>
                      <span>{formatModel(run)}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="card p-5">
          <h2 className="font-display text-xl text-ink">Runtime</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <RuntimeRow
              label="Mode"
              value={<ModeBadge mode={runtime.mode} />}
            />
            <RuntimeRow
              label="Agent runner"
              value={
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Server aria-hidden="true" className="size-3.5 text-muted" />
                  {runtime.agentRunner}
                </span>
              }
            />
            <RuntimeRow
              label="GitHub App"
              value={<ConfigFlag ok={runtime.githubAppConfigured} />}
            />
            <RuntimeRow
              label="Webhook receiver"
              value={<ConfigFlag ok={runtime.webhookConfigured} />}
            />
            <RuntimeRow
              label="Models"
              value={
                <span className="text-right text-xs text-muted">
                  {models.join(', ')}
                </span>
              }
            />
          </dl>
          <div className="mt-5 border-t border-line pt-4">
            <p className="text-xs leading-relaxed text-muted">
              Default model and check behaviour live in{' '}
              <Link
                to="/settings"
                className="font-medium text-accent hover:underline"
              >
                Settings
              </Link>
              . Installations need explicit approval before reviews run.
            </p>
          </div>
        </aside>
      </div>
    </div>
  )
}

function StatCard({
  label,
  value,
  detail,
  icon,
}: {
  label: string
  value: string | number
  detail: string
  icon: React.ReactNode
}) {
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between text-muted">
        <span className="text-xs font-semibold uppercase tracking-wider">
          {label}
        </span>
        {icon}
      </div>
      <p className="mt-3 font-display text-4xl leading-none text-ink">
        {value}
      </p>
      <p className="mt-2 text-xs text-muted">{detail}</p>
    </div>
  )
}

function RuntimeRow({
  label,
  value,
}: {
  label: string
  value: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

function ConfigFlag({ ok }: { ok: boolean }) {
  return ok ? (
    <span className="badge badge-good">Configured</span>
  ) : (
    <span className="badge badge-neutral">Not configured</span>
  )
}
