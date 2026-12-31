import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { REVIEW_SETTINGS_DEFAULTS } from '@randbemerkung/core'
import { ZLB_BRANDING } from '../lib/branding'
import { closeWebAuthForTests, getWebAuth } from './auth'
import {
  getAuditPage,
  getBrandingHistory,
  getModels,
  getOverview,
  getRepositoryModels,
  getRun,
  getSettings,
  getSetupStatus,
  listInstallations,
  listRuns,
  retryRun,
  saveRepositoryModel,
  saveSettings,
  setInstallationAllowed,
  simulatePr,
  updateBranding,
} from './functions'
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
  TEST_SECRET,
} from './test-helpers'

const ADMIN_EMAIL = 'admin@example.test'
const ADMIN_PASSWORD = 'admin-password-1234'
const VIEWER_EMAIL = 'viewer@example.test'
const VIEWER_PASSWORD = 'viewer-password-1234'

type StoredFn = {
  __executeServer?: (options: {
    data?: unknown
    context?: Record<string, unknown>
  }) => Promise<{ result?: unknown; error?: unknown }>
}

const temp = createTempDir()
const previousEnv = snapshotEnv()

function getStorage<T>(key: symbol): AsyncLocalStorage<T> {
  const globalStore = globalThis as unknown as Record<
    symbol,
    AsyncLocalStorage<T> | undefined
  >
  globalStore[key] ??= new AsyncLocalStorage<T>()
  return globalStore[key] as AsyncLocalStorage<T>
}

/**
 * Start's Vite compiler transforms createServerFn handlers for HTTP. Under
 * plain tsx this hook still executes the full middleware chain, which is what
 * these tests assert. Built handler results, HTTP status codes, CSRF and actor
 * headers are covered by scripts/smoke-built.mjs (pnpm test:built) and
 * reviewer.server.test.ts.
 */
async function callServerFn(
  fn: unknown,
  options: { cookie?: string; data?: unknown } = {},
): Promise<{ result?: unknown; error?: unknown }> {
  const stored = fn as StoredFn
  const execute = stored.__executeServer
  assert.ok(execute)
  const request = new Request(`${TEST_BASE_URL}/_serverFn/test`, {
    method: 'POST',
    headers: options.cookie ? { cookie: options.cookie } : {},
  })
  const startStorage = getStorage<Record<string, unknown>>(
    Symbol.for('tanstack-start:start-storage-context'),
  )
  const eventStorage = getStorage<{
    request: Request
    requestUrl: URL
  }>(Symbol.for('tanstack-start:event-storage'))
  const startContext = {
    request,
    startOptions: { functionMiddleware: [] },
    contextAfterGlobalMiddlewares: {},
    getRouter: async () => ({}),
  }
  return startStorage.run(startContext, () =>
    eventStorage.run({ request, requestUrl: new URL(request.url) }, () =>
      execute({ data: options.data, context: {} }),
    ),
  )
}

