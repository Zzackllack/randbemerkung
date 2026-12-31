import type { RepositoryModel } from '@randbemerkung/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { displayError } from '@/lib/errors'
import { repositoryModelsQueryOptions } from '@/lib/queries'
import { saveRepositoryModel } from '@/server/functions'

interface ModelOptions {
  canAdmin: boolean
  defaultModel: string
  modelIds: string[]
}

export function RepositoryModels(options: ModelOptions) {
  // Keep the global settings form usable during a staggered backend update.
  const repositories = useQuery(repositoryModelsQueryOptions())
  const [search, setSearch] = useState('')
  const filter = search.trim().toLowerCase()
  const matches = repositories.data?.filter((repo) =>
    repo.fullName.toLowerCase().includes(filter),
  )

  return (
    <section className="card p-5 sm:p-6">
      <h2 className="section-title">Repository models</h2>
      <p className="hint mt-1">
        Each repository follows the default unless you pin a model here. Queued
        reviews and retries keep their original model.
      </p>
      {repositories.isPending ? (
        <p className="hint mt-4" role="status">
          Loading repositories…
        </p>
      ) : repositories.isError ? (
        <div className="mt-4 flex items-center gap-3">
          <p role="alert" className="text-sm text-bad">
            Could not load repository models.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void repositories.refetch()}
          >
            Try again
          </button>
        </div>
      ) : repositories.data.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          Repositories appear after the first pull request event from an allowed
          installation.
        </p>
      ) : (
        <>
          {repositories.data.length > 6 || search ? (
            <input
              type="search"
              className="input mt-4 sm:max-w-sm"
              aria-label="Filter repositories"
              placeholder="Filter by owner or repository"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          ) : null}
          {matches?.length === 0 ? (
            <p className="hint mt-4">No matching repositories.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {matches?.map((repo) => (
                <RepositoryModelRow
                  key={`${repo.installationId}/${repo.repositoryId}`}
                  repo={repo}
                  {...options}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function RepositoryModelRow({
  repo,
  canAdmin,
  defaultModel,
  modelIds,
}: ModelOptions & { repo: RepositoryModel }) {
  const { installationId, repositoryId, fullName, model } = repo
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<string>()
  const mutation = useMutation({
    mutationFn: (selected: string) =>
      saveRepositoryModel({
        data: { installationId, repositoryId, model: selected || null },
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(
        repositoryModelsQueryOptions().queryKey,
        (rows) =>
          rows?.map((row) =>
            row.installationId === installationId &&
            row.repositoryId === repositoryId
              ? saved
              : row,
          ),
      )
      setDraft(undefined)
    },
  })

  return (
    <li className="flex flex-col gap-3 py-4 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium wrap-anywhere">
          {fullName}{' '}
          <span className="text-xs font-normal text-muted">
            #{repositoryId}
          </span>
        </p>
        <p className="hint mt-1 wrap-anywhere">
          {model ? 'Pinned' : 'Default'} · <code>{model ?? defaultModel}</code>
        </p>
      </div>
      {canAdmin && draft !== undefined ? (
        <div className="min-w-0 sm:w-1/2">
          <div className="grid grid-cols-[1fr_auto_auto] items-center gap-2">
            <select
              aria-label={`Review model for ${fullName}`}
              className="input col-span-3 min-w-0 lg:col-span-1"
              value={draft}
              disabled={mutation.isPending}
              onChange={(event) => {
                setDraft(event.target.value)
                mutation.reset()
              }}
            >
              <option value="">Use default · {defaultModel}</option>
              {model && !modelIds.includes(model) ? (
                <option value={model}>{model} (current)</option>
              ) : null}
              {modelIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm btn-primary col-start-2"
              disabled={mutation.isPending || draft === (model ?? '')}
              onClick={() => mutation.mutate(draft)}
            >
              {mutation.isPending ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={mutation.isPending}
              onClick={() => setDraft(undefined)}
            >
              Cancel
            </button>
          </div>
          {mutation.isError ? (
            <p role="alert" className="mt-2 text-xs text-bad">
              {displayError(
                mutation.error,
                'Could not save the repository model.',
              )}
            </p>
          ) : null}
        </div>
      ) : canAdmin ? (
        <div className="flex items-center gap-3">
          {mutation.isSuccess ? (
            <span role="status" className="text-xs text-good">
              Saved
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-sm whitespace-nowrap"
            aria-label={`Change model for ${fullName}`}
            onClick={() => {
              mutation.reset()
              setDraft(model ?? '')
            }}
          >
            Change model
          </button>
        </div>
      ) : null}
    </li>
  )
}
