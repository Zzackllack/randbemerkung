import { Link } from '@tanstack/react-router'
import {
  GitPullRequest,
  LayoutDashboard,
  Settings,
  ShieldCheck,
} from 'lucide-react'
import type { ReactNode } from 'react'

const navigation = [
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

export function AppShell({ children }: { children: ReactNode }) {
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
        <div className="m-4 border-l-2 border-accent pl-3 text-xs leading-relaxed text-muted">
          A marginal note on every pull request.
        </div>
      </aside>

      <header className="border-b border-line bg-surface/85 px-4 py-3 backdrop-blur-sm lg:hidden">
        <div className="flex items-center justify-between gap-4">
          <Brand compact />
        </div>
        <nav
          aria-label="Main navigation"
          className="mt-3 flex gap-1 overflow-x-auto"
        >
          {navigation.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.exact }}
              className="nav-link shrink-0 px-2.5 py-1.5 text-xs"
              activeProps={{
                className:
                  'nav-link nav-link-active shrink-0 px-2.5 py-1.5 text-xs',
              }}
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
