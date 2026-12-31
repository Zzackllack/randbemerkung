import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { closeWebAuthForTests, createWebAuth, getWebAuth } from './auth'
import { authorizeRequest, resolveAuthState } from './auth-session'
import {
  createLocalAdminForAuth,
  provisionCredentialAccount,
} from './local-admin'
import {
  baseTestConfig,
  clearAuthTestEnv,
  createTempDir,
  restoreEnv,
  snapshotEnv,
  TEST_BASE_URL,
} from './test-helpers'

const ADMIN_EMAIL = 'admin@example.test'
const ADMIN_PASSWORD = 'admin-password-1234'
const VIEWER_EMAIL = 'viewer@example.test'
const VIEWER_PASSWORD = 'viewer-password-1234'

function getCookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? []
  return cookies.map((cookie) => cookie.split(';')[0]).join('; ')
}

function cookieNames(response: Response): string[] {
  return (response.headers.getSetCookie?.() ?? []).map(
    (cookie) => cookie.split('=')[0] ?? '',
  )
}

async function signInWithPassword(
  webAuth: ReturnType<typeof createWebAuth>,
  email: string,
  password: string,
  origin = webAuth.config.baseURL,
): Promise<Response> {
  return webAuth.auth.handler(
    new Request(`${webAuth.config.baseURL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
      },
      body: JSON.stringify({ email, password }),
    }),
  )
}

async function createCredentialUser(
  webAuth: ReturnType<typeof createWebAuth>,
  email: string,
  password: string,
) {
  return provisionCredentialAccount(webAuth, {
    email,
    password,
    name: email.split('@')[0] ?? email,
    emailVerified: true,
  })
}

describe('web auth database and local admin', () => {
  it('applies migrations on an empty database and persists across restarts', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'nested', 'auth.db')
    const config = baseTestConfig({ databasePath })
    try {
      const first = createWebAuth(config)
      const tables = first.sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' order by name",
        )
        .all() as Array<{ name: string }>
      for (const table of ['account', 'session', 'user', 'verification']) {
        assert.ok(
          tables.some((row) => row.name === table),
          `missing table ${table}`,
        )
      }
      const created = await createLocalAdminForAuth(first, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        name: 'Admin',
      })
      assert.equal(created.email, ADMIN_EMAIL)

      const account = first.sqlite
        .prepare(
          "select password from account where user_id = ? and provider_id = 'credential'",
        )
        .get(created.id) as { password: string } | undefined
      assert.ok(account?.password)
      assert.notEqual(account.password, ADMIN_PASSWORD)
      assert.ok(account.password.length > 20)

      const signIn = await signInWithPassword(
        first,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
      )
      assert.equal(signIn.status, 200)
      first.close()

      const second = createWebAuth(config)
      try {
        const userCount = second.sqlite
          .prepare('select count(*) as count from user')
          .get() as { count: number }
        assert.equal(userCount.count, 1)
        const again = await signInWithPassword(
          second,
          ADMIN_EMAIL,
          ADMIN_PASSWORD,
        )
        assert.equal(again.status, 200)
        const sessionCount = second.sqlite
          .prepare('select count(*) as count from session')
          .get() as { count: number }
        assert.equal(sessionCount.count, 2)
      } finally {
        second.close()
      }
    } finally {
      temp.cleanup()
    }
  })

  it('rejects invalid local admin bootstrap inputs', async () => {
    const webAuth = createWebAuth(baseTestConfig())
    try {
      await assert.rejects(
        createLocalAdminForAuth(webAuth, {
          email: 'not-admin@example.test',
          password: ADMIN_PASSWORD,
        }),
        /AUTH_ADMIN_EMAILS/,
      )
      await assert.rejects(
        createLocalAdminForAuth(webAuth, {
          email: ADMIN_EMAIL,
          password: 'short',
        }),
        /at least 12/,
      )
      const disabled = createWebAuth(
        baseTestConfig({ localAdminEnabled: false }),
      )
      try {
        await assert.rejects(
          createLocalAdminForAuth(disabled, {
            email: ADMIN_EMAIL,
            password: ADMIN_PASSWORD,
          }),
          /AUTH_LOCAL_ADMIN_ENABLED/,
        )
      } finally {
        disabled.close()
      }
    } finally {
      webAuth.close()
    }
  })

  it('disables public self-signup', async () => {
    const webAuth = createWebAuth(baseTestConfig())
    try {
      const response = await webAuth.auth.handler(
        new Request(`${TEST_BASE_URL}/api/auth/sign-up/email`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: TEST_BASE_URL,
          },
          body: JSON.stringify({
            email: ADMIN_EMAIL,
            password: ADMIN_PASSWORD,
            name: 'Intruder',
          }),
        }),
      )
      assert.ok(response.status >= 400)
      const body = (await response.json()) as { code?: string }
      assert.equal(body.code, 'EMAIL_PASSWORD_SIGN_UP_DISABLED')
      const count = webAuth.sqlite
        .prepare('select count(*) as count from user')
        .get() as { count: number }
      assert.equal(count.count, 0)
    } finally {
      webAuth.close()
    }
  })

  it('creates sessions, sets cookies, logs out and expires sessions', async () => {
    const webAuth = createWebAuth(baseTestConfig())
    try {
      await createLocalAdminForAuth(webAuth, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      })

      const badOrigin = await signInWithPassword(
        webAuth,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        'https://evil.example',
      )
      assert.equal(badOrigin.status, 403)

      const signIn = await signInWithPassword(
        webAuth,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
      )
      assert.equal(signIn.status, 200)
      const rawSetCookie = signIn.headers.getSetCookie?.() ?? []
      assert.ok(rawSetCookie.length > 0)
      const sessionCookie = rawSetCookie.find((cookie) =>
        cookie.startsWith('better-auth.session_token='),
      )
      assert.ok(sessionCookie)
      assert.match(sessionCookie, /HttpOnly/i)
      assert.match(sessionCookie, /SameSite=Lax/i)
      assert.doesNotMatch(sessionCookie, /;\s*Secure/i)

      const cookie = getCookieHeader(signIn)
      const headers = new Headers({ cookie })
      const session = await webAuth.auth.api.getSession({ headers })
      assert.equal(session?.user.email, ADMIN_EMAIL)
      assert.equal(session?.user.emailVerified, true)

      const state = await resolveAuthState(headers, webAuth)
      assert.equal(state.status, 'authenticated')
      if (state.status === 'authenticated') {
        assert.equal(state.actor.role, 'admin')
      }

      const logout = await webAuth.auth.handler(
        new Request(`${TEST_BASE_URL}/api/auth/sign-out`, {
          method: 'POST',
          headers: {
            cookie,
            origin: TEST_BASE_URL,
            'content-type': 'application/json',
          },
          body: '{}',
        }),
      )
      assert.equal(logout.status, 200)
      assert.ok(
        (logout.headers.getSetCookie?.() ?? []).some((value) =>
          value.includes('better-auth.session_token='),
        ),
      )
      const afterLogout = await webAuth.auth.api.getSession({ headers })
      assert.equal(afterLogout, null)
      assert.equal(
        (await resolveAuthState(headers, webAuth)).status,
        'anonymous',
      )

      const secondSignIn = await signInWithPassword(
        webAuth,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
      )
      assert.equal(secondSignIn.status, 200)
      const secondCookie = getCookieHeader(secondSignIn)
      webAuth.sqlite
        .prepare('update session set expires_at = ?')
        .run(Date.now() - 60_000)
      const expired = await webAuth.auth.api.getSession({
        headers: new Headers({ cookie: secondCookie }),
      })
      assert.equal(expired, null)
      assert.equal(
        (await resolveAuthState(new Headers({ cookie: secondCookie }), webAuth))
          .status,
        'anonymous',
      )
    } finally {
      webAuth.close()
    }
  })

  it('sets secure cookies for https base URLs', async () => {
    const webAuth = createWebAuth(
      baseTestConfig({ baseURL: 'https://app.example.test' }),
    )
    try {
      await createLocalAdminForAuth(webAuth, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      })
      const response = await signInWithPassword(
        webAuth,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        'https://app.example.test',
      )
      assert.equal(response.status, 200)
      const sessionCookie = (response.headers.getSetCookie?.() ?? []).find(
        (cookie) => cookie.includes('better-auth.session_token='),
      )
      assert.ok(sessionCookie)
      assert.match(sessionCookie, /;\s*Secure/i)
    } finally {
      webAuth.close()
    }
  })

  it('accepts GitHub login allowlisting, protects the field from clients and rechecks removal', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'auth.db')
    const email = 'github-user@example.test'
    const password = 'github-password-1234'
    const initialConfig = baseTestConfig({
      databasePath,
      adminEmails: [],
      allowedEmails: [email],
      allowedGitHubLogins: ['allowed-dev'],
    })
    try {
      const first = createWebAuth(initialConfig)
      let cookie = ''
      try {
        await createCredentialUser(first, email, password)
        first.sqlite
          .prepare('update user set github_login = ? where email = ?')
          .run('Allowed-Dev', email)
        const signIn = await signInWithPassword(first, email, password)
        assert.equal(signIn.status, 200)
        cookie = getCookieHeader(signIn)

        const attack = await first.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/update-user`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie,
              origin: TEST_BASE_URL,
            },
            body: JSON.stringify({ githubLogin: 'attacker' }),
          }),
        )
        assert.equal(attack.status, 400)
        const stored = first.sqlite
          .prepare('select github_login from user where email = ?')
          .get(email) as { github_login: string }
        assert.equal(stored.github_login, 'Allowed-Dev')
      } finally {
        first.close()
      }

      const githubOnly = createWebAuth(
        baseTestConfig({
          databasePath,
          adminEmails: [],
          allowedEmails: [],
          allowedGitHubLogins: ['allowed-dev'],
        }),
      )
      try {
        const state = await resolveAuthState(
          new Headers({ cookie }),
          githubOnly,
        )
        assert.equal(state.status, 'authenticated')
        if (state.status === 'authenticated') {
          assert.equal(state.actor.role, 'viewer')
          assert.equal(state.actor.githubLogin, 'Allowed-Dev')
        }
      } finally {
        githubOnly.close()
      }

      const removed = createWebAuth(
        baseTestConfig({
          databasePath,
          adminEmails: [],
          allowedEmails: [],
          allowedGitHubLogins: [],
        }),
      )
      try {
        const state = await resolveAuthState(new Headers({ cookie }), removed)
        assert.equal(state.status, 'denied')
      } finally {
        removed.close()
      }
    } finally {
      temp.cleanup()
    }
  })

  it('does not mount Better Auth admin endpoints or allow nested field injection', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'auth.db')
    try {
      const first = createWebAuth(
        baseTestConfig({
          databasePath,
          adminEmails: [ADMIN_EMAIL],
          allowedEmails: [],
        }),
      )
      let cookie = ''
      try {
        await createLocalAdminForAuth(first, {
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        })
        const signIn = await signInWithPassword(
          first,
          ADMIN_EMAIL,
          ADMIN_PASSWORD,
        )
        assert.equal(signIn.status, 200)
        cookie = getCookieHeader(signIn)

        const nestedUpdate = await first.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/update-user`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie,
              origin: TEST_BASE_URL,
            },
            body: JSON.stringify({
              data: { githubLogin: 'injected', emailVerified: false },
            }),
          }),
        )
        assert.equal(nestedUpdate.status, 400)
        const row = first.sqlite
          .prepare(
            'select github_login, email_verified from user where email = ?',
          )
          .get(ADMIN_EMAIL) as {
          github_login: string | null
          email_verified: number
        }
        assert.equal(row.github_login, null)
        assert.equal(row.email_verified, 1)

        const created = await first.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/admin/create-user`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie,
              origin: TEST_BASE_URL,
            },
            body: JSON.stringify({
              email: 'escalated@example.test',
              password: 'escalated-password-1234',
              name: 'Escalated',
              role: 'admin',
              data: { emailVerified: true },
            }),
          }),
        )
        assert.ok([401, 403, 404].includes(created.status))
        const list = await first.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/admin/list-users`, {
            headers: { cookie },
          }),
        )
        assert.ok([401, 403, 404].includes(list.status))
        const escalated = first.sqlite
          .prepare('select count(*) as count from user where email = ?')
          .get('escalated@example.test') as { count: number }
        assert.equal(escalated.count, 0)
      } finally {
        first.close()
      }

      const viewerOnly = createWebAuth(
        baseTestConfig({
          databasePath,
          adminEmails: [],
          allowedEmails: [ADMIN_EMAIL],
        }),
      )
      try {
        const list = await viewerOnly.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/admin/list-users`, {
            headers: { cookie },
          }),
        )
        assert.ok([401, 403, 404].includes(list.status))
      } finally {
        viewerOnly.close()
      }
    } finally {
      temp.cleanup()
    }
  })

  it('does not enable the shared-bucket Better Auth rate limiter in production', async () => {
    const webAuth = createWebAuth(
      baseTestConfig({
        production: true,
        baseURL: 'https://app.example.test',
      }),
    )
    try {
      await createLocalAdminForAuth(webAuth, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      })
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await signInWithPassword(
          webAuth,
          ADMIN_EMAIL,
          'wrong-password-0000',
        )
        assert.notEqual(response.status, 429)
        assert.equal(response.status, 401)
      }
    } finally {
      webAuth.close()
    }
  })

  it('honours extra trusted origins', async () => {
    const webAuth = createWebAuth(
      baseTestConfig({
        trustedOrigins: [TEST_BASE_URL, 'https://admin.example.test'],
      }),
    )
    try {
      await createLocalAdminForAuth(webAuth, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      })
      const response = await signInWithPassword(
        webAuth,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        'https://admin.example.test',
      )
      assert.equal(response.status, 200)
    } finally {
      webAuth.close()
    }
  })
})

