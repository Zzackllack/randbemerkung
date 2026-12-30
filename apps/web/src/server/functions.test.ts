import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { REVIEW_SETTINGS_DEFAULTS } from '@randbemerkung/core'
import { closeWebAuthForTests, getWebAuth } from './auth'
import {
  getModels,
  getOverview,
  getRun,
  getSettings,
  listInstallations,
  listRuns,
  retryRun,
  saveSettings,
  setInstallationAllowed,
  simulatePr,
} from './functions'
import { createLocalAdminForAuth } from './local-admin'
import {
  baseTestConfig,
  createTempDir,
  TEST_BASE_URL,
  TEST_SECRET,
} from './test-helpers'

const ADMIN_EMAIL = 'admin@example.test'
const ADMIN_PASSWORD = 'admin-password-1234'
const VIEWER_EMAIL = 'viewer@example.test'
const VIEWER_PASSWORD = 'viewer-password-1234'
const REVIEWER_TOKEN = 'reviewer-secret-token-123456'

interface RecordedRequest {
  method: string
  url: string
  headers: Headers
  body: unknown
}

type StoredFn = {
  __executeServer?: (options: {
    data?: unknown
    context?: Record<string, unknown>
  }) => Promise<{ result?: unknown; error?: unknown }>
}

const temp = createTempDir()
const previousEnv = { ...process.env }
let mockReviewer: Server
let reviewerUrl = ''
const recorded: RecordedRequest[] = []

function json(response: import('node:http').ServerResponse, body: unknown) {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const now = new Date().toISOString()
const sampleRun = {
  id: 'run-1',
  installationId: 1,
  repoFullName: 'demo-org/sample',
  prNumber: 42,
  prTitle: 'Sample PR',
  prAuthor: 'dev',
  headSha: 'a'.repeat(40),
  baseSha: 'b'.repeat(40),
  trigger: 'manual',
  status: 'queued',
  verdict: null,
  summary: null,
  model: 'go-kimi-k3',
  effectiveModel: null,
  checkName: null,
  checkRunId: null,
  checkConclusion: null,
  reviewId: null,
  reviewUrl: null,
  error: null,
  createdAt: now,
  startedAt: null,
  finishedAt: null,
} as const

const sampleInstallation = {
  id: 1,
  accountLogin: 'demo-org',
  accountType: 'Organization',
  state: 'active',
  allowed: true,
  createdAt: now,
  updatedAt: now,
} as const

function getStorage<T>(key: symbol): AsyncLocalStorage<T> {
  const globalStore = globalThis as unknown as Record<
    symbol,
    AsyncLocalStorage<T> | undefined
  >
  globalStore[key] ??= new AsyncLocalStorage<T>()
  return globalStore[key] as AsyncLocalStorage<T>
}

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
  mockReviewer = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request)
      const url = request.url ?? '/'
      recorded.push({
        method: request.method ?? 'GET',
        url,
        headers: new Headers(
          Object.entries(request.headers).flatMap(([key, value]) =>
            value === undefined
              ? []
              : [[key, Array.isArray(value) ? value.join(', ') : value]],
          ),
        ),
        body,
      })
      if (url.startsWith('/api/overview')) {
        return json(response, {
          counts: { total: 1, queued: 1, running: 0, completed: 0, failed: 0 },
          installations: { total: 1, allowed: 1 },
          recentRuns: [sampleRun],
          runtime: {
            mode: 'demo',
            agentRunner: 'demo-agent',
            githubAppConfigured: false,
            webhookConfigured: false,
          },
          models: ['go-kimi-k3'],
        })
      }
      if (url.startsWith('/api/runs?') || url === '/api/runs') {
        return json(response, { runs: [sampleRun] })
      }
      if (url === '/api/runs/run-1/retry') {
        return json(response, { run: sampleRun })
      }
      if (url === '/api/runs/run-1') {
        return json(response, { ...sampleRun, findings: [] })
      }
      if (url === '/api/installations') {
        return json(response, { installations: [sampleInstallation] })
      }
      if (url.startsWith('/api/installations/')) {
        return json(response, { installation: sampleInstallation })
      }
      if (url === '/api/settings' && request.method === 'GET') {
        return json(response, { settings: REVIEW_SETTINGS_DEFAULTS })
      }
      if (url === '/api/settings' && request.method === 'PUT') {
        return json(response, { settings: body })
      }
      if (url === '/api/models') {
        return json(response, {
          models: [{ id: 'go-kimi-k3', label: 'go-kimi-k3' }],
          source: 'fallback',
        })
      }
      if (url === '/api/demo/simulate') {
        return json(response, { status: 'queued', runId: 'run-1' })
      }
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'not found' }))
    })()
  })
  await new Promise<void>((resolve) =>
    mockReviewer.listen(0, '127.0.0.1', () => resolve()),
  )
  const address = mockReviewer.address()
  assert.ok(address && typeof address !== 'string')
  reviewerUrl = `http://127.0.0.1:${address.port}`

  process.env.BETTER_AUTH_SECRET = TEST_SECRET
  process.env.BETTER_AUTH_URL = TEST_BASE_URL
  process.env.AUTH_DATABASE_PATH = join(temp.dir, 'auth.db')
  process.env.AUTH_MIGRATIONS_DIR = baseTestConfig().migrationsDir ?? ''
  process.env.AUTH_LOCAL_ADMIN_ENABLED = 'true'
  process.env.AUTH_ADMIN_EMAILS = ADMIN_EMAIL
  process.env.AUTH_ALLOWED_EMAILS = VIEWER_EMAIL
  process.env.AUTH_ALLOWED_DOMAINS = ''
  process.env.AUTH_ALLOWED_GITHUB_LOGINS = ''
  process.env.AUTH_OIDC_ISSUER = ''
  process.env.AUTH_OIDC_DISCOVERY_URL = ''
  process.env.AUTH_OIDC_CLIENT_ID = ''
  process.env.AUTH_OIDC_CLIENT_SECRET = ''
  process.env.AUTH_GITHUB_CLIENT_ID = ''
  process.env.AUTH_GITHUB_CLIENT_SECRET = ''
  process.env.REVIEWER_API_URL = reviewerUrl
  process.env.REVIEWER_API_TOKEN = REVIEWER_TOKEN
  delete process.env.NODE_ENV
  closeWebAuthForTests()

  const webAuth = getWebAuth()
  await createLocalAdminForAuth(webAuth, {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  })
  await webAuth.auth.api.createUser({
    body: {
      email: VIEWER_EMAIL,
      password: VIEWER_PASSWORD,
      name: 'Viewer',
      data: { emailVerified: true },
    },
  })
  adminCookie = await signIn(ADMIN_EMAIL, ADMIN_PASSWORD)
  viewerCookie = await signIn(VIEWER_EMAIL, VIEWER_PASSWORD)
})

