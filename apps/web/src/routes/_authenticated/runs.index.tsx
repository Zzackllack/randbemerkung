import { type ReviewRunSummaryDto, runStatusSchema } from '@randbemerkung/core'
import { useDebouncedValue } from '@tanstack/react-pacer'
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  type ColumnDef,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { ChevronDown, ChevronsUpDown, ChevronUp, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { useActor } from '@/components/auth-context'
import { RunStatusBadge, VerdictBadge } from '@/components/badges'
import { formatDateTime, formatModel } from '@/lib/format'
import { runsQueryOptions } from '@/lib/queries'

const runsSearchSchema = z.object({
  q: z.string().trim().max(120).optional().catch(undefined),
  status: runStatusSchema.optional().catch(undefined),
})
type RunsSearch = z.infer<typeof runsSearchSchema>

const statusFilters = [
  { value: undefined, label: 'All' },
  { value: 'queued', label: 'Queued' },
  { value: 'running', label: 'Running' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
] as const

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
  },
})

type RunTableFeatures = typeof features

const columns: Array<ColumnDef<RunTableFeatures, ReviewRunSummaryDto>> = [
  {
    id: 'pullRequest',
    accessorFn: (run) =>
      `${run.repoFullName} #${run.prNumber} ${run.prTitle} ${run.prAuthor}`,
    header: () => 'Pull request',
    sortFn: 'alphanumeric',
    cell: ({ row }) => {
      const run = row.original
      return (
        <div className="min-w-[260px] max-w-md">
          <Link
            to="/runs/$runId"
            params={{ runId: run.id }}
            className="font-medium text-ink hover:text-accent hover:underline"
          >
            {run.prTitle}
          </Link>
          <p className="mt-1 font-mono text-xs text-muted">
            {run.repoFullName} #{run.prNumber}
            <span className="font-sans"> · {run.prAuthor}</span>
          </p>
        </div>
      )
    },
  },
  {
    accessorKey: 'status',
    header: () => 'Status',
    sortFn: 'alphanumeric',
    cell: ({ row }) => <RunStatusBadge status={row.original.status} />,
  },
  {
    accessorKey: 'verdict',
    header: () => 'Verdict',
    sortFn: 'alphanumeric',
    cell: ({ row }) => <VerdictBadge verdict={row.original.verdict} />,
  },
  {
    accessorKey: 'model',
    header: () => 'Model',
    sortFn: 'alphanumeric',
    cell: ({ row }) => (
      <span className="font-mono text-xs text-muted">
        {formatModel(row.original)}
      </span>
    ),
  },
  {
    accessorKey: 'trigger',
    header: () => 'Trigger',
    sortFn: 'alphanumeric',
    cell: ({ row }) => (
      <span className="text-xs text-muted">{row.original.trigger}</span>
    ),
  },
  {
    accessorKey: 'createdAt',
    header: () => 'Created',
    sortFn: 'alphanumeric',
    cell: ({ row }) => (
      <span className="whitespace-nowrap text-xs text-muted">
        {formatDateTime(row.original.createdAt)}
      </span>
    ),
  },
]

export const Route = createFileRoute('/_authenticated/runs/')({
  validateSearch: (search): RunsSearch => runsSearchSchema.parse(search),
  head: ({ match }) => ({
    meta: [{ title: `Reviews · ${match.context.branding.name}` }],
  }),
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(runsQueryOptions()),
  component: RunsPage,
})

