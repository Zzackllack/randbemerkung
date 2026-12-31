import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ClipboardList,
  GitPullRequest,
  History,
  LayoutDashboard,
  LogOut,
  Settings,
  ShieldCheck,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { authClient } from '@/lib/auth-client'
import { displayError } from '@/lib/errors'
import type { Actor } from '@/server/authz'

const mainLinks = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, exact: true },
  { to: '/runs', label: 'Reviews', icon: GitPullRequest, exact: false },
  {
    to: '/installations',
    label: 'Installations',
    icon: ShieldCheck,
    exact: false,
  },
  { to: '/settings', label: 'Settings', icon: Settings, exact: false },
] as const

export function AppShell({
  actor,
  children,
}: {
  actor: Actor
  children: ReactNode
}) {
  const navigation =
    actor.role === 'admin'
      ? [
          ...mainLinks,
          {
            to: '/audit',
            label: 'Audit',
            icon: History,
            exact: false,
          } as const,
          {
            to: '/setup',
            label: 'Setup',
            icon: ClipboardList,
            exact: false,
          } as const,
        ]
      : mainLinks
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-surface/75 backdrop-blur-sm lg:sticky lg:top-0 lg:flex lg:h-screen">
        <div className="px-5 pt-7 pb-6">
          <Brand />
        </div>
        <nav aria-label="Main navigation" className="flex-1 space-y-1 px-3">
          {navigation.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.exact }}
              className="nav-link"
              activeProps={{ className: 'nav-link nav-link-active' }}
            >
              <item.icon aria-hidden="true" className="size-4" />
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="space-y-3 p-4">
          <SessionBox actor={actor} />
          <div className="border-l-2 border-accent pl-3 text-xs leading-relaxed text-muted">
            A marginal note on every pull request.
          </div>
        </div>
      </aside>

      <header className="border-b border-line bg-surface/85 px-4 py-3 backdrop-blur-sm lg:hidden">
        <div className="flex items-center justify-between gap-4">
          <Brand compact />
          <SessionBox actor={actor} compact />
        </div>
        <nav
          aria-label="Main navigation"
          className={`mt-3 flex justify-between gap-1 overflow-x-auto p-0.5 sm:justify-start ${
            actor.role === 'admin'
              ? 'max-[365px]:grid max-[365px]:grid-cols-3'
              : ''
          }`}
        >
          {navigation.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.exact }}
              className="nav-link shrink-0 flex-col gap-1 px-0.5 py-1.5 text-[11px] sm:flex-row sm:gap-2 sm:px-2.5 sm:text-xs"
              activeProps={{ className: 'nav-link-active' }}
            >
              <item.icon aria-hidden="true" className="size-3.5" />
              {item.label}
            </Link>
          ))}
        </nav>
      </header>

      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 lg:px-10 lg:py-9">
          {children}
        </div>
      </main>
    </div>
  )
}

function SessionBox({
  actor,
  compact = false,
}: {
  actor: Actor
  compact?: boolean
}) {
  const queryClient = useQueryClient()
  const [signingOut, setSigningOut] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    setError(null)
    try {
      const result = await authClient.signOut()
      if (result?.error) {
        setError(result.error.message ?? 'Could not sign out.')
        return
      }
      queryClient.clear()
      window.location.assign('/login')
    } catch (caught) {
      setError(displayError(caught, 'Could not sign out.'))
    } finally {
      setSigningOut(false)
    }
  }

  if (compact) {
    return (
      <div className="flex min-w-0 flex-col items-end gap-1">
        <div className="flex max-w-full min-w-0 items-center gap-2">
          <span
            className="hidden truncate text-xs text-muted sm:block"
            title={actor.email}
          >
            {actor.email}
          </span>
          <span
            className={
              actor.role === 'admin'
                ? 'badge badge-accent'
                : 'badge badge-neutral'
            }
          >
            {actor.role}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-ghost px-2"
            disabled={signingOut}
            aria-busy={signingOut}
            onClick={() => void signOut()}
            aria-label={`Sign out ${actor.email}`}
            title="Sign out"
          >
            <LogOut aria-hidden="true" className="size-4" />
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-bad">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <p className="truncate text-sm font-medium text-ink" title={actor.email}>
        {actor.name || actor.email}
      </p>
      <p className="mt-0.5 truncate text-xs text-muted" title={actor.email}>
        {actor.email}
      </p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span
          className={
            actor.role === 'admin'
              ? 'badge badge-accent'
              : 'badge badge-neutral'
          }
        >
          {actor.role}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={signingOut}
          aria-busy={signingOut}
          onClick={() => void signOut()}
        >
          <LogOut aria-hidden="true" className="size-3.5" />
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-bad">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-sm font-semibold text-white shadow-sm">
        R
      </span>
      <span className="min-w-0">
        <span className="block font-display text-lg leading-none tracking-tight text-ink">
          Randbemerkung
        </span>
        {!compact ? (
          <span className="mt-1 block text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
            PR reviewer
          </span>
        ) : null}
      </span>
    </Link>
  )
}