describe('allowlist and role rechecks', () => {
  it('rechecks allowlist and admin removal across a restart with persisted sessions', async () => {
    const temp = createTempDir()
    const databasePath = join(temp.dir, 'auth.db')
    const initialConfig = baseTestConfig({
      databasePath,
      adminEmails: [ADMIN_EMAIL],
      allowedEmails: [VIEWER_EMAIL],
    })
    try {
      const first = createWebAuth(initialConfig)
      let adminCookie = ''
      let viewerCookie = ''
      try {
        await createLocalAdminForAuth(first, {
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        })
        await createCredentialUser(first, VIEWER_EMAIL, VIEWER_PASSWORD)

        const adminSignIn = await signInWithPassword(
          first,
          ADMIN_EMAIL,
          ADMIN_PASSWORD,
        )
        const viewerSignIn = await signInWithPassword(
          first,
          VIEWER_EMAIL,
          VIEWER_PASSWORD,
        )
        assert.equal(adminSignIn.status, 200)
        assert.equal(viewerSignIn.status, 200)
        adminCookie = getCookieHeader(adminSignIn)
        viewerCookie = getCookieHeader(viewerSignIn)

        const adminHeaders = new Headers({ cookie: adminCookie })
        const viewerHeaders = new Headers({ cookie: viewerCookie })
        assert.equal(
          (await authorizeRequest(adminHeaders, 'admin', first)).ok,
          true,
        )
        const viewerAdmin = await authorizeRequest(
          viewerHeaders,
          'admin',
          first,
        )
        assert.deepEqual(viewerAdmin, {
          ok: false,
          status: 403,
          error: 'Admin role required',
        })
        assert.equal(
          (await authorizeRequest(viewerHeaders, 'viewer', first)).ok,
          true,
        )
      } finally {
        first.close()
      }

      const removedConfig = baseTestConfig({
        databasePath,
        adminEmails: [],
        allowedEmails: [ADMIN_EMAIL],
      })
      const second = createWebAuth(removedConfig)
      try {
        const adminHeaders = new Headers({ cookie: adminCookie })
        const viewerHeaders = new Headers({ cookie: viewerCookie })
        const adminState = await resolveAuthState(adminHeaders, second)
        assert.equal(adminState.status, 'authenticated')
        if (adminState.status === 'authenticated') {
          assert.equal(adminState.actor.role, 'viewer')
        }
        const downgraded = await authorizeRequest(adminHeaders, 'admin', second)
        assert.equal(downgraded.ok, false)
        if (!downgraded.ok) assert.equal(downgraded.status, 403)

        const viewerState = await resolveAuthState(viewerHeaders, second)
        assert.deepEqual(viewerState, {
          status: 'denied',
          email: VIEWER_EMAIL,
          reason: 'not_allowed',
        })
        const denied = await authorizeRequest(viewerHeaders, 'viewer', second)
        assert.deepEqual(denied, {
          ok: false,
          status: 403,
          error: 'Access denied',
        })

        const blockedSignIn = await signInWithPassword(
          second,
          VIEWER_EMAIL,
          VIEWER_PASSWORD,
        )
        assert.equal(blockedSignIn.status, 403)
      } finally {
        second.close()
      }
    } finally {
      temp.cleanup()
    }
  })
})