after(async () => {
  closeWebAuthForTests()
  mockReviewer.closeAllConnections()
  await new Promise<void>((resolve) => mockReviewer.close(() => resolve()))
  temp.cleanup()
  for (const key of Object.keys(process.env)) {
    if (!(key in previousEnv)) delete process.env[key]
  }
  Object.assign(process.env, previousEnv)
})

describe('protected Start server functions', () => {
  it('rejects unauthenticated calls to every exported server function with 401', async () => {
    const cases: Array<[string, unknown, unknown]> = [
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

  it('lets a viewer read but rejects mutations with 403', async () => {
    recorded.length = 0
    const overview = await callServerFn(getOverview, { cookie: viewerCookie })
    assert.ok(!overview.error)
    assert.ok('result' in overview)

    const reads: Array<[string, unknown, unknown]> = [
      ['listRuns', listRuns, undefined],
      ['getRun', getRun, { id: 'run-1' }],
      ['listInstallations', listInstallations, undefined],
      ['getSettings', getSettings, undefined],
      ['getModels', getModels, undefined],
    ]
    for (const [name, fn, data] of reads) {
      const outcome = await callServerFn(fn, { cookie: viewerCookie, data })
      assert.ok(!outcome.error, `${name} failed for viewer`)
    }

    const mutations: Array<[string, unknown, unknown]> = [
      ['retryRun', retryRun, { id: 'run-1' }],
      [
        'setInstallationAllowed',
        setInstallationAllowed,
        { id: 1, allowed: true },
      ],
      ['saveSettings', saveSettings, REVIEW_SETTINGS_DEFAULTS],
      ['simulatePr', simulatePr, undefined],
    ]
    const beforeMutations = recorded.length
    for (const [name, fn, data] of mutations) {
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
    assert.equal(recorded.length, beforeMutations)
  })

  it('lets an admin mutate settings, installations, retries and demo simulation', async () => {
    recorded.length = 0
    const retry = await callServerFn(retryRun, {
      cookie: adminCookie,
      data: { id: 'run-1' },
    })
    assert.ok(!retry.error)
    assert.ok('result' in retry)

    const installation = await callServerFn(setInstallationAllowed, {
      cookie: adminCookie,
      data: { id: 1, allowed: true },
    })
    assert.ok(!installation.error)
    assert.ok('result' in installation)

    const settings = await callServerFn(saveSettings, {
      cookie: adminCookie,
      data: { ...REVIEW_SETTINGS_DEFAULTS, checkName: 'Custom check' },
    })
    assert.ok(!settings.error)
    assert.ok('result' in settings)

    const simulated = await callServerFn(simulatePr, {
      cookie: adminCookie,
    })
    assert.ok(!simulated.error)
    assert.ok('result' in simulated)
  })

  it('rejects an invalid session cookie with 401', async () => {
    const outcome = await callServerFn(getOverview, {
      cookie: 'better-auth.session_token=forged.invalid',
    })
    assert.ok(outcome.error instanceof Response)
    assert.equal((outcome.error as Response).status, 401)
  })
})
