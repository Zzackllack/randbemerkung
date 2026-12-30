import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AuthConfigError, loadAuthConfig } from './auth-config'
import { TEST_BASE_URL, TEST_SECRET } from './test-helpers'

const devEnv = {
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: TEST_BASE_URL,
  AUTH_LOCAL_ADMIN_ENABLED: 'true',
  AUTH_ADMIN_EMAILS: 'Admin@Example.test',
  AUTH_ALLOWED_EMAILS: 'viewer@example.test',
} satisfies NodeJS.ProcessEnv

const productionEnv = {
  NODE_ENV: 'production',
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: 'https://review.example.test',
  AUTH_ADMIN_EMAILS: 'admin@example.test',
  AUTH_OIDC_ISSUER: 'https://idp.example.test/realms/main',
  AUTH_OIDC_CLIENT_ID: 'client-id',
  AUTH_OIDC_CLIENT_SECRET: 'client-secret',
} satisfies NodeJS.ProcessEnv

describe('loadAuthConfig', () => {
  it('parses development config and normalizes lists and URLs', () => {
    const config = loadAuthConfig({
      ...devEnv,
      BETTER_AUTH_URL: 'http://127.0.0.1:3000/',
      AUTH_ALLOWED_EMAILS: 'Viewer@Example.test, viewer@example.test',
      AUTH_ALLOWED_DOMAINS: '@Example.org, partner.test',
      AUTH_ALLOWED_GITHUB_LOGINS: 'Alice, @bob-bot',
      AUTH_ADMIN_EMAILS: 'Admin@Example.test',
      AUTH_TRUSTED_ORIGINS:
        'https://admin.example.test,https://admin.example.test',
    })
    assert.equal(config.baseURL, 'http://127.0.0.1:3000')
    assert.equal(config.databasePath, './data/auth.db')
    assert.equal(config.localAdminEnabled, true)
    assert.deepEqual(config.adminEmails, ['admin@example.test'])
    assert.deepEqual(config.allowedEmails, ['viewer@example.test'])
    assert.deepEqual(config.allowedDomains, ['example.org', 'partner.test'])
    assert.deepEqual(config.allowedGitHubLogins, ['alice', 'bob-bot'])
    assert.deepEqual(config.trustedOrigins, [
      'http://127.0.0.1:3000',
      'https://admin.example.test',
    ])
    assert.deepEqual(config.oidcProviders, [])
    assert.equal(config.github, undefined)
  })

  it('fails fast on missing or weak secret and missing or invalid base URL', () => {
    assert.throws(
      () => loadAuthConfig({ ...devEnv, BETTER_AUTH_SECRET: '' }),
      /BETTER_AUTH_SECRET/,
    )
    assert.throws(
      () => loadAuthConfig({ ...devEnv, BETTER_AUTH_SECRET: 'too-short' }),
      /at least 32/,
    )
    assert.throws(
      () => loadAuthConfig({ ...devEnv, BETTER_AUTH_URL: '' }),
      /BETTER_AUTH_URL/,
    )
    assert.throws(
      () => loadAuthConfig({ ...devEnv, BETTER_AUTH_URL: 'not a url' }),
      /BETTER_AUTH_URL/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...devEnv,
          BETTER_AUTH_URL: 'https://user:pass@example.test',
        }),
      /credentials/,
    )
    const secretValue = 'short-but-secret-value'
    assert.throws(
      () => loadAuthConfig({ ...devEnv, BETTER_AUTH_SECRET: secretValue }),
      (error: unknown) =>
        error instanceof AuthConfigError &&
        !error.message.includes(secretValue),
    )
  })

  it('parses OIDC from discovery URL or issuer and rejects partial config', () => {
    const fromIssuer = loadAuthConfig({
      ...productionEnv,
      AUTH_OIDC_ISSUER: 'https://idp.example.test/realms/main/',
      AUTH_OIDC_DISPLAY_NAME: 'Company SSO',
      AUTH_OIDC_ID: 'company',
      AUTH_OIDC_SCOPES: 'openid,email,groups',
    })
    assert.equal(fromIssuer.oidcProviders.length, 1)
    assert.deepEqual(fromIssuer.oidcProviders[0], {
      providerId: 'company',
      displayName: 'Company SSO',
      discoveryUrl:
        'https://idp.example.test/realms/main/.well-known/openid-configuration',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: ['openid', 'email', 'groups'],
    })

    const fromDiscovery = loadAuthConfig({
      ...productionEnv,
      AUTH_OIDC_ISSUER: '',
      AUTH_OIDC_DISCOVERY_URL:
        'https://idp.example.test/.well-known/openid-configuration',
    })
    assert.equal(
      fromDiscovery.oidcProviders[0]?.discoveryUrl,
      'https://idp.example.test/.well-known/openid-configuration',
    )

    for (const overrides of [
      { AUTH_OIDC_ISSUER: '' },
      {
        AUTH_OIDC_DISCOVERY_URL:
          'https://idp.example.test/.well-known/openid-configuration',
      },
      { AUTH_OIDC_CLIENT_SECRET: '' },
      {
        AUTH_OIDC_DISCOVERY_URL:
          'https://idp.example.test/.well-known/openid-configuration',
      },
      { AUTH_OIDC_ID: 'Bad ID' },
      { AUTH_OIDC_SCOPES: 'openid,bad scope' },
    ]) {
      assert.throws(
        () => loadAuthConfig({ ...productionEnv, ...overrides }),
        (error: unknown) =>
          error instanceof AuthConfigError && /AUTH_OIDC/.test(error.message),
      )
    }
  })

  it('parses optional GitHub OAuth only when both values are present', () => {
    const config = loadAuthConfig({
      ...productionEnv,
      AUTH_GITHUB_CLIENT_ID: 'gh-client',
      AUTH_GITHUB_CLIENT_SECRET: 'gh-secret',
    })
    assert.deepEqual(config.github, {
      clientId: 'gh-client',
      clientSecret: 'gh-secret',
    })
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_GITHUB_CLIENT_ID: 'gh-client',
        }),
      /AUTH_GITHUB_CLIENT_SECRET/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_GITHUB_CLIENT_SECRET: 'gh-secret',
        }),
      /AUTH_GITHUB_CLIENT_ID/,
    )
  })

  it('fails fast in production without a method or access rules', () => {
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_OIDC_ISSUER: '',
          AUTH_OIDC_CLIENT_ID: '',
          AUTH_OIDC_CLIENT_SECRET: '',
        }),
      /at least one auth method/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_ADMIN_EMAILS: '',
        }),
      /allowlist or admin list/,
    )
    const config = loadAuthConfig({
      ...productionEnv,
      AUTH_DATABASE_PATH: '/data/auth.db',
      AUTH_OIDC_ISSUER: '',
      AUTH_OIDC_CLIENT_ID: '',
      AUTH_OIDC_CLIENT_SECRET: '',
      AUTH_LOCAL_ADMIN_ENABLED: 'true',
    })
    assert.equal(config.production, true)
    assert.equal(config.databasePath, '/data/auth.db')
    assert.equal(config.localAdminEnabled, true)
    assert.deepEqual(config.adminEmails, ['admin@example.test'])
  })

  it('requires local admin to have at least one admin email', () => {
    assert.throws(
      () =>
        loadAuthConfig({
          ...devEnv,
          AUTH_ADMIN_EMAILS: '',
          AUTH_ALLOWED_EMAILS: 'viewer@example.test',
        }),
      /AUTH_LOCAL_ADMIN_ENABLED requires at least one entry in AUTH_ADMIN_EMAILS/,
    )
  })

  it('requires a configured auth method to be able to match an access rule', () => {
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_ADMIN_EMAILS: '',
          AUTH_ALLOWED_EMAILS: '',
          AUTH_ALLOWED_DOMAINS: '',
          AUTH_ALLOWED_GITHUB_LOGINS: 'oidc-cannot-match-this',
        }),
      /Configured auth methods cannot authenticate any allowlisted user/,
    )
    const githubOnly = loadAuthConfig({
      ...productionEnv,
      AUTH_OIDC_ISSUER: '',
      AUTH_OIDC_CLIENT_ID: '',
      AUTH_OIDC_CLIENT_SECRET: '',
      AUTH_GITHUB_CLIENT_ID: 'gh-client',
      AUTH_GITHUB_CLIENT_SECRET: 'gh-secret',
      AUTH_ADMIN_EMAILS: '',
      AUTH_ALLOWED_GITHUB_LOGINS: 'allowed-dev',
    })
    assert.equal(githubOnly.github?.clientId, 'gh-client')
    const oidcDomain = loadAuthConfig({
      ...productionEnv,
      AUTH_ADMIN_EMAILS: '',
      AUTH_ALLOWED_DOMAINS: 'example.test',
    })
    assert.equal(oidcDomain.oidcProviders.length, 1)
  })

  it('requires https URLs and a persistent database in production', () => {
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          BETTER_AUTH_URL: 'http://review.example.test',
        }),
      /BETTER_AUTH_URL must use https/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_OIDC_ISSUER: 'http://idp.example.test',
        }),
      /OIDC discovery URL must use https/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_TRUSTED_ORIGINS: 'http://admin.example.test',
        }),
      /AUTH_TRUSTED_ORIGINS entries must use https/,
    )
    assert.throws(
      () =>
        loadAuthConfig({
          ...productionEnv,
          AUTH_DATABASE_PATH: ':memory:',
        }),
      /cannot be :memory:/,
    )
  })

  it('rejects reserved OIDC provider IDs', () => {
    for (const id of ['github', 'credential']) {
      assert.throws(
        () =>
          loadAuthConfig({
            ...productionEnv,
            AUTH_OIDC_ID: id,
          }),
        /AUTH_OIDC_ID must not use a reserved provider id/,
      )
    }
  })

  it('rejects malformed allowlists, boolean flags and trusted origins', () => {
    for (const [key, value] of [
      ['AUTH_ADMIN_EMAILS', 'not-an-email'],
      ['AUTH_ALLOWED_EMAILS', 'missing-at.example.test'],
      ['AUTH_ALLOWED_DOMAINS', 'https://example.test'],
      ['AUTH_ALLOWED_GITHUB_LOGINS', 'bad login!'],
      ['AUTH_LOCAL_ADMIN_ENABLED', 'maybe'],
      ['AUTH_TRUSTED_ORIGINS', 'https://example.test/path'],
    ] as const) {
      assert.throws(
        () => loadAuthConfig({ ...devEnv, [key]: value }),
        (error: unknown) =>
          error instanceof AuthConfigError && error.message.includes(key),
      )
    }
  })
})
