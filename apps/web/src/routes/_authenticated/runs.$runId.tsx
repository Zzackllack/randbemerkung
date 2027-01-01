import type { StoredFindingDto } from '@randbemerkung/core'
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  CircleAlert,
  ExternalLink,
  FileText,
  RefreshCw,
} from 'lucide-react'
import { useActor } from '@/components/auth-context'
import {
  CheckConclusionBadge,
  RequirementStatusBadge,
  RunStatusBadge,
  SeverityBadge,
  VerdictBadge,
} from '@/components/badges'
import { displayError } from '@/lib/errors'
import {
  formatDateTime,
  formatDuration,
  formatModel,
  mountLineRange,
  prUrl,
  shortSha,
} from '@/lib/format'
import { runQueryOptions } from '@/lib/queries'
import { retryRun } from '@/server/functions'

export const Route = createFileRoute('/_authenticated/runs/$runId')({
  head: ({ match }) => ({
    meta: [{ title: `Review run · ${match.context.branding.name}` }],
  }),
  loader: ({ params, context }) =>
    context.queryClient.ensureQueryData(runQueryOptions(params.runId)),
  component: RunDetailPage,
})

function RunDetailPage() {
  const actor = useActor()
  const canAdmin = actor.role === 'admin'
  const { runId } = Route.useParams()
  const run = useSuspenseQuery(runQueryOptions(runId)).data
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const retry = useMutation({
    mutationFn: () => retryRun({ data: { id: run.id } }),
    onSuccess: async (nextRun) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['runs'] }),
        queryClient.invalidateQueries({ queryKey: ['overview'] }),
      ])
      await navigate({ to: '/runs/$runId', params: { runId: nextRun.id } })
    },
  })

  const isActive = run.status === 'queued' || run.status === 'running'
  const groupedFindings = groupFindings(run.findings)
  const pullUrl = prUrl(run.repoFullName, run.prNumber)

  return (
    <div className="space-y-6">
      <Link
        to="/runs"
        className="inline-flex items-center gap-2 text-sm font-medium text-muted hover:text-ink"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        All reviews
      </Link>

      <header className="card p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <a
              href={pullUrl}
              target="_blank"
              rel="noreferrer"
              className="eyebrow inline-flex items-center gap-1.5 hover:underline"
            >
              {run.repoFullName} #{run.prNumber}
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
            <h1 className="mt-1 font-display text-3xl leading-tight tracking-tight text-ink">
              {run.prTitle}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <RunStatusBadge status={run.status} />
              <VerdictBadge verdict={run.verdict} />
              <CheckConclusionBadge conclusion={run.checkConclusion} />
              <span className="badge badge-neutral">
                trigger: {run.trigger}
              </span>
            </div>
            <p className="mt-3 text-xs text-muted">
              Opened by {run.prAuthor} · queued {formatDateTime(run.createdAt)}{' '}
              · {formatModel(run)}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            {canAdmin ? (
              <button
                type="button"
                className="btn"
                disabled={isActive || retry.isPending}
                aria-busy={retry.isPending}
                onClick={() => retry.mutate()}
              >
                {retry.isPending ? (
                  <RefreshCw
                    aria-hidden="true"
                    className="size-4 animate-spin"
                  />
                ) : (
                  <RefreshCw aria-hidden="true" className="size-4" />
                )}
                Retry review
              </button>
            ) : null}
            <a href={pullUrl} target="_blank" rel="noreferrer" className="btn">
              <ExternalLink aria-hidden="true" className="size-4" />
              Open PR
            </a>
            {run.reviewUrl ? (
              <a
                href={run.reviewUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-primary"
              >
                <ExternalLink aria-hidden="true" className="size-4" />
                View review
              </a>
            ) : null}
          </div>
        </div>
        {retry.isError ? (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad"
          >
            {displayError(retry.error, 'Could not queue a retry.')}
          </p>
        ) : null}
      </header>

      {isActive ? (
        <section className="card findings-rule p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <RefreshCw
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 animate-spin text-accent"
            />
            <div>
              <h2 className="font-display text-xl text-ink">
                {run.status === 'queued'
                  ? 'Waiting in the worker queue'
                  : 'Review agent is working'}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                The page refreshes automatically while the run is in progress.
                GitHub shows a pending check once the worker starts the review.
              </p>
            </div>
          </div>
        </section>
      ) : null}

      {run.protectedMatches.length > 0 ? (
        <section className="card border-warn/40 p-5 sm:p-6">
          <h2 className="font-display text-2xl text-ink">
            Human approval required for protected paths
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Randbemerkung withheld its approval. A maintainer must review and
            approve these files on GitHub. The check reports{' '}
            <code>action_required</code> unless a stronger finding fails it.
          </p>
          <ul className="mt-3 space-y-1.5 text-xs">
            {run.protectedMatches.map((match) => (
              <li
                key={`${match.pattern}:${match.path}`}
                className="font-mono text-ink"
              >
                {match.path}{' '}
                <span className="font-sans text-muted">
                  (pattern <code className="font-mono">{match.pattern}</code>)
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {run.status === 'failed' ? (
        <section className="card border-bad/40 p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <CircleAlert
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 text-bad"
            />
            <div className="min-w-0">
              <h2 className="font-display text-xl text-ink">
                Review failed closed
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                The review did not finish. Check GitHub for any review already
                posted and confirm that the required check is blocking merges.
              </p>
              <pre className="mt-3 overflow-x-auto rounded-lg bg-bad-soft px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-bad">
                {run.error ?? 'Unknown error'}
              </pre>
            </div>
          </div>
        </section>
      ) : null}

      {run.status === 'skipped' ? (
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-2xl text-ink">
            Review skipped by policy
          </h2>
          <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-muted">
            {run.summary ??
              'This pull request did not need an automated review.'}
          </p>
          {canAdmin ? (
            <p className="mt-3 text-sm text-muted">
              Use <strong>Retry review</strong> to review this commit while it
              is still the PR head.
            </p>
          ) : null}
        </section>
      ) : null}

      {run.status === 'completed' ? (
        <section className="card p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-2xl text-ink">Review summary</h2>
            <VerdictBadge verdict={run.verdict} />
          </div>
          <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-ink">
            {run.summary ?? 'No summary was returned.'}
          </p>
          <div className="mt-5 grid gap-3 border-t border-line pt-4 text-xs text-muted sm:grid-cols-2 lg:grid-cols-4">
            <MetaItem
              label="Model used"
              value={run.effectiveModel ?? run.model}
              mono
            />
            <MetaItem label="Trigger" value={run.trigger} />
            <MetaItem label="Started" value={formatDateTime(run.startedAt)} />
            <MetaItem
              label="Duration"
              value={formatDuration(run.startedAt, run.finishedAt)}
            />
          </div>
        </section>
      ) : null}

      {run.standards.rules.length > 0 || run.standards.notes.length > 0 ? (
        <section className="card p-5 sm:p-6">
          <h2 className="font-display text-2xl text-ink">
            Project review standards
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Rules loaded from approved base commit{' '}
            <code className="font-mono text-xs text-ink">
              {run.standards.baseSha
                ? run.standards.baseSha.slice(0, 12)
                : 'unknown'}
            </code>
            . Only versions on the base commit apply, so changes in this pull
            request cannot rewrite the policy used to review it.
          </p>
          {run.standards.rules.length > 0 ? (
            <ul className="mt-4 divide-y divide-line">
              {run.standards.rules.map((rule) => (
                <li
                  key={`${rule.path}:${rule.blobSha}`}
                  className="py-3 first:pt-0 last:pb-0"
                >
                  <code className="font-mono text-xs font-semibold text-ink">
                    {rule.path}
                  </code>
                  <p className="mt-1 text-xs text-muted">
                    Scope: {rule.scope || '/'} · blob{' '}
                    <span className="font-mono">
                      {rule.blobSha.slice(0, 12)}
                    </span>{' '}
                    · {rule.matchedFiles} matching changed{' '}
                    {rule.matchedFiles === 1 ? 'file' : 'files'}
                    {rule.truncated ? ' · truncated to fit prompt budget' : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          {run.standards.notes.length > 0 ? (
            <ul className="mt-3 space-y-1 text-xs text-muted">
              {run.standards.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {run.requirements.length > 0 ? (
        <section className="space-y-3">
          <div>
            <p className="eyebrow">Specification check</p>
            <h2 className="section-title mt-1">Requirements verification</h2>
            <p className="mt-1 text-sm text-muted">
              How the change maps to the PR description and linked GitHub
              issues. Statuses are informational; verdicts and checks come from
              findings and review policy.
            </p>
          </div>
          <div className="card overflow-hidden">
            <ul className="divide-y divide-line">
              {run.requirements.map((item) => (
                <li
                  key={`${item.source}:${item.status}:${item.requirement}`}
                  className="px-5 py-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <RequirementStatusBadge status={item.status} />
                    <span className="font-mono text-xs text-muted">
                      {item.source}
                    </span>
                  </div>
                  <h3 className="mt-2 font-medium text-ink">
                    {item.requirement}
                  </h3>
                  <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap text-muted">
                    {item.evidence}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {run.status !== 'skipped' ? (
        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="eyebrow">Marginalia</p>
              <h2 className="section-title mt-1">
                Findings
                <span className="ml-2 font-sans text-sm font-medium text-muted">
                  {run.findings.length}
                </span>
              </h2>
            </div>
          </div>

          {run.findings.length === 0 ? (
            <div className="card px-5 py-10 text-center">
              <FileText
                aria-hidden="true"
                className="mx-auto size-6 text-muted"
              />
              <p className="mt-3 font-display text-xl text-ink">
                No findings recorded
              </p>
              <p className="mx-auto mt-1 max-w-md text-sm text-muted">
                {run.status === 'completed'
                  ? 'The agent did not attach any inline comments to this change.'
                  : 'Findings appear here once the review has produced a result.'}
              </p>
            </div>
          ) : (
            groupedFindings.map(([path, findings]) => (
              <div key={path} className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-line bg-paper/50 px-5 py-3">
                  <code className="text-xs font-semibold text-ink">{path}</code>
                  <span className="text-xs text-muted">
                    {findings.length}{' '}
                    {findings.length === 1 ? 'finding' : 'findings'}
                  </span>
                </div>
                <ul className="divide-y divide-line">
                  {findings.map((finding) => (
                    <li key={finding.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <SeverityBadge severity={finding.severity} />
                        <span className="font-mono text-xs text-muted">
                          {finding.side === 'LEFT' ? 'left ' : 'right '}
                          {mountLineRange(finding.line, finding.startLine)}
                        </span>
                        <span
                          className={
                            finding.anchored
                              ? 'badge badge-good'
                              : 'badge badge-neutral'
                          }
                        >
                          {finding.anchored
                            ? 'Inline comment'
                            : 'In review body'}
                        </span>
                      </div>
                      {finding.title ? (
                        <h3 className="mt-2 font-medium text-ink">
                          {finding.title}
                        </h3>
                      ) : null}
                      <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap text-muted">
                        {finding.body}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      ) : null}

      <section className="card p-5 sm:p-6">
        <h2 className="font-display text-xl text-ink">Run details</h2>
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <MetaItem label="Run ID" value={run.id} mono />
          <MetaItem
            label="Installation ID"
            value={String(run.installationId)}
          />
          <MetaItem label="Requested model" value={run.model} mono />
          <MetaItem
            label="Reported model"
            value={run.effectiveModel ?? '—'}
            mono
          />
          <MetaItem label="Head SHA" value={shortSha(run.headSha)} mono />
          <MetaItem label="Base SHA" value={shortSha(run.baseSha)} mono />
          <MetaItem
            label="Check run"
            value={run.checkRunId ? String(run.checkRunId) : '—'}
            mono
          />
          <MetaItem label="Started" value={formatDateTime(run.startedAt)} />
          <MetaItem label="Finished" value={formatDateTime(run.finishedAt)} />
          <MetaItem
            label="Duration"
            value={formatDuration(run.startedAt, run.finishedAt)}
          />
        </dl>
      </section>
    </div>
  )
}

function MetaItem({
  label,
  value,
  mono = false,
}: {
  label: string
  value: string
  mono?: boolean
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted">
        {label}
      </dt>
      <dd
        className={
          mono
            ? 'mt-1 truncate font-mono text-xs text-ink'
            : 'mt-1 text-sm text-ink'
        }
        title={value}
      >
        {value}
      </dd>
    </div>
  )
}

function groupFindings(
  findings: StoredFindingDto[],
): Array<[string, StoredFindingDto[]]> {
  const groups = new Map<string, StoredFindingDto[]>()
  for (const finding of findings) {
    const existing = groups.get(finding.path)
    if (existing) existing.push(finding)
    else groups.set(finding.path, [finding])
  }
  return [...groups.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )
}
