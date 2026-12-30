import { createFileRoute, redirect } from '@tanstack/react-router'
import { GitBranch, KeyRound, LogIn, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { authClient } from '@/lib/auth-client'
import { displayError } from '@/lib/errors'
import { sanitizeRedirectPath } from '@/lib/redirect'
import { getLoginConfiguration } from '@/server/auth-functions'

const REDIRECT_STORAGE_KEY = 'randbemerkung.loginRedirect'

const loginSearchSchema = z.object({
  redirect: z.string().max(2048).optional().catch(undefined),
  error: z.string().max(200).optional().catch(undefined),
  error_description: z.string().max(500).optional().catch(undefined),
})

export const Route = createFileRoute('/login')({
  validateSearch: (search) => loginSearchSchema.parse(search),
  head: () => ({
    meta: [{ title: 'Sign in · Randbemerkung' }],
  }),
  beforeLoad: async ({ context, search }) => {
    const redirectPath = sanitizeRedirectPath(search.redirect)
    if (context.authState.status === 'authenticated') {
      throw redirect({ href: redirectPath })
    }
    const loginOptions = await getLoginConfiguration()
    return { loginOptions, redirectPath }
  },
  component: LoginPage,
})

function authErrorMessage(
  error: string | undefined,
  description: string | undefined,
): string | null {
  if (!error) return null
  if (error === 'allowlist_denied') {
    return 'This account is not allowed to use this dashboard. Ask an administrator to add it to the allowlist.'
  }
  if (error === 'email_not_verified') {
    return 'Your identity provider has not verified that email address. Verify it with the provider and try again.'
  }
  if (error === 'access_denied') {
    return 'Sign-in was cancelled or denied by your identity provider.'
  }
  if (error === 'email_not_found') {
    return 'The identity provider did not return an email address. Grant the email scope and try again.'
  }
  if (error === 'unable_to_link_account' || error === 'account_not_linked') {
    return 'An account with this email already exists, but sign-in could not be linked safely. Verify your email or contact an administrator.'
  }
  if (/state/i.test(error)) {
    return 'Your sign-in session expired. Try again.'
  }
  if (description) return description
  return `Sign-in failed (${error}).`
}

function LoginPage() {
  const context = Route.useRouteContext()
  const search = Route.useSearch()
  const { loginOptions, redirectPath } = context
  const authState = context.authState

  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(() =>
    authState.status === 'denied'
      ? null
      : authErrorMessage(search.error, search.error_description),
  )
  const [effectiveRedirect, setEffectiveRedirect] = useState(redirectPath)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  useEffect(() => {
    if (search.redirect || typeof window === 'undefined') return
    const stored = window.sessionStorage.getItem(REDIRECT_STORAGE_KEY)
    if (stored) setEffectiveRedirect(sanitizeRedirectPath(stored))
  }, [search.redirect])

  const noMethods =
    loginOptions.oidc.length === 0 &&
    !loginOptions.github &&
    !loginOptions.localAdminEnabled

  async function signInSocial(providerId: string, label: string) {
    if (busy) return
    setBusy(providerId)
    setMessage(null)
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(REDIRECT_STORAGE_KEY, effectiveRedirect)
      }
      const result = await authClient.signIn.social({
        provider: providerId,
        callbackURL: effectiveRedirect,
        errorCallbackURL: `/login?redirect=${encodeURIComponent(effectiveRedirect)}`,
      })
      if (result?.error) {
        setMessage(result.error.message ?? `Could not start ${label} sign-in.`)
        setBusy(null)
      }
    } catch (error) {
      setMessage(displayError(error, `Could not start ${label} sign-in.`))
      setBusy(null)
    }
  }

  async function signInLocal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy('local')
    setMessage(null)
    try {
      const result = await authClient.signIn.email({
        email,
        password,
        callbackURL: effectiveRedirect,
      })
      if (result?.error) {
        setMessage(
          result.error.status === 403
            ? 'This account is not allowed to use this dashboard.'
            : result.error.message || 'Invalid email or password.',
        )
        setBusy(null)
        return
      }
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(REDIRECT_STORAGE_KEY)
      }
    } catch (error) {
      setMessage(displayError(error, 'Could not sign in.'))
      setBusy(null)
    }
  }

  async function signOutDenied() {
    if (busy) return
    setBusy('signout')
    setMessage(null)
    try {
      const result = await authClient.signOut()
      if (result?.error) {
        setMessage(result.error.message ?? 'Could not sign out.')
        setBusy(null)
        return
      }
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(REDIRECT_STORAGE_KEY)
        window.location.assign('/login')
      }
    } catch (error) {
      setMessage(displayError(error, 'Could not sign out.'))
      setBusy(null)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-sm font-semibold text-white shadow-sm">
            R
          </span>
          <div>
            <p className="font-display text-xl leading-none tracking-tight text-ink">
              Randbemerkung
            </p>
            <p className="mt-1 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
              PR reviewer dashboard
            </p>
          </div>
        </div>

        <section className="card p-6 sm:p-7" aria-busy={busy !== null}>
          <p className="eyebrow">Restricted access</p>
          <h1 className="mt-1 font-display text-3xl text-ink">Sign in</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Use your organization identity provider. Access is limited to
            explicitly allowed users.
          </p>

          {authState.status === 'denied' ? (
            <div
              role="alert"
              className="mt-5 rounded-lg bg-bad-soft px-3 py-3 text-sm text-bad"
            >
              <p>
                {authState.email} is signed in but{' '}
                {authState.reason === 'email_unverified'
                  ? 'its email address is not verified.'
                  : 'is not on the allowlist for this dashboard.'}
              </p>
              <button
                type="button"
                className="btn btn-sm mt-3"
                disabled={busy !== null}
                aria-busy={busy === 'signout'}
                onClick={() => void signOutDenied()}
              >
                {busy === 'signout' ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          ) : null}

          {message ? (
            <div
              role="alert"
              className="mt-5 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad"
            >
              {message}
            </div>
          ) : null}

          {noMethods ? (
            <div
              role="alert"
              className="mt-5 rounded-lg bg-warn-soft px-3 py-3 text-sm text-warn"
            >
              No sign-in method is configured. Set up OIDC, GitHub OAuth, or
              enable the local admin fallback and create an admin account.
            </div>
          ) : (
            <div className="mt-6 space-y-3">
              {loginOptions.oidc.map((provider) => (
                <button
                  key={provider.providerId}
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={busy !== null}
                  aria-busy={busy === provider.providerId}
                  onClick={() =>
                    void signInSocial(provider.providerId, provider.displayName)
                  }
                >
                  <ShieldCheck aria-hidden="true" className="size-4" />
                  {busy === provider.providerId
                    ? 'Redirecting…'
                    : `Continue with ${provider.displayName}`}
                </button>
              ))}

              {loginOptions.github ? (
                <button
                  type="button"
                  className="btn w-full"
                  disabled={busy !== null}
                  aria-busy={busy === 'github'}
                  onClick={() => void signInSocial('github', 'GitHub')}
                >
                  <GitBranch aria-hidden="true" className="size-4" />
                  {busy === 'github' ? 'Redirecting…' : 'Continue with GitHub'}
                </button>
              ) : null}

              {loginOptions.localAdminEnabled ? (
                <>
                  {loginOptions.oidc.length > 0 || loginOptions.github ? (
                    <div className="flex items-center gap-3 py-1 text-xs text-muted">
                      <span className="h-px flex-1 bg-line" />
                      or use a local admin account
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  ) : null}
                  <form
                    className="space-y-3"
                    aria-busy={busy === 'local'}
                    onSubmit={signInLocal}
                  >
                    <div>
                      <label htmlFor="login-email" className="label">
                        Admin email
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        autoComplete="username"
                        required
                        disabled={busy !== null}
                        className="input mt-1.5"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="login-password" className="label">
                        Password
                      </label>
                      <input
                        id="login-password"
                        type="password"
                        autoComplete="current-password"
                        required
                        disabled={busy !== null}
                        className="input mt-1.5"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </div>
                    <button
                      type="submit"
                      className={
                        loginOptions.oidc.length > 0 || loginOptions.github
                          ? 'btn w-full'
                          : 'btn btn-primary w-full'
                      }
                      disabled={busy !== null}
                      aria-busy={busy === 'local'}
                    >
                      {loginOptions.oidc.length > 0 || loginOptions.github ? (
                        <KeyRound aria-hidden="true" className="size-4" />
                      ) : (
                        <LogIn aria-hidden="true" className="size-4" />
                      )}
                      {busy === 'local' ? 'Signing in…' : 'Sign in'}
                    </button>
                  </form>
                </>
              ) : null}
            </div>
          )}
        </section>

        <p className="mt-4 text-center text-xs leading-relaxed text-muted">
          Self-hosted authentication. Accounts are provisioned only for
          configured allowlists.
        </p>
      </div>
    </div>
  )
}
