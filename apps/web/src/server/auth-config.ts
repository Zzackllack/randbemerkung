export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthConfigError'
  }
}

export type AuthRole = 'admin' | 'viewer'

export interface OidcProviderConfig {
  /** Stable provider id used in callback URLs and client sign-in calls. */
  providerId: string
  displayName: string
  discoveryUrl: string
  clientId: string
  clientSecret: string
  scopes: string[]
}

export interface GitHubOAuthConfig {
  clientId: string
  clientSecret: string
}

export interface WebAuthConfig {
  production: boolean
  secret: string
  baseURL: string
  databasePath: string
  migrationsDir?: string
  trustedOrigins: string[]
  oidcProviders: OidcProviderConfig[]
  github?: GitHubOAuthConfig
  localAdminEnabled: boolean
  allowedEmails: string[]
  allowedDomains: string[]
  allowedGitHubLogins: string[]
  adminEmails: string[]
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const domainPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const githubLoginPattern = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/
const providerIdPattern = /^[a-z0-9][a-z0-9_-]{0,31}$/

export function loadAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): WebAuthConfig {
  const production = env.NODE_ENV === 'production'
  const secret = readString(env, 'BETTER_AUTH_SECRET')
  if (!secret) {
    throw new AuthConfigError('BETTER_AUTH_SECRET is required')
  }
  if (secret.length < 32) {
    throw new AuthConfigError(
      'BETTER_AUTH_SECRET must be at least 32 characters',
    )
  }

  const baseURL = parseBaseUrl(env.BETTER_AUTH_URL)
  const databasePath =
    readString(env, 'AUTH_DATABASE_PATH') ??
    (production ? '/data/auth.db' : './data/auth.db')
  const migrationsDir = readString(env, 'AUTH_MIGRATIONS_DIR')

  const trustedOrigins = [
    new URL(baseURL).origin,
    ...splitList(env.AUTH_TRUSTED_ORIGINS).map(parseOrigin),
  ]
  const uniqueTrustedOrigins = [...new Set(trustedOrigins)]

  const oidcProvider = loadOidcProvider(env)
  const github = loadGitHubProvider(env)
  const localAdminEnabled = readBoolean(env, 'AUTH_LOCAL_ADMIN_ENABLED', false)

  const allowedEmails = parseEmailList(env, 'AUTH_ALLOWED_EMAILS')
  const adminEmails = parseEmailList(env, 'AUTH_ADMIN_EMAILS')
  const allowedDomains = parseDomainList(env, 'AUTH_ALLOWED_DOMAINS')
  const allowedGitHubLogins = parseGitHubLoginList(
    env,
    'AUTH_ALLOWED_GITHUB_LOGINS',
  )

  if (localAdminEnabled && adminEmails.length === 0) {
    throw new AuthConfigError(
      'AUTH_LOCAL_ADMIN_ENABLED requires at least one entry in AUTH_ADMIN_EMAILS',
    )
  }

  if (production) {
    if (!baseURL.startsWith('https://')) {
      throw new AuthConfigError('BETTER_AUTH_URL must use https in production')
    }
    if (databasePath === ':memory:') {
      throw new AuthConfigError(
        'AUTH_DATABASE_PATH cannot be :memory: in production',
      )
    }
    if (
      oidcProvider.some(
        (provider) => !provider.discoveryUrl.startsWith('https://'),
      )
    ) {
      throw new AuthConfigError(
        'OIDC discovery URL must use https in production (AUTH_OIDC_DISCOVERY_URL or AUTH_OIDC_ISSUER)',
      )
    }
    if (uniqueTrustedOrigins.some((origin) => !origin.startsWith('https://'))) {
      throw new AuthConfigError(
        'AUTH_TRUSTED_ORIGINS entries must use https in production',
      )
    }
    const hasOidc = oidcProvider.length > 0
    const hasGithub = Boolean(github)
    if (!hasOidc && !hasGithub && !localAdminEnabled) {
      throw new AuthConfigError(
        'Configure at least one auth method in production: OIDC, GitHub OAuth, or AUTH_LOCAL_ADMIN_ENABLED=true',
      )
    }
    const hasAccessRules =
      allowedEmails.length > 0 ||
      adminEmails.length > 0 ||
      allowedDomains.length > 0 ||
      allowedGitHubLogins.length > 0
    if (!hasAccessRules) {
      throw new AuthConfigError(
        'Configure an explicit allowlist or admin list in production (AUTH_ALLOWED_EMAILS, AUTH_ALLOWED_DOMAINS, AUTH_ALLOWED_GITHUB_LOGINS or AUTH_ADMIN_EMAILS)',
      )
    }
    const canMatchEmailRules =
      adminEmails.length > 0 ||
      allowedEmails.length > 0 ||
      allowedDomains.length > 0
    const canOidc = hasOidc && canMatchEmailRules
    const canGithub =
      hasGithub && (canMatchEmailRules || allowedGitHubLogins.length > 0)
    const canLocalAdmin = localAdminEnabled && adminEmails.length > 0
    if (!canOidc && !canGithub && !canLocalAdmin) {
      throw new AuthConfigError(
        'Configured auth methods cannot authenticate any allowlisted user: local admin needs AUTH_ADMIN_EMAILS, OIDC needs an email/domain/admin rule, GitHub needs an email/domain/admin/GitHub-login rule',
      )
    }
  }

  return {
    production,
    secret,
    baseURL,
    databasePath,
    migrationsDir,
    trustedOrigins: uniqueTrustedOrigins,
    oidcProviders: oidcProvider,
    github,
    localAdminEnabled,
    allowedEmails,
    allowedDomains,
    allowedGitHubLogins,
    adminEmails,
  }
}

