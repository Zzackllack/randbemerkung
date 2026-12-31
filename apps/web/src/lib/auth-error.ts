export interface AuthErrorRedirectOptions {
  handleForbidden?: boolean
}

/**
 * Redirect browser clients to /login when an authenticated server function
 * responds with 401 (expired/invalid session) or optionally 403 (denied).
 */
export function redirectToLoginOnAuthError(
  error: unknown,
  options: AuthErrorRedirectOptions = {},
): boolean {
  if (typeof window === 'undefined') return false
  if (!(error instanceof Response)) return false
  if (
    error.status !== 401 &&
    !(options.handleForbidden && error.status === 403)
  ) {
    return false
  }
  if (window.location.pathname === '/login') return false

  const params = new URLSearchParams({
    redirect: `${window.location.pathname}${window.location.search}${window.location.hash}`,
  })
  if (error.status === 403) params.set('error', 'allowlist_denied')
  window.location.assign(`/login?${params.toString()}`)
  return true
}
