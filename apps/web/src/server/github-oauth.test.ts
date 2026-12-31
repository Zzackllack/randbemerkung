import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { createWebAuth, type WebAuth } from './auth'
import type { WebAuthConfig } from './auth-config'
import { resolveAuthState } from './auth-session'
import { baseTestConfig, createTempDir, TEST_BASE_URL } from './test-helpers'

const CLIENT_ID = 'github-oauth-client-id'
const CLIENT_SECRET = 'github-oauth-client-secret'

interface MockGitHubUser {
  id: number
  login: string
  name: string
  email: string | null
  emailVerified: boolean
}

let mockUser: MockGitHubUser = {
  id: 101,
  login: 'Allowed-Dev',
  name: 'Allowed Developer',
  email: null,
  emailVerified: true,
}

const originalFetch = globalThis.fetch

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function fetchUrl(input: unknown): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  if (input instanceof Request) return input.url
  return String(input)
}

before(() => {
  globalThis.fetch = async (input, init) => {
    const url = fetchUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      return jsonResponse({
        access_token: 'mock-github-token',
        token_type: 'bearer',
        scope: 'read:user,user:email',
      })
    }
    if (url.startsWith('https://api.github.com/user/emails')) {
      return jsonResponse([
        {
          email: mockUser.email ?? 'github@example.test',
          primary: true,
          verified: mockUser.emailVerified,
        },
      ])
    }
    if (url.startsWith('https://api.github.com/user')) {
      return jsonResponse({
        id: mockUser.id,
        login: mockUser.login,
        node_id: 'MDQ6VXNlcjEwMQ==',
        avatar_url: 'https://avatars.example.test/u/101',
        name: mockUser.name,
        email: mockUser.email,
        type: 'User',
      })
    }
    return originalFetch(input, init)
  }
})

after(() => {
  globalThis.fetch = originalFetch
})

beforeEach(() => {
  mockUser = {
    id: 101,
    login: 'Allowed-Dev',
    name: 'Allowed Developer',
    email: null,
    emailVerified: true,
  }
})

function githubConfig(overrides: Partial<WebAuthConfig> = {}): WebAuthConfig {
  return baseTestConfig({
    localAdminEnabled: false,
    adminEmails: [],
    allowedEmails: [],
    allowedGitHubLogins: ['allowed-dev'],
    github: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
    ...overrides,
  })
}

function extractCookieHeader(response: Response): string {
  return (response.headers.getSetCookie?.() ?? [])
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

async function signInWithGitHub(
  webAuth: WebAuth,
  callbackURL = '/',
): Promise<{ signIn: Response; callback: Response }> {
  const signIn = await webAuth.auth.handler(
    new Request(`${TEST_BASE_URL}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({ provider: 'github', callbackURL }),
    }),
  )
  assert.equal(signIn.status, 200)
  const body = (await signIn.json()) as { url?: string }
  assert.ok(body.url)
  const authorizeUrl = new URL(body.url)
  assert.equal(authorizeUrl.hostname, 'github.com')
  assert.equal(authorizeUrl.searchParams.get('client_id'), CLIENT_ID)
  const state = authorizeUrl.searchParams.get('state')
  assert.ok(state)
  const stateCookie = extractCookieHeader(signIn)

  const callback = await webAuth.auth.handler(
    new Request(
      `${TEST_BASE_URL}/api/auth/callback/github?code=mock-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          ...(stateCookie ? { cookie: stateCookie } : {}),
          origin: TEST_BASE_URL,
        },
      },
    ),
  )
  return { signIn, callback }
}

