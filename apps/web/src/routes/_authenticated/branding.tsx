import { useMutation } from '@tanstack/react-query'
import {
  createFileRoute,
  Link,
  redirect,
  useRouter,
} from '@tanstack/react-router'
import { ArrowLeft, Download, Save, Upload } from 'lucide-react'
import { useState } from 'react'
import { Brand } from '@/components/brand'
import { BrandingHistory } from '@/components/branding-history'
import { cropAvatar, downloadAvatar } from '@/lib/avatar'
import {
  type Branding,
  type BrandingInput,
  brandingSchema,
  DEFAULT_BRANDING,
  ZLB_BRANDING,
} from '@/lib/branding'
import { getBrandingHistory, updateBranding } from '@/server/functions'

export const Route = createFileRoute('/_authenticated/branding')({
  beforeLoad: ({ context }) => {
    if (context.actor.role !== 'admin') throw redirect({ to: '/' })
  },
  loader: () => getBrandingHistory(),
  head: ({ match }) => ({
    meta: [{ title: `Branding · ${match.context.branding.name}` }],
  }),
  component: BrandingPage,
})

function BrandingPage() {
  const { branding } = Route.useRouteContext()
  const history = Route.useLoaderData()
  const router = useRouter()
  const [draft, setDraft] = useState(branding)
  const [rgba, setRgba] = useState<string>()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string>()
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: (data: BrandingInput) => updateBranding({ data }),
    onSuccess: async (result) => {
      await router.invalidate()
      setDraft(result)
      setRgba(undefined)
      setSaved(true)
    },
    onError: () =>
      setError('Could not save branding. Reload the page and try again.'),
  })
  const busy = reading || save.isPending
  const name = brandingSchema.shape.name.safeParse(draft.name)
  const color = brandingSchema.shape.badgeColor.safeParse(draft.badgeColor)
  const preview = {
    ...draft,
    name: name.data ?? branding.name,
    badgeColor: color.data ?? branding.badgeColor,
  }
  const dirty =
    preview.name !== branding.name ||
    preview.badgeColor !== branding.badgeColor ||
    preview.avatar !== branding.avatar
  const valid = name.success && color.success

  function edit(changes: Partial<Branding>, pixels?: string) {
    setError(undefined)
    setSaved(false)
    if ('avatar' in changes) setRgba(pixels)
    setDraft((current) => ({ ...current, ...changes }))
  }

  async function upload(file: File) {
    setSaved(false)
    setReading(true)
    try {
      const result = await cropAvatar(file)
      edit({ avatar: result.preview }, result.rgba)
    } catch {
      setError(
        'Could not read the avatar. Choose a PNG, JPEG or WebP up to 5 MB.',
      )
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <header>
        <Link
          to="/settings"
          className="inline-flex items-center gap-2 text-sm text-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> Settings
        </Link>
        <h1 className="page-title mt-3">Branding</h1>
        <p className="mt-2 text-sm text-muted">
          The name and avatar appear on the public sign-in page and throughout
          the dashboard.
        </p>
      </header>
      <form
        className="card overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || busy || !dirty) return
          setError(undefined)
          const avatar = rgba
            ? { rgba }
            : draft.avatar === null || draft.avatar === 'zlb'
              ? draft.avatar
              : { existing: draft.avatar }
          save.mutate({ ...preview, avatar })
        }}
      >
        <div className="grid md:grid-cols-[1.2fr_1fr]">
          <fieldset disabled={busy} className="min-w-0 space-y-5 p-5 sm:p-6">
            <div>
              <label className="label" htmlFor="brand-name">
                Display name
              </label>
              <input
                id="brand-name"
                className="input mt-2"
                value={draft.name}
                required
                maxLength={40}
                aria-invalid={!name.success}
                onChange={(e) => edit({ name: e.target.value })}
              />
              {!name.success ? (
                <p className="mt-1 text-xs text-bad">
                  Start with a letter or number. Use letters, numbers, spaces or
                  . _ &amp; + -
                </p>
              ) : null}
            </div>
            <div>
              <label className="label" htmlFor="brand-color">
                Badge color
              </label>
              <div className="mt-2 flex items-center gap-3">
                <input
                  type="color"
                  aria-label="Pick badge color"
                  className="size-10 shrink-0 cursor-pointer"
                  value={preview.badgeColor}
                  onChange={(e) => edit({ badgeColor: e.target.value })}
                />
                <input
                  id="brand-color"
                  className="input font-mono"
                  maxLength={7}
                  value={draft.badgeColor}
                  aria-invalid={!color.success}
                  onChange={(e) => edit({ badgeColor: e.target.value })}
                />
              </div>
              {!color.success ? (
                <p className="mt-1 text-xs text-bad">
                  Use a six-digit hex color such as #24486e.
                </p>
              ) : null}
            </div>
            <div>
              <p className="label">Avatar</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="btn btn-sm cursor-pointer focus-within:ring-2 focus-within:ring-accent">
                  <Upload aria-hidden="true" className="size-3.5" />
                  {reading ? 'Reading…' : 'Upload image'}
                  <input
                    type="file"
                    className="sr-only"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) void upload(file)
                    }}
                  />
                </label>
                {draft.avatar ? (
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={() => edit({ avatar: null })}
                  >
                    Use initial
                  </button>
                ) : null}
              </div>
              <p className="hint mt-2">
                PNG, JPEG or WebP up to 5 MB. Images are cropped to a square
                from the center.
              </p>
            </div>
          </fieldset>
          <div className="flex min-w-0 flex-col justify-center gap-5 border-t border-line bg-paper/60 p-5 sm:p-6 md:border-t-0 md:border-l">
            <p className="eyebrow">Sign-in preview</p>
            <div className="rounded-xl border border-line bg-surface px-4 py-6">
              <Brand brand={preview} login />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => edit(ZLB_BRANDING)}
              >
                Use ZLB-Review
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => edit(DEFAULT_BRANDING)}
              >
                Use defaults
              </button>
            </div>
          </div>
        </div>
        <footer className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-4 sm:px-6">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !dirty || !valid}
          >
            <Save className="size-4" aria-hidden="true" />
            {save.isPending ? 'Saving…' : 'Save branding'}
          </button>
          {dirty || !valid ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => edit(branding)}
            >
              Discard
            </button>
          ) : null}
          {saved ? (
            <span role="status" className="text-sm text-good">
              Branding saved.
            </span>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-bad">
              {error}
            </p>
          ) : null}
        </footer>
      </form>
      <section className="card flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
        <div className="max-w-lg">
          <h2 className="section-title">GitHub App identity</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Apply the preview name, avatar and badge color separately in GitHub
            App settings. The check name is managed in{' '}
            <Link to="/settings" className="text-accent underline">
              Settings
            </Link>
            .
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy || !valid}
          onClick={() =>
            void downloadAvatar(preview).catch(() =>
              setError('Could not download the avatar. Try again.'),
            )
          }
        >
          <Download className="size-4" aria-hidden="true" /> Download PNG
        </button>
      </section>
      <BrandingHistory events={history} />
    </div>
  )
}
