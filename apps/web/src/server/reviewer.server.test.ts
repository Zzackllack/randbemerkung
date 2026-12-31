import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import { after, before, describe, it } from 'node:test'
import { REVIEW_SETTINGS_DEFAULTS } from '@randbemerkung/core'
import {
  fetchAuditPage,
  fetchOverview,
  fetchRepositoryModels,
  retryReviewRun,
  simulatePullRequest,
  updateInstallationAllowed,
  updateRepositoryModel,
  updateSettings,
} from './reviewer.server'

const actor = {
  id: 'user-123',
  email: 'admin@example.test',
  role: 'admin' as const,
}

interface Seen {
  url: string
  headers: Headers
  method: string
  body: unknown
}

const seen: Seen[] = []
let server: ReturnType<typeof createServer>
let previousUrl: string | undefined
let previousToken: string | undefined
let previousDashboardToken: string | undefined

function respond(response: import('node:http').ServerResponse, body: unknown) {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : undefined
}

before(async () => {
  server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request)
      seen.push({
        url: request.url ?? '',
        method: request.method ?? 'GET',
        body,
        headers: new Headers(
          Object.entries(request.headers).flatMap(([key, value]) =>
            value === undefined
              ? []
              : [[key, Array.isArray(value) ? value.join(', ') : value]],
          ),
        ),
      })
      const url = request.url ?? '/'
      if (url === '/api/overview') {
        return respond(response, {
          counts: {
            total: 0,
            queued: 0,
            running: 0,
            completed: 0,
            failed: 0,
            skipped: 0,
          },
          installations: { total: 0, allowed: 0 },
          recentRuns: [],
          runtime: {
            mode: 'demo',
            agentRunner: 'demo',
            githubAppConfigured: false,
            webhookConfigured: false,
          },
          models: [],
        })
      }
      if (url === '/api/audit' || url === '/api/audit?before=5') {
        return respond(response, {
          events: [
            {
              id: 4,
              createdAt: '2026-12-30T00:00:00.000Z',
              actor: {
                id: 'operator',
                email: 'admin@example.test',
                role: 'admin',
              },
              action: {
                kind: 'installation_access',
                installationId: 42,
                accountLogin: 'acme',
                allowed: true,
              },
            },
          ],
          nextBefore: null,
        })
      }
      if (url.startsWith('/api/runs/') && url.endsWith('/retry')) {
        return respond(response, {
          run: {
            id: 'run-1',
            installationId: 1,
            repoFullName: 'org/repo',
            prNumber: 1,
            prTitle: 'PR',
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
            createdAt: new Date().toISOString(),
            startedAt: null,
            finishedAt: null,
          },
        })
      }
      if (url.startsWith('/api/installations/')) {
        return respond(response, {
          installation: {
            id: 1,
            accountLogin: 'org',
            accountType: 'Organization',
            state: 'active',
            allowed: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        })
      }
      if (url === '/api/settings') {
        return respond(response, { settings: body })
      }
      if (url === '/api/repository-models' && request.method === 'GET') {
        return respond(response, {
          repositories: [
            {
              installationId: 1,
              repositoryId: 42,
              fullName: 'org/repo',
              model: null,
            },
          ],
        })
      }
      if (url === '/api/repository-models' && request.method === 'PUT') {
        return respond(response, {
          repository: {
            installationId: 1,
            repositoryId: 42,
            fullName: 'org/repo',
            model: (body as { model: string | null }).model,
          },
        })
      }
      if (url === '/api/demo/simulate') {
        return respond(response, { status: 'queued', runId: 'run-1' })
      }
      response.writeHead(404)
      response.end()
    })()
  })
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  previousUrl = process.env.REVIEWER_API_URL
  previousToken = process.env.REVIEWER_API_TOKEN
  previousDashboardToken = process.env.DASHBOARD_API_TOKEN
  process.env.REVIEWER_API_URL = `http://127.0.0.1:${address.port}`
  process.env.REVIEWER_API_TOKEN = 'reviewer-token-value'
  delete process.env.DASHBOARD_API_TOKEN
})

after(async () => {
  if (previousUrl === undefined) delete process.env.REVIEWER_API_URL
  else process.env.REVIEWER_API_URL = previousUrl
  if (previousToken === undefined) delete process.env.REVIEWER_API_TOKEN
  else process.env.REVIEWER_API_TOKEN = previousToken
  if (previousDashboardToken === undefined) {
    delete process.env.DASHBOARD_API_TOKEN
  } else {
    process.env.DASHBOARD_API_TOKEN = previousDashboardToken
  }
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('reviewer server bridge', () => {
  it('attaches bearer token and actor headers without exposing them to the browser', async () => {
    await fetchOverview(actor)
    await retryReviewRun('run-1', actor)
    await updateInstallationAllowed(1, true, actor)
    await updateSettings(REVIEW_SETTINGS_DEFAULTS, actor)
    await fetchRepositoryModels(actor)
    await updateRepositoryModel(
      { installationId: 1, repositoryId: 42, model: 'model-a' },
      actor,
    )
    await simulatePullRequest(actor)

    assert.equal(seen.length, 7)
    for (const request of seen) {
      assert.equal(
        request.headers.get('authorization'),
        'Bearer reviewer-token-value',
      )
      assert.equal(request.headers.get('x-randbemerkung-actor-id'), actor.id)
      assert.equal(
        request.headers.get('x-randbemerkung-actor-email'),
        actor.email,
      )
      assert.equal(
        request.headers.get('x-randbemerkung-actor-role'),
        actor.role,
      )
    }
  })

  it('omits actor headers when no actor is supplied', async () => {
    seen.length = 0
    await fetchOverview()
    assert.equal(seen[0]?.headers.get('x-randbemerkung-actor-id'), null)
  })

  it('uses the repository models GET and PUT contracts', async () => {
    seen.length = 0
    const repositories = await fetchRepositoryModels(actor)
    const saved = await updateRepositoryModel(
      { installationId: 1, repositoryId: 42, model: null },
      actor,
    )
    assert.equal(repositories[0]?.fullName, 'org/repo')
    assert.equal(saved.model, null)
    assert.deepEqual(
      seen.map(({ method, url }) => [method, url]),
      [
        ['GET', '/api/repository-models'],
        ['PUT', '/api/repository-models'],
      ],
    )
    assert.deepEqual(seen[1]?.body, {
      installationId: 1,
      repositoryId: 42,
      model: null,
    })
  })

  it('validates audit page envelope and forwards cursor with actor context', async () => {
    seen.length = 0
    const page = await fetchAuditPage({ before: 5 }, actor)
    assert.equal(page.events[0]?.action.kind, 'installation_access')
    assert.deepEqual(
      seen.map(({ method, url }) => [method, url]),
      [['GET', '/api/audit?before=5']],
    )
    assert.equal(seen[0]?.headers.get('x-randbemerkung-actor-id'), actor.id)
    assert.equal(seen[0]?.headers.get('x-randbemerkung-actor-role'), 'admin')
  })
})
