import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { genericOAuth } from 'better-auth/plugins'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { eq } from 'drizzle-orm'
import { loadAuthConfig, type WebAuthConfig } from './auth-config'
import { openAuthDatabase } from './auth-database'
import * as authSchema from './auth-schema'
import { type AuthIdentity, evaluateAccess } from './authz'

export type WebAuth = ReturnType<typeof createWebAuth>

function identityFromUser(user: Record<string, unknown>): AuthIdentity {
  return {
    email: typeof user.email === 'string' ? user.email : '',
    emailVerified: user.emailVerified === true,
    githubLogin: typeof user.githubLogin === 'string' ? user.githubLogin : null,
  }
}

function containsForbiddenBodyField(
  value: unknown,
  forbidden: Set<string>,
  depth = 0,
): boolean {
  if (depth > 6 || value === null || value === undefined) return false
  if (
    typeof URLSearchParams !== 'undefined' &&
    value instanceof URLSearchParams
  ) {
    for (const key of forbidden) {
      if (value.has(key)) return true
    }
    return false
  }
  if (typeof FormData !== 'undefined' && value instanceof FormData) {
    for (const key of forbidden) {
      if (value.has(key)) return true
    }
    return false
  }
  if (Array.isArray(value)) {
    return value.some((item) =>
      containsForbiddenBodyField(item, forbidden, depth + 1),
    )
  }
  if (typeof value !== 'object') return false
  for (const [key, child] of Object.entries(value)) {
    if (forbidden.has(key)) return true
    if (containsForbiddenBodyField(child, forbidden, depth + 1)) return true
  }
  return false
}

function accessDeniedError(reason: 'email_unverified' | 'not_allowed') {
  return APIError.from('FORBIDDEN', {
    code:
      reason === 'email_unverified' ? 'EMAIL_NOT_VERIFIED' : 'ACCESS_DENIED',
    message:
      reason === 'email_unverified'
        ? 'Verify your email address before signing in.'
        : 'This account is not allowed to use this dashboard.',
  })
}

export function createWebAuth(config: WebAuthConfig) {
  const opened = openAuthDatabase(config.databasePath, config.migrationsDir)
  const { db, sqlite } = opened

  const checkUser = (user: Record<string, unknown>) => {
    const decision = evaluateAccess(identityFromUser(user), config)
    if (!decision.allowed) throw accessDeniedError(decision.reason)
  }

  const plugins = []

  if (config.oidcProviders.length > 0) {
    plugins.push(
      genericOAuth({
        config: config.oidcProviders.map((provider) => ({
          providerId: provider.providerId,
          name: provider.displayName,
          discoveryUrl: provider.discoveryUrl,
          clientId: provider.clientId,
          clientSecret: provider.clientSecret,
          scopes: provider.scopes,
          pkce: true,
          requireEmailVerification: true,
          requireIdTokenVerification: true,
          disableProviderLogout: true,
        })),
      }),
    )
  }

  // Must stay last so cookie writes go through TanStack Start's helpers.
  plugins.push(tanstackStartCookies())

  const auth = betterAuth({
    appName: 'Randbemerkung',
    baseURL: config.baseURL,
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: authSchema.authSchema,
    }),
    user: {
      additionalFields: {
        githubLogin: {
          type: 'string',
          required: false,
          // Needed so mapProfileToUser can persist the verified GitHub login.
          // Client-facing endpoints may not set it (see hooks.before below).
          input: true,
        },
      },
      validateUserInfo: ({ user, source }) => {
        const rawLogin = source.oauth?.profile?.login
        const githubLogin =
          typeof user.githubLogin === 'string'
            ? user.githubLogin
            : source.oauth?.providerId === 'github' &&
                typeof rawLogin === 'string'
              ? rawLogin
              : null
        const decision = evaluateAccess(
          {
            email: typeof user.email === 'string' ? user.email : '',
            emailVerified: user.emailVerified === true,
            githubLogin,
          },
          config,
        )
        if (!decision.allowed) {
          return {
            error:
              decision.reason === 'email_unverified'
                ? 'email_not_verified'
                : 'allowlist_denied',
            errorDescription:
              decision.reason === 'email_unverified'
                ? 'Verify your email address before signing in.'
                : 'This account is not allowed to use this dashboard.',
          }
        }
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        // Both the provider email and the existing local email must be verified.
        requireLocalEmailVerified: true,
      },
    },
    emailAndPassword: {
      enabled: config.localAdminEnabled,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    socialProviders: config.github
      ? {
          github: {
            clientId: config.github.clientId,
            clientSecret: config.github.clientSecret,
            requireEmailVerification: true,
            overrideUserInfoOnSignIn: true,
            mapProfileToUser: (profile) => ({
              githubLogin: profile.login,
            }),
          },
        }
      : undefined,
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: {
        enabled: false,
      },
    },
    // Fetch Request has no trustworthy client IP by default (proxies may or
    // may not set X-Forwarded-For), so Better Auth's shared per-path bucket
    // would either lock everyone out or be spoofable. Rate-limit at the TLS
    // proxy / IdP instead until explicit trusted-proxy IP config is added.
    rateLimit: {
      enabled: false,
    },
    advanced: {
      useSecureCookies: config.baseURL.startsWith('https://'),
      trustedProxyHeaders: false,
      disableCSRFCheck: false,
      disableOriginCheck: false,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          containsForbiddenBodyField(
            ctx.body,
            new Set(['githubLogin', 'emailVerified']),
          )
        ) {
          throw APIError.from('BAD_REQUEST', {
            code: 'FIELD_NOT_ALLOWED',
            message: 'githubLogin and emailVerified cannot be set by clients',
          })
        }
      }),
    },
    onAPIError: {
      errorURL: `${config.baseURL}/login`,
    },
    telemetry: {
      enabled: false,
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            checkUser(user)
          },
        },
      },
      session: {
        create: {
          before: async (createdSession) => {
            const row = db
              .select()
              .from(authSchema.user)
              .where(eq(authSchema.user.id, String(createdSession.userId)))
              .get()
            if (!row) {
              throw APIError.from('FORBIDDEN', {
                code: 'ACCESS_DENIED',
                message: 'This account is not allowed to use this dashboard.',
              })
            }
            checkUser(row)
          },
        },
      },
    },
    plugins,
  })

  return {
    auth,
    config,
    db,
    sqlite,
    close: () => opened.close(),
  }
}

let singleton: WebAuth | undefined
let cachedConfig: WebAuthConfig | undefined

export function getWebAuthConfig(): WebAuthConfig {
  cachedConfig ??= loadAuthConfig()
  return cachedConfig
}

export function getWebAuth(): WebAuth {
  singleton ??= createWebAuth(getWebAuthConfig())
  return singleton
}

export function closeWebAuthForTests(): void {
  singleton?.close()
  singleton = undefined
  cachedConfig = undefined
}
