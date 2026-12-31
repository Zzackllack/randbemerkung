import type { AuthRole, WebAuthConfig } from './auth-config'

export interface AuthIdentity {
  email: string
  emailVerified: boolean
  githubLogin?: string | null
}

export type AccessDecision =
  | { allowed: true; role: AuthRole }
  | { allowed: false; reason: 'email_unverified' | 'not_allowed' }

export interface Actor {
  id: string
  email: string
  name: string
  role: AuthRole
  githubLogin?: string | null
}

export function evaluateAccess(
  identity: AuthIdentity,
  config: Pick<
    WebAuthConfig,
    'allowedEmails' | 'allowedDomains' | 'allowedGitHubLogins' | 'adminEmails'
  >,
): AccessDecision {
  if (!identity.emailVerified) {
    return { allowed: false, reason: 'email_unverified' }
  }
  const email = normalizeEmail(identity.email)
  const parts = email.split('@')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { allowed: false, reason: 'not_allowed' }
  }
  const domain = parts[1]

  if (config.adminEmails.includes(email)) {
    return { allowed: true, role: 'admin' }
  }

  if (config.allowedEmails.includes(email)) {
    return { allowed: true, role: 'viewer' }
  }

  if (config.allowedDomains.includes(domain)) {
    return { allowed: true, role: 'viewer' }
  }

  const githubLogin = identity.githubLogin?.toLowerCase()
  if (githubLogin && config.allowedGitHubLogins.includes(githubLogin)) {
    return { allowed: true, role: 'viewer' }
  }

  return { allowed: false, reason: 'not_allowed' }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}
