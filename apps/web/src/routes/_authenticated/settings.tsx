import {
  DEFAULT_PROTECTED_PATHS,
  findingSeveritySchema,
  protectedPathsSchema,
  type ReviewSettings,
} from '@randbemerkung/core'
import type { AnyFieldApi } from '@tanstack/react-form'
import { useForm } from '@tanstack/react-form'
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { Check, Save } from 'lucide-react'
import { useState } from 'react'
import { useActor } from '@/components/auth-context'
import { RepositoryModels } from '@/components/repository-models'
import { displayError } from '@/lib/errors'
import { modelsQueryOptions, settingsQueryOptions } from '@/lib/queries'
import { saveSettings } from '@/server/functions'

export const Route = createFileRoute('/_authenticated/settings')({
  head: ({ match }) => ({
    meta: [{ title: `Settings · ${match.context.branding.name}` }],
  }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(settingsQueryOptions()),
      context.queryClient.ensureQueryData(modelsQueryOptions()),
    ]),
  component: SettingsPage,
})

function SettingsPage() {
  const actor = useActor()
  const canAdmin = actor.role === 'admin'
  const settings = useSuspenseQuery(settingsQueryOptions()).data
  const models = useSuspenseQuery(modelsQueryOptions()).data
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)
  const [resetVersion, setResetVersion] = useState(0)

  const mutation = useMutation({
    mutationFn: (values: ReviewSettings) => saveSettings({ data: values }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(settingsQueryOptions().queryKey, saved)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['overview'] }),
        queryClient.invalidateQueries({ queryKey: ['models'] }),
      ])
    },
  })

  const form = useForm({
    defaultValues: settings,
    onSubmit: async ({ value }) => {
      setMessage(null)
      try {
        const saved = await mutation.mutateAsync(value)
        setMessage({
          kind: 'ok',
          text: `Settings saved. Default model: ${saved.defaultModel}`,
        })
      } catch (error) {
        setMessage({
          kind: 'error',
          text: displayError(error, 'Could not save settings.'),
        })
      }
    },
  })

  const modelIds = [
    ...new Set([
      settings.defaultModel,
      ...models.models.map((model) => model.id),
    ]),
  ]

  return (
    <div className="space-y-6">
      <header>
        <p className="eyebrow">Behaviour</p>
        <div className="flex items-center justify-between gap-3">
          <h1 className="page-title mt-1">Settings</h1>
          {canAdmin ? (
            <Link to="/branding" className="btn btn-sm">
              Edit branding
            </Link>
          ) : null}
        </div>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Choose which pull requests to review, which findings to publish and
          when to block a merge.
        </p>
      </header>

      {!canAdmin ? (
        <p className="card px-4 py-3 text-sm text-muted">
          Viewer access is read-only. An administrator can change settings.
        </p>
      ) : null}

      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (canAdmin) void form.handleSubmit()
        }}
      >
        <fieldset disabled={!canAdmin} className="space-y-5">
          <section className="card p-5 sm:p-6">
            <h2 className="font-display text-2xl text-ink">Review defaults</h2>
            <p className="mt-1 text-xs text-muted">
              Model catalog source:{' '}
              <span className="font-medium">{models.source}</span>
            </p>

            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <form.Field
                name="defaultModel"
                validators={{
                  onChange: ({ value }) =>
                    value.trim() === '' ? 'Select a model' : undefined,
                }}
              >
                {(field) => (
                  <div>
                    <label htmlFor={field.name} className="label">
                      Default review model
                    </label>
                    <select
                      id={field.name}
                      name={field.name}
                      className="input mt-2"
                      value={
                        Number.isNaN(field.state.value) ? '' : field.state.value
                      }
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                    >
                      {modelIds.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                    <FieldError field={field} />
                    <p className="hint mt-2">
                      Models are discovered from <code>MODEL_CATALOG_URL</code>{' '}
                      (OpenAI-compatible <code>/v1/models</code>). Until
                      configured, the list uses <code>AVAILABLE_MODELS</code>{' '}
                      and the default model.
                    </p>
                  </div>
                )}
              </form.Field>

              <form.Field
                name="checkName"
                validators={{
                  onChange: ({ value }) => {
                    const trimmed = value.trim()
                    if (trimmed === '') return 'Check name is required'
                    if (trimmed.length > 64) return 'Use at most 64 characters'
                    return undefined
                  },
                }}
              >
                {(field) => (
                  <div>
                    <label htmlFor={field.name} className="label">
                      Check run name
                    </label>
                    <input
                      id={field.name}
                      name={field.name}
                      className="input mt-2"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                    />
                    <FieldError field={field} />
                    <p className="hint mt-2">
                      The status check shown on pull requests. Changing the
                      dashboard name leaves this check name unchanged.
                    </p>
                  </div>
                )}
              </form.Field>
            </div>
          </section>

          <section className="card p-5 sm:p-6">
            <h2 className="font-display text-2xl text-ink">
              Verdict and triggers
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Drafts, forks and bot authors are skipped by default. Fork reviews
              execute untrusted code, so enable them only with a hardened
              runtime.
            </p>

            <div className="mt-4 divide-y divide-line">
              <form.Field name="blockOnRequestChanges">
                {(field) => (
                  <BooleanField
                    field={field}
                    label="Block merge on request-changes verdicts"
                    description="An explicit request for changes also fails the check. Turn this off to make objections advisory. Findings that meet either threshold still prevent approval."
                  />
                )}
              </form.Field>
              <form.Field name="requestChangesSeverity">
                {(field) => (
                  <SeverityField
                    field={field}
                    label="Request changes at severity"
                    description="With blocking enabled, findings at this level or higher trigger a Request changes review."
                  />
                )}
              </form.Field>
              <form.Field name="failCheckSeverity">
                {(field) => (
                  <SeverityField
                    field={field}
                    label="Fail the check at severity"
                    description="With blocking enabled, findings at this level or higher fail the check. This can differ from the review threshold."
                  />
                )}
              </form.Field>
              <form.Field name="minInlineSeverity">
                {(field) => (
                  <SeverityField
                    field={field}
                    label="Show inline comments from severity"
                    description="Lower-severity findings on changed lines stay on the dashboard. Findings outside the diff go in the review body."
                  />
                )}
              </form.Field>
              <form.Field
                name="maxInlineComments"
                validators={{
                  onChange: ({ value }) =>
                    Number.isInteger(value) && value >= 0 && value <= 50
                      ? undefined
                      : 'Enter a whole number from 0 to 50',
                }}
              >
                {(field) => (
                  <div className="py-4">
                    <label htmlFor={field.name} className="label">
                      Maximum inline comments
                    </label>
                    <input
                      id={field.name}
                      name={field.name}
                      type="number"
                      min={0}
                      max={50}
                      step={1}
                      className="input mt-2 max-w-32"
                      required
                      value={
                        Number.isNaN(field.state.value) ? '' : field.state.value
                      }
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.valueAsNumber)
                      }
                    />
                    <FieldError field={field} />
                    <p className="hint mt-2">
                      Extra eligible findings go in the review body. The
                      dashboard keeps every finding. Set to 0 to put all
                      eligible findings in the body. All findings still count
                      toward enforcement thresholds.
                    </p>
                  </div>
                )}
              </form.Field>
              <form.Field name="reviewDocsOnly">
                {(field) => (
                  <BooleanField
                    field={field}
                    label="Review documentation-only pull requests"
                    description="Turn off to skip automatic reviews for Markdown under docs/ and common root documents such as README.md. Skipped runs get a neutral check. Retry still runs a full review."
                  />
                )}
              </form.Field>
              <form.Field name="reviewDrafts">
                {(field) => (
                  <BooleanField
                    field={field}
                    label="Review draft pull requests"
                    description="Off by default. Draft PRs are reviewed when they become ready for review instead."
                  />
                )}
              </form.Field>
              <form.Field name="reviewForks">
                {(field) => (
                  <BooleanField
                    field={field}
                    label="Review pull requests from forks"
                    description="Off by default because fork authors can influence code executed by the review agent."
                  />
                )}
              </form.Field>
              <form.Field name="reviewBots">
                {(field) => (
                  <BooleanField
                    field={field}
                    label="Review pull requests authored by bots"
                    description="Off by default to avoid automation loops between agents."
                  />
                )}
              </form.Field>
            </div>
          </section>

          <section className="card p-5 sm:p-6">
            <h2 className="font-display text-2xl text-ink">Protected paths</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Pull requests touching these paths are still reviewed and can
              receive inline findings, but Randbemerkung never approves them. It
              posts a comment (or requests changes for strong findings) and sets
              the check to <code>action_required</code> so a maintainer must
              approve on GitHub. This applies even in advisory mode.
            </p>

            <form.Field
              name="protectedPaths"
              validators={{
                onChange: ({ value }) =>
                  protectedPathsSchema.safeParse(value).success
                    ? undefined
                    : 'Use up to 100 globs (max 200 chars each), without leading / or !, backslashes or .. segments',
              }}
            >
              {(field) => (
                <div className="mt-4">
                  <label htmlFor={field.name} className="label">
                    Protected path patterns
                  </label>
                  <ProtectedPathsInput
                    key={resetVersion}
                    id={field.name}
                    value={field.state.value}
                    onValueChange={field.handleChange}
                    onBlur={field.handleBlur}
                  />
                  <FieldError field={field} />
                  <p className="hint mt-2">
                    One glob per line. <code>**</code> crosses directories,{' '}
                    <code>*</code> stays within one segment, and dotfiles are
                    matched. A pattern without <code>/</code> matches only at
                    the repository root (use <code>**/NAME</code> for any
                    directory). Renames check both old and new file names.
                  </p>
                  <p className="hint mt-2">
                    Default policy and ownership protection:{' '}
                    {DEFAULT_PROTECTED_PATHS.join(', ')}. Clear the box to
                    disable protected-path gating.
                  </p>
                </div>
              )}
            </form.Field>
          </section>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          {canAdmin ? (
            <>
              <form.Subscribe
                selector={(state) =>
                  [state.canSubmit, state.isSubmitting] as const
                }
              >
                {([canSubmit, isSubmitting]) => (
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!canSubmit || isSubmitting || mutation.isPending}
                  >
                    {mutation.isPending || isSubmitting ? (
                      <Save
                        aria-hidden="true"
                        className="size-4 animate-pulse"
                      />
                    ) : (
                      <Save aria-hidden="true" className="size-4" />
                    )}
                    {mutation.isPending || isSubmitting
                      ? 'Saving…'
                      : 'Save settings'}
                  </button>
                )}
              </form.Subscribe>
              <button
                type="button"
                className="btn"
                disabled={mutation.isPending}
                aria-busy={mutation.isPending}
                onClick={() => {
                  form.reset()
                  setResetVersion((version) => version + 1)
                  setMessage(null)
                }}
              >
                Reset form
              </button>
            </>
          ) : null}
          {message ? (
            <p
              role={message.kind === 'ok' ? 'status' : 'alert'}
              className={
                message.kind === 'ok'
                  ? 'inline-flex items-center gap-1.5 text-sm text-good'
                  : 'text-sm text-bad'
              }
            >
              {message.kind === 'ok' ? (
                <Check aria-hidden="true" className="size-4" />
              ) : null}
              {message.text}
            </p>
          ) : null}
        </div>
      </form>

      <RepositoryModels
        canAdmin={canAdmin}
        defaultModel={settings.defaultModel}
        modelIds={modelIds}
      />
    </div>
  )
}

