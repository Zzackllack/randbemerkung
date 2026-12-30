import { getWebAuth, getWebAuthConfig, type WebAuth } from './auth'
import type { AuthRole } from './auth-config'
import { type Actor, evaluateAccess } from './authz'

export type AuthState =
  | { status: 'anonymous' }
  | {
      status: 'denied'
      email: string
      reason: 'email_unverified' | 'not_allowed'
    }
  | { status: 'authenticated'; actor: Actor }

export type AuthorizationResult =
  { ok: true; actor: Actor } | { ok: false; status: 401 | 403; error: string }

export async function resolveAuthState(
  headers: Headers,
  webAuth: WebAuth = getWebAuth(),
): Promise<AuthState> {
  const session = await webAuth.auth.api.getSession({ headers })
  if (!session) return { status: 'anonymous' }

  const user = session.user as typeof session.user & {
    githubLogin?: string | null
    banned?: boolean | null
  }
  if (user.banned) {
    return {
      status: 'denied',
      email: user.email,
      reason: 'not_allowed',
    }
  }

  const githubLogin =
    typeof user.githubLogin === 'string' ? user.githubLogin : null
  const decision = evaluateAccess(
    {
      email: user.email,
      emailVerified: user.emailVerified,
      githubLogin,
    },
    webAuth.config,
  )
  if (!decision.allowed) {
    return {
      status: 'denied',
      email: user.email,
      reason: decision.reason,
    }
  }

  return {
    status: 'authenticated',
    actor: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: decision.role,
      githubLogin,
    },
  }
}

export async function authorizeRequest(
  headers: Headers,
  requiredRole: AuthRole,
  webAuth: WebAuth = getWebAuth(),
): Promise<AuthorizationResult> {
  const state = await resolveAuthState(headers, webAuth)
  if (state.status === 'anonymous') {
    return { ok: false, status: 401, error: 'Authentication required' }
  }
  if (state.status === 'denied') {
    return { ok: false, status: 403, error: 'Access denied' }
  }
  if (requiredRole === 'admin' && state.actor.role !== 'admin') {
    return { ok: false, status: 403, error: 'Admin role required' }
  }
  return { ok: true, actor: state.actor }
}

export interface LoginOptions {
  oidc: Array<{ providerId: string; displayName: string }>
  github: boolean
  localAdminEnabled: boolean
}

export function getLoginOptions(config = getWebAuthConfig()): LoginOptions {
  return {
    oidc: config.oidcProviders.map((provider) => ({
      providerId: provider.providerId,
      displayName: provider.displayName,
    })),
    github: Boolean(config.github),
    localAdminEnabled: config.localAdminEnabled,
  }
}