describe('auth handler route', () => {
  const temp = createTempDir()
  const previousEnv = snapshotEnv()

  before(() => {
    clearAuthTestEnv(['AUTH_', 'BETTER_AUTH_', 'REVIEWER_'])
    delete process.env.DASHBOARD_API_TOKEN
    delete process.env.NODE_ENV
    process.env.BETTER_AUTH_SECRET =
      'route-test-secret-0123456789abcdef0123456789'
    process.env.BETTER_AUTH_URL = TEST_BASE_URL
    process.env.AUTH_DATABASE_PATH = join(temp.dir, 'auth.db')
    process.env.AUTH_MIGRATIONS_DIR = baseTestConfig().migrationsDir ?? ''
    process.env.AUTH_LOCAL_ADMIN_ENABLED = 'true'
    process.env.AUTH_ADMIN_EMAILS = ADMIN_EMAIL
  })

  after(() => {
    closeWebAuthForTests()
    restoreEnv(previousEnv)
    temp.cleanup()
  })

  it('mounts Better Auth GET and POST handlers at /api/auth/$', async () => {
    const webAuth = getWebAuth()
    await createLocalAdminForAuth(webAuth, {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    })

    const { Route } = await import('../routes/api/auth/$')
    const handlers = Route.options.server?.handlers
    assert.ok(handlers && typeof handlers === 'object')
    const getHandler = handlers.GET
    const postHandler = handlers.POST
    assert.equal(typeof getHandler, 'function')
    assert.equal(typeof postHandler, 'function')
    if (typeof getHandler !== 'function' || typeof postHandler !== 'function') {
      throw new Error('auth route handlers are missing')
    }
    const call = async (
      handler: unknown,
      request: Request,
    ): Promise<Response> => {
      assert.equal(typeof handler, 'function')
      const invoke = handler as unknown as (context: {
        request: Request
      }) => unknown
      const result = await invoke({ request })
      assert.ok(result instanceof Response)
      return result
    }

    const anonymous = await call(
      getHandler,
      new Request(`${TEST_BASE_URL}/api/auth/get-session`),
    )
    assert.equal(anonymous.status, 200)
    assert.equal(await anonymous.json(), null)

    const signIn = await call(
      postHandler,
      new Request(`${TEST_BASE_URL}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_BASE_URL,
        },
        body: JSON.stringify({
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        }),
      }),
    )
    assert.equal(signIn.status, 200)
    assert.ok(cookieNames(signIn).includes('better-auth.session_token'))

    const session = await call(
      getHandler,
      new Request(`${TEST_BASE_URL}/api/auth/get-session`, {
        headers: { cookie: getCookieHeader(signIn) },
      }),
    )
    assert.equal(session.status, 200)
    const body = (await session.json()) as {
      user?: { email?: string }
    }
    assert.equal(body.user?.email, ADMIN_EMAIL)
  })
})