function RunsPage() {
  const actor = useActor()
  const isAdmin = actor.role === 'admin'
  const runs = useSuspenseQuery(runsQueryOptions()).data
  const search = Route.useSearch()
  const navigate = useNavigate()
  const [queryInput, setQueryInput] = useState(search.q ?? '')
  const [debouncedQuery] = useDebouncedValue(queryInput, { wait: 250 })

  useEffect(() => {
    const next = debouncedQuery.trim()
    if ((search.q ?? '') === next) return
    void navigate({
      to: '/runs',
      search: (previous) => ({
        ...previous,
        q: next === '' ? undefined : next,
      }),
      replace: true,
    })
  }, [debouncedQuery, navigate, search.q])

  const filteredRuns = useMemo(() => {
    const query = (search.q ?? '').toLowerCase()
    return runs.filter((run) => {
      if (search.status && run.status !== search.status) return false
      if (query === '') return true
      const haystack = [
        run.repoFullName,
        run.prTitle,
        run.prAuthor,
        String(run.prNumber),
        run.model,
        run.effectiveModel ?? '',
        run.trigger,
        run.verdict ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(query)
    })
  }, [runs, search.q, search.status])

  const table = useTable({
    key: 'reviews-table',
    features,
    columns,
    data: filteredRuns,
    initialState: {
      sorting: [{ id: 'createdAt', desc: true }],
    },
  })

  const setStatus = (status: RunsSearch['status']) => {
    void navigate({
      to: '/runs',
      search: (previous) => ({ ...previous, status }),
      replace: true,
    })
  }

  const clearFilters = () => {
    setQueryInput('')
    void navigate({
      to: '/runs',
      search: {},
      replace: true,
    })
  }

  const hasFilters = Boolean(search.q || search.status)

  return (
    <div className="space-y-6">
      <header>
        <p className="eyebrow">Review log</p>
        <h1 className="page-title mt-1">Reviews</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          The last 100 review runs with their trigger, model, verdict and check
          outcome. Runs update automatically while one is queued or reviewing.
        </p>
      </header>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full max-w-md">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="Filter by repository, title, author, model…"
            aria-label="Filter reviews"
            className="input pr-9 pl-9"
          />
          {queryInput !== '' ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQueryInput('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted hover:text-ink"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>

        <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
          <legend className="sr-only">Filter by status</legend>
          {statusFilters.map((filter) => {
            const active = search.status === filter.value
            return (
              <button
                key={filter.label}
                type="button"
                onClick={() => setStatus(filter.value)}
                className={active ? 'btn btn-primary btn-sm' : 'btn btn-sm'}
                aria-pressed={active}
              >
                {filter.label}
              </button>
            )
          })}
        </fieldset>
      </div>

      <section className="card overflow-hidden">
        {runs.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-2xl text-ink">No reviews yet</p>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
              {isAdmin
                ? 'Start the reviewer in demo mode and simulate a pull request, or open a PR on an allowed installation in production.'
                : 'Open a PR on an allowed installation to start the first review, or ask an administrator to simulate a demo run.'}
            </p>
            <Link to="/" className="btn btn-primary mt-5">
              Go to overview
            </Link>
          </div>
        ) : filteredRuns.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-2xl text-ink">
              No reviews match these filters
            </p>
            <p className="mt-2 text-sm text-muted">
              Try a different search or reset the filters.
            </p>
            <button type="button" onClick={clearFilters} className="btn mt-5">
              Clear filters
            </button>
          </div>
        ) : (
          <div className="table-shell">
            <table className="data-table">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th key={header.id} scope="col">
                        {header.isPlaceholder ? null : header.column.getCanSort() ? (
                          <button
                            type="button"
                            className="sort-button"
                            onClick={header.column.getToggleSortingHandler()}
                          >
                            <table.FlexRender header={header} />
                            <SortIndicator
                              direction={header.column.getIsSorted()}
                            />
                          </button>
                        ) : (
                          <table.FlexRender header={header} />
                        )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id}>
                    {row.getAllCells().map((cell) => (
                      <td key={cell.id}>
                        <table.FlexRender cell={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="text-xs text-muted">
        Showing {filteredRuns.length} of {runs.length} loaded runs
        {hasFilters ? ' (filters active)' : ''}.
      </p>
    </div>
  )
}

function SortIndicator({ direction }: { direction: false | 'asc' | 'desc' }) {
  if (direction === 'asc') {
    return <ChevronUp aria-hidden="true" className="size-3.5" />
  }
  if (direction === 'desc') {
    return <ChevronDown aria-hidden="true" className="size-3.5" />
  }
  return <ChevronsUpDown aria-hidden="true" className="size-3.5 opacity-50" />
}