function FieldError({ field }: { field: AnyFieldApi }) {
  if (field.state.meta.isValid || !field.state.meta.isTouched) return null
  const errors = field.state.meta.errors
    .map((error) =>
      typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String(error.message)
          : '',
    )
    .filter(Boolean)
  return (
    <p role="alert" className="mt-1.5 text-xs text-bad">
      {errors.join(', ')}
    </p>
  )
}

function BooleanField({
  field,
  label,
  description,
}: {
  field: AnyFieldApi
  label: string
  description: string
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-4">
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-[var(--color-accent)]"
        checked={Boolean(field.state.value)}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.checked)}
      />
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">
          {description}
        </span>
      </span>
    </label>
  )
}

function ProtectedPathsInput({
  id,
  value,
  onValueChange,
  onBlur,
}: {
  id: string
  value: string[]
  onValueChange: (paths: string[]) => void
  onBlur: () => void
}) {
  // Keep the raw textarea text locally so blank lines and a trailing newline
  // do not collapse while an operator is typing a list of globs.
  const [text, setText] = useState(() => value.join('\n'))
  return (
    <textarea
      id={id}
      name={id}
      rows={6}
      className="input mt-2 font-mono text-xs"
      spellCheck={false}
      value={text}
      onBlur={onBlur}
      onChange={(event) => {
        const next = event.target.value
        setText(next)
        onValueChange(
          next
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        )
      }}
    />
  )
}

function SeverityField({
  field,
  label,
  description,
}: {
  field: AnyFieldApi
  label: string
  description: string
}) {
  return (
    <div className="py-4">
      <label htmlFor={field.name} className="label">
        {label}
      </label>
      <select
        id={field.name}
        name={field.name}
        className="input mt-2 max-w-56"
        value={String(field.state.value)}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
      >
        {findingSeveritySchema.options.map((severity) => (
          <option key={severity} value={severity}>
            {severity.charAt(0).toUpperCase() + severity.slice(1)}
          </option>
        ))}
      </select>
      <p className="hint mt-2">{description}</p>
    </div>
  )
}