describe('GitHub OAuth provider flow with mocked GitHub endpoints', () => {
  it('creates a verified user keyed by AUTH_ALLOWED_GITHUB_LOGINS', async () => {
    const webAuth = createWebAuth(githubConfig())
    try {
      const { callback } = await signInWithGitHub(webAuth, '/runs')
      assert.equal(callback.status, 302)
      assert.equal(callback.headers.get('location'), '/runs')
      const cookie = extractCookieHeader(callback)
      assert.match(cookie, /session_token=/)

      const state = await resolveAuthState(new Headers({ cookie }), webAuth)
      assert.equal(state.status, 'authenticated')
      if (state.status === 'authenticated') {
        assert.equal(state.actor.role, 'viewer')
        assert.equal(state.actor.email, 'github@example.test')
        assert.equal(state.actor.githubLogin, 'Allowed-Dev')
      }
      const row = webAuth.sqlite
        .prepare(
          'select email, email_verified, github_login from user where email = ?',
        )
        .get('github@example.test') as {
        email: string
        email_verified: number
        github_login: string
      }
      assert.equal(row.email_verified, 1)
      assert.equal(row.github_login, 'Allowed-Dev')
    } finally {
      webAuth.close()
    }
  })

  it('denies a GitHub user whose email is unverified', async () => {
    mockUser = { ...mockUser, emailVerified: false }
    const webAuth = createWebAuth(githubConfig())
    try {
      const { callback } = await signInWithGitHub(webAuth)
      assert.equal(callback.status, 302)
      const location = callback.headers.get('location') ?? ''
      assert.match(location, /[?&]error=/)
      assert.doesNotMatch(extractCookieHeader(callback), /session_token=/)
      const users = webAuth.sqlite
        .prepare('select count(*) as count from user')
        .get() as { count: number }
      assert.equal(users.count, 0)
    } finally {
      webAuth.close()
    }
  })

  it('rechecks GitHub login allowlist removal on existing sessions and sign-in', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'auth.db')
    try {
      const webAuth = createWebAuth(githubConfig({ databasePath }))
      let cookie = ''
      try {
        const { callback } = await signInWithGitHub(webAuth)
        assert.equal(callback.status, 302)
        cookie = extractCookieHeader(callback)
        assert.match(cookie, /session_token=/)
      } finally {
        webAuth.close()
      }

      const removed = createWebAuth(
        githubConfig({
          databasePath,
          allowedEmails: ['someone-else@example.test'],
          allowedGitHubLogins: [],
        }),
      )
      try {
        const state = await resolveAuthState(new Headers({ cookie }), removed)
        assert.equal(state.status, 'denied')
        const { callback } = await signInWithGitHub(removed)
        assert.equal(callback.status, 302)
        const location = callback.headers.get('location') ?? ''
        assert.match(location, /[?&]error=allowlist_denied/)
        assert.doesNotMatch(extractCookieHeader(callback), /session_token=/)
      } finally {
        removed.close()
      }
    } finally {
      temp.cleanup()
    }
  })

  it('updates the stored GitHub login on re-sign-in', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'auth.db')
    try {
      const webAuth = createWebAuth(githubConfig({ databasePath }))
      try {
        const first = await signInWithGitHub(webAuth)
        assert.equal(first.callback.status, 302)
        assert.match(extractCookieHeader(first.callback), /session_token=/)
      } finally {
        webAuth.close()
      }

      const updated = createWebAuth(
        githubConfig({
          databasePath,
          allowedGitHubLogins: ['renamed-dev'],
        }),
      )
      try {
        mockUser = { ...mockUser, login: 'renamed-dev' }
        const second = await signInWithGitHub(updated)
        assert.equal(second.callback.status, 302)
        assert.match(extractCookieHeader(second.callback), /session_token=/)
        const row = updated.sqlite
          .prepare('select github_login from user where email = ?')
          .get('github@example.test') as { github_login: string }
        assert.equal(row.github_login, 'renamed-dev')
        const users = updated.sqlite
          .prepare('select count(*) as count from user')
          .get() as { count: number }
        assert.equal(users.count, 1)
        const state = await resolveAuthState(
          new Headers({ cookie: extractCookieHeader(second.callback) }),
          updated,
        )
        assert.equal(state.status, 'authenticated')
        if (state.status === 'authenticated') {
          assert.equal(state.actor.githubLogin, 'renamed-dev')
        }
      } finally {
        updated.close()
      }
    } finally {
      temp.cleanup()
    }
  })
})