async function signIn(email: string, password: string): Promise<string> {
  const webAuth = getWebAuth()
  const response = await webAuth.auth.handler(
    new Request(`${TEST_BASE_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({ email, password }),
    }),
  )
  assert.equal(response.status, 200)
  return (response.headers.getSetCookie?.() ?? [])
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

let adminCookie = ''
let viewerCookie = ''

before(async () => {
  await import('@tanstack/react-start/server')
  clearAuthTestEnv(['AUTH_', 'BETTER_AUTH_', 'REVIEWER_'])
  delete process.env.DASHBOARD_API_TOKEN
  delete process.env.NODE_ENV
  process.env.BETTER_AUTH_SECRET = TEST_SECRET
  process.env.BETTER_AUTH_URL = TEST_BASE_URL
  process.env.AUTH_DATABASE_PATH = join(temp.dir, 'auth.db')
  process.env.AUTH_MIGRATIONS_DIR = baseTestConfig().migrationsDir ?? ''
  process.env.AUTH_LOCAL_ADMIN_ENABLED = 'true'
  process.env.AUTH_ADMIN_EMAILS = ADMIN_EMAIL
  process.env.AUTH_ALLOWED_EMAILS = VIEWER_EMAIL
  process.env.REVIEWER_API_URL = 'http://127.0.0.1:1'
  process.env.REVIEWER_API_TOKEN = 'unused-in-unit-test'
  closeWebAuthForTests()

  const webAuth = getWebAuth()
  await createLocalAdminForAuth(webAuth, {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  })
  await provisionCredentialAccount(webAuth, {
    email: VIEWER_EMAIL,
    password: VIEWER_PASSWORD,
    name: 'Viewer',
    emailVerified: true,
  })
  adminCookie = await signIn(ADMIN_EMAIL, ADMIN_PASSWORD)
  viewerCookie = await signIn(VIEWER_EMAIL, VIEWER_PASSWORD)
})

after(() => {
  closeWebAuthForTests()
  temp.cleanup()
  restoreEnv(previousEnv)
})

describe('protected Start server functions', () => {
  it('rejects unauthenticated calls to every exported server function with 401', async () => {
    const cases: Array<[string, unknown, unknown]> = [
      ['getSetupStatus', getSetupStatus, undefined],
      ['getBrandingHistory', getBrandingHistory, undefined],
      ['updateBranding', updateBranding, ZLB_BRANDING],
      ['getAuditPage', getAuditPage, {}],
      ['getOverview', getOverview, undefined],
      ['listRuns', listRuns, undefined],
      ['getRun', getRun, { id: 'run-1' }],
      ['retryRun', retryRun, { id: 'run-1' }],
      ['listInstallations', listInstallations, undefined],
      [
        'setInstallationAllowed',
        setInstallationAllowed,
        { id: 1, allowed: true },
      ],
      ['getSettings', getSettings, undefined],
      ['saveSettings', saveSettings, REVIEW_SETTINGS_DEFAULTS],
      ['getModels', getModels, undefined],
      ['getRepositoryModels', getRepositoryModels, undefined],
      [
        'saveRepositoryModel',
        saveRepositoryModel,
        { installationId: 1, repositoryId: 2, model: null },
      ],
      ['simulatePr', simulatePr, undefined],
    ]
    for (const [name, fn, data] of cases) {
      const outcome = await callServerFn(fn, { data })
      assert.ok(outcome.error instanceof Response, `${name} did not reject`)
      assert.equal(
        (outcome.error as Response).status,
        401,
        `${name} returned wrong status`,
      )
      assert.equal(
        ((await (outcome.error as Response).json()) as { error: string }).error,
        'Authentication required',
      )
    }
  })

  it('lets viewers read dashboard data but denies setup and mutations', async () => {
    const reads: Array<[string, unknown, unknown]> = [
      ['getOverview', getOverview, undefined],
      ['listRuns', listRuns, undefined],
      ['getRun', getRun, { id: 'run-1' }],
      ['listInstallations', listInstallations, undefined],
      ['getSettings', getSettings, undefined],
      ['getModels', getModels, undefined],
      ['getRepositoryModels', getRepositoryModels, undefined],
    ]
    for (const [name, fn, data] of reads) {
      const outcome = await callServerFn(fn, { cookie: viewerCookie, data })
      assert.ok(!outcome.error, `${name} failed for viewer`)
      assert.ok('result' in outcome, `${name} did not run`)
    }

    const adminOnly: Array<[string, unknown, unknown]> = [
      ['getSetupStatus', getSetupStatus, undefined],
      ['getBrandingHistory', getBrandingHistory, undefined],
      ['updateBranding', updateBranding, ZLB_BRANDING],
      ['getAuditPage', getAuditPage, {}],
      ['retryRun', retryRun, { id: 'run-1' }],
      [
        'setInstallationAllowed',
        setInstallationAllowed,
        { id: 1, allowed: true },
      ],
      ['saveSettings', saveSettings, REVIEW_SETTINGS_DEFAULTS],
      [
        'saveRepositoryModel',
        saveRepositoryModel,
        { installationId: 1, repositoryId: 2, model: 'model-a' },
      ],
      ['simulatePr', simulatePr, undefined],
    ]
    for (const [name, fn, data] of adminOnly) {
      const outcome = await callServerFn(fn, { cookie: viewerCookie, data })
      assert.ok(
        outcome.error instanceof Response,
        `${name} was not rejected for viewer`,
      )
      assert.equal((outcome.error as Response).status, 403, name)
      assert.equal(
        ((await (outcome.error as Response).json()) as { error: string }).error,
        'Admin role required',
      )
    }
  })

  it('allows admins through the middleware for setup and mutations', async () => {
    const adminOnly: Array<[string, unknown, unknown]> = [
      ['getSetupStatus', getSetupStatus, undefined],
      ['getBrandingHistory', getBrandingHistory, undefined],
      ['updateBranding', updateBranding, ZLB_BRANDING],
      ['getAuditPage', getAuditPage, {}],
      ['retryRun', retryRun, { id: 'run-1' }],
      [
        'setInstallationAllowed',
        setInstallationAllowed,
        { id: 1, allowed: true },
      ],
      ['saveSettings', saveSettings, REVIEW_SETTINGS_DEFAULTS],
      [
        'saveRepositoryModel',
        saveRepositoryModel,
        { installationId: 1, repositoryId: 2, model: null },
      ],
      ['simulatePr', simulatePr, undefined],
    ]
    for (const [name, fn, data] of adminOnly) {
      const outcome = await callServerFn(fn, { cookie: adminCookie, data })
      assert.ok(!outcome.error, `${name} failed for admin`)
      assert.ok('result' in outcome, `${name} did not run`)
    }
  })

  it('rejects an invalid session cookie with 401', async () => {
    const outcome = await callServerFn(getOverview, {
      cookie: 'better-auth.session_token=forged.invalid',
    })
    assert.ok(outcome.error instanceof Response)
    assert.equal((outcome.error as Response).status, 401)
  })

  it('validates repository model writes before forwarding them', async () => {
    const outcome = await callServerFn(saveRepositoryModel, {
      cookie: adminCookie,
      data: { installationId: 0, repositoryId: 2, model: null },
    })
    assert.ok(outcome.error, 'invalid repository model was accepted')
  })
})
