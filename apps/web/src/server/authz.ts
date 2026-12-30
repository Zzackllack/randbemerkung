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
  if (!email) {
    return { allowed: false, reason: 'not_allowed' }
  }

  if (config.adminEmails.includes(email)) {
    return { allowed: true, role: 'admin' }
  }

  if (config.allowedEmails.includes(email)) {
    return { allowed: true, role: 'viewer' }
  }

  const domain = email.split('@')[1]
  if (domain && config.allowedDomains.includes(domain)) {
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

/**
 * Only allow same-origin relative paths. Rejects protocol-relative URLs,
 * backslashes, control characters and the login page itself.
 */
export function sanitizeRedirectPath(input: unknown): string {
  if (typeof input !== 'string') return '/'
  const value = input.trim()
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return '/'
  }
  let parsed: URL
  try {
    parsed = new URL(value, 'http://randbemerkung.local')
  } catch {
    return '/'
  }
  if (parsed.origin !== 'http://randbemerkung.local') return '/'
  if (parsed.pathname === '/login') return '/'
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
