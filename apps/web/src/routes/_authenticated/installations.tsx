import type { InstallationDto } from '@randbemerkung/core'
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Building2, ShieldCheck, User } from 'lucide-react'
import { useActor } from '@/components/auth-context'
import { displayError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import {
  installationsQueryOptions,
  repositoryModelsQueryOptions,
  setupQueryOptions,
} from '@/lib/queries'
import { setInstallationAllowed } from '@/server/functions'

export const Route = createFileRoute('/_authenticated/installations')({
  head: ({ match }) => ({
    meta: [{ title: `Installations · ${match.context.branding.name}` }],
  }),
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(installationsQueryOptions()),
  component: InstallationsPage,
})

function InstallationsPage() {
  const actor = useActor()
  const canAdmin = actor.role === 'admin'
  const installations = useSuspenseQuery(installationsQueryOptions()).data
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: (input: { id: number; allowed: boolean }) =>
      setInstallationAllowed({ data: input }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['installations'] }),
        queryClient.invalidateQueries({
          queryKey: repositoryModelsQueryOptions().queryKey,
        }),
        queryClient.invalidateQueries({ queryKey: ['overview'] }),
        queryClient.invalidateQueries({
          queryKey: setupQueryOptions().queryKey,
        }),
      ])
    },
  })

  return (
    <div className="space-y-6">
      <header>
        <p className="eyebrow">Access control</p>
        <h1 className="page-title mt-1">Installations</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Allow reviews only for GitHub accounts you trust. Suspending or
          uninstalling the App stops active reviews. After GitHub lifts a
          suspension, you must approve the installation again.
        </p>
      </header>

      {!canAdmin ? (
        <p className="card px-4 py-3 text-sm text-muted">
          Viewer access is read-only. An administrator can approve or revoke
          installations.
        </p>
      ) : null}

      <section className="card findings-rule p-5">
        <div className="flex items-start gap-3">
          <ShieldCheck
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0 text-accent"
          />
          <div className="text-sm leading-relaxed text-muted">
            <p className="font-medium text-ink">
              Why every installation starts blocked
            </p>
            <p className="mt-1">
              A review runs commands from a checkout and sends code to your
              model provider. Allowing an installation grants review access to
              every repository selected for the App on that account.
            </p>
          </div>
        </div>
      </section>

      {installations.length === 0 ? (
        <section className="card px-6 py-14 text-center">
          <Building2 aria-hidden="true" className="mx-auto size-6 text-muted" />
          <p className="mt-3 font-display text-2xl text-ink">
            No installations yet
          </p>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
            In production, install the GitHub App on an organization or account
            and GitHub will deliver an installation event. In demo mode the
            seeded <code className="text-xs">demo-org</code> installation should
            appear after the reviewer starts.
          </p>
        </section>
      ) : (
        <div className="grid gap-3">
          {installations.map((installation) => (
            <InstallationCard
              key={installation.id}
              installation={installation}
              canAdmin={canAdmin}
              pending={
                mutation.isPending && mutation.variables?.id === installation.id
              }
              onToggle={() =>
                mutation.mutate({
                  id: installation.id,
                  allowed: !installation.allowed,
                })
              }
            />
          ))}
        </div>
      )}

      {mutation.isError ? (
        <p
          role="alert"
          className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad"
        >
          {displayError(mutation.error, 'Could not update the installation.')}
        </p>
      ) : null}
    </div>
  )
}

function InstallationCard({
  installation,
  canAdmin,
  pending,
  onToggle,
}: {
  installation: InstallationDto
  canAdmin: boolean
  pending: boolean
  onToggle: () => void
}) {
  const inactive = installation.state !== 'active'
  const AccountIcon =
    installation.accountType === 'Organization' ? Building2 : User
  return (
    <article className="card flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <AccountIcon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl text-ink">
              {installation.accountLogin}
            </h2>
            <span
              className={
                installation.allowed ? 'badge badge-good' : 'badge badge-warn'
              }
            >
              {installation.state === 'deleted'
                ? 'Uninstalled'
                : installation.state === 'suspended'
                  ? 'Suspended'
                  : installation.allowed
                    ? 'Allowed'
                    : 'Waiting for approval'}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted">
            {installation.accountType} · installation #{installation.id} ·
            updated {formatDateTime(installation.updatedAt)}
          </p>
        </div>
      </div>
      {inactive || !canAdmin ? null : (
        <button
          type="button"
          className={installation.allowed ? 'btn' : 'btn btn-primary'}
          disabled={pending}
          aria-busy={pending}
          onClick={onToggle}
        >
          {pending
            ? 'Updating…'
            : installation.allowed
              ? 'Revoke access'
              : 'Allow reviews'}
        </button>
      )}
    </article>
  )
}