function loadOidcProvider(env: NodeJS.ProcessEnv): OidcProviderConfig[] {
  const discoveryUrlRaw = readString(env, 'AUTH_OIDC_DISCOVERY_URL')
  const issuerRaw = readString(env, 'AUTH_OIDC_ISSUER')
  const clientId = readString(env, 'AUTH_OIDC_CLIENT_ID')
  const clientSecret = readString(env, 'AUTH_OIDC_CLIENT_SECRET')
  const displayName =
    readString(env, 'AUTH_OIDC_DISPLAY_NAME') ?? 'Configurable OIDC'
  const providerId = readString(env, 'AUTH_OIDC_ID') ?? 'oidc'
  const scopes = readStringList(env, 'AUTH_OIDC_SCOPES') ?? [
    'openid',
    'email',
    'profile',
  ]

  const anyConfigured = Boolean(
    discoveryUrlRaw ||
      issuerRaw ||
      clientId ||
      clientSecret ||
      env.AUTH_OIDC_DISPLAY_NAME ||
      env.AUTH_OIDC_ID ||
      env.AUTH_OIDC_SCOPES,
  )
  if (!anyConfigured) return []

  if (!providerIdPattern.test(providerId)) {
    throw new AuthConfigError(
      'AUTH_OIDC_ID must be a lowercase slug (letters, digits, - or _)',
    )
  }
  if (providerId === 'github' || providerId === 'credential') {
    throw new AuthConfigError(
      'AUTH_OIDC_ID must not use a reserved provider id (github, credential)',
    )
  }
  if (!displayName || displayName.length > 80) {
    throw new AuthConfigError(
      'AUTH_OIDC_DISPLAY_NAME must be 1 to 80 characters',
    )
  }
  if (!clientId) {
    throw new AuthConfigError('AUTH_OIDC_CLIENT_ID is required for OIDC')
  }
  if (!clientSecret) {
    throw new AuthConfigError('AUTH_OIDC_CLIENT_SECRET is required for OIDC')
  }
  if (discoveryUrlRaw && issuerRaw) {
    throw new AuthConfigError(
      'Set only one of AUTH_OIDC_DISCOVERY_URL or AUTH_OIDC_ISSUER',
    )
  }

  let discoveryUrl: string
  if (discoveryUrlRaw) {
    discoveryUrl = parseHttpUrl(discoveryUrlRaw, 'AUTH_OIDC_DISCOVERY_URL')
  } else if (issuerRaw) {
    const issuer = parseHttpUrl(issuerRaw, 'AUTH_OIDC_ISSUER')
    discoveryUrl = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
  } else {
    throw new AuthConfigError(
      'AUTH_OIDC_DISCOVERY_URL or AUTH_OIDC_ISSUER is required for OIDC',
    )
  }

  if (scopes.length === 0) {
    throw new AuthConfigError('AUTH_OIDC_SCOPES must not be empty')
  }
  if (scopes.some((scope) => !/^[A-Za-z0-9._:/-]+$/.test(scope))) {
    throw new AuthConfigError('AUTH_OIDC_SCOPES contains an invalid scope')
  }

  return [
    {
      providerId,
      displayName,
      discoveryUrl,
      clientId,
      clientSecret,
      scopes,
    },
  ]
}

