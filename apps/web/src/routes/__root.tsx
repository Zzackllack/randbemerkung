import type { QueryClient } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import {
  createRootRouteWithContext,
  type ErrorComponentProps,
  HeadContent,
  Link,
  Outlet,
  Scripts,
} from '@tanstack/react-router'
import { TanStackRouterDevtools } from '@tanstack/react-router-devtools'
import { getAuthState } from '@/server/auth-functions'
import appCss from '@/styles/app.css?url'

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient
}>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Randbemerkung' },
      {
        name: 'description',
        content:
          'Self-hosted AI pull request reviewer with a GitHub App identity, inline review comments, verdicts and blocking checks.',
      },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  headers: () => ({
    'Cache-Control': 'private, no-store',
  }),
  beforeLoad: async () => {
    const authState = await getAuthState()
    return { authState }
  },
  component: RootComponent,
  errorComponent: RootError,
  notFoundComponent: NotFound,
})

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        {import.meta.env.DEV ? (
          <>
            <TanStackRouterDevtools position="bottom-right" />
            <ReactQueryDevtools buttonPosition="bottom-left" />
          </>
        ) : null}
        <Scripts />
      </body>
    </html>
  )
}

function RootError({ error }: ErrorComponentProps) {
  return (
    <RootDocument>
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className="card p-7">
          <p className="eyebrow">Connection problem</p>
          <h1 className="mt-2 font-display text-3xl text-ink">
            Could not load this view
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            {error instanceof Error
              ? error.message
              : 'An unexpected error occurred while loading data.'}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link to="/" className="btn btn-primary">
              Try again
            </Link>
            <button
              type="button"
              className="btn"
              onClick={() => window.location.reload()}
            >
              Reload page
            </button>
          </div>
          <p className="mt-5 text-xs leading-relaxed text-muted">
            Make sure the reviewer backend is running,{' '}
            <code className="rounded bg-paper px-1.5 py-0.5">
              REVIEWER_API_URL
            </code>{' '}
            points at it, and your web auth configuration is valid.
          </p>
        </div>
      </div>
    </RootDocument>
  )
}

function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <div className="card p-7">
        <p className="eyebrow">404</p>
        <h1 className="mt-2 font-display text-3xl text-ink">
          This page is not in the margin
        </h1>
        <p className="mt-3 text-sm text-muted">
          The review or page you were looking for does not exist.
        </p>
        <Link to="/" className="btn btn-primary mt-5">
          Back to overview
        </Link>
      </div>
    </div>
  )
}