function loadGitHubProvider(
  env: NodeJS.ProcessEnv,
): GitHubOAuthConfig | undefined {
  const clientId = readString(env, 'AUTH_GITHUB_CLIENT_ID')
  const clientSecret = readString(env, 'AUTH_GITHUB_CLIENT_SECRET')
  if (!clientId && !clientSecret) return undefined
  if (!clientId) {
    throw new AuthConfigError('AUTH_GITHUB_CLIENT_ID is required for GitHub')
  }
  if (!clientSecret) {
    throw new AuthConfigError(
      'AUTH_GITHUB_CLIENT_SECRET is required for GitHub',
    )
  }
  return { clientId, clientSecret }
}

function parseBaseUrl(value: string | undefined): string {
  if (!value) {
    throw new AuthConfigError('BETTER_AUTH_URL is required')
  }
  const url = new URL(parseHttpUrl(value, 'BETTER_AUTH_URL'))
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/+$/, '')
}

function parseOrigin(value: string): string {
  const url = new URL(parseHttpUrl(value, 'AUTH_TRUSTED_ORIGINS'))
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new AuthConfigError(
      'AUTH_TRUSTED_ORIGINS entries must be origins without paths',
    )
  }
  return url.origin
}

function parseHttpUrl(value: string, key: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new AuthConfigError(`${key} must be a valid URL`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AuthConfigError(`${key} must use http or https`)
  }
  if (url.username || url.password) {
    throw new AuthConfigError(`${key} must not include credentials`)
  }
  return url.toString()
}

function parseEmailList(env: NodeJS.ProcessEnv, key: string): string[] {
  const values = splitList(env[key]).map((value) => value.toLowerCase())
  for (const email of values) {
    if (!emailPattern.test(email)) {
      throw new AuthConfigError(`${key} contains an invalid email address`)
    }
  }
  return [...new Set(values)]
}

function parseDomainList(env: NodeJS.ProcessEnv, key: string): string[] {
  const values = splitList(env[key]).map((value) =>
    value.replace(/^@/, '').toLowerCase(),
  )
  for (const domain of values) {
    if (!domainPattern.test(domain)) {
      throw new AuthConfigError(`${key} contains an invalid domain`)
    }
  }
  return [...new Set(values)]
}

function parseGitHubLoginList(env: NodeJS.ProcessEnv, key: string): string[] {
  const values = splitList(env[key]).map((value) =>
    value.replace(/^@/, '').toLowerCase(),
  )
  for (const login of values) {
    if (!githubLoginPattern.test(login)) {
      throw new AuthConfigError(`${key} contains an invalid GitHub login`)
    }
  }
  return [...new Set(values)]
}

function readBoolean(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: boolean,
): boolean {
  const raw = readString(env, key)
  if (raw === undefined) return fallback
  if (raw === 'true' || raw === '1') return true
  if (raw === 'false' || raw === '0') return false
  throw new AuthConfigError(`${key} must be true or false`)
}

function readStringList(
  env: NodeJS.ProcessEnv,
  key: string,
): string[] | undefined {
  if (!env[key]) return undefined
  return env[key]
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function readString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim()
  return value ? value : undefined
}
