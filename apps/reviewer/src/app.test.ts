import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import {
  type AgentRunner,
  AUDIT_ACTOR_EMAIL_HEADER,
  AUDIT_ACTOR_ID_HEADER,
  AUDIT_ACTOR_ROLE_HEADER,
  auditPageSchema,
  type GitHubGateway,
  REVIEW_SETTINGS_DEFAULTS,
  setupStatusSchema,
} from '@randbemerkung/core'
import { createReviewStore, openDatabase } from '@randbemerkung/db'
import { createApp } from './app'
import type { AppConfig, DemoConfig } from './config'
import {
  DEMO_INSTALLATION_ID,
  DEMO_REPOSITORY,
  DEMO_REPOSITORY_ID,
} from './demo'
import type { Logger } from './logger'
import type { ModelCatalog } from './models'
import type { RunQueue } from './queue'
import { ReviewService } from './service'

const config: DemoConfig = {
  mode: 'demo',
  host: '127.0.0.1',
  port: 8790,
  databasePath: ':memory:',
  dashboardApiToken: 'dashboard-token-123456',
  agentTimeoutMs: 5000,
  defaultModel: 'demo-model',
  checkName: 'Randbemerkung',
  availableModels: [],
  demoDelayMs: 0,
}

const actor = {
  id: 'user-1',
  email: 'admin@example.com',
  role: 'admin' as const,
}

const actorHeaders = {
  [AUDIT_ACTOR_ID_HEADER]: actor.id,
  [AUDIT_ACTOR_EMAIL_HEADER]: actor.email,
  [AUDIT_ACTOR_ROLE_HEADER]: actor.role,
}

function createTestApp(
  t: TestContext,
  testConfig: AppConfig = config,
  github: GitHubGateway = {} as GitHubGateway,
) {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(
    opened.db,
    () => new Date('2026-01-01T00:00:00.000Z'),
  )
  const logs: Array<{
    level: string
    event: string
    fields?: Record<string, unknown>
  }> = []
  const logger: Logger = {
    info: (event, fields) => logs.push({ level: 'info', event, fields }),
    warn: (event, fields) => logs.push({ level: 'warn', event, fields }),
    error: (event, fields) => logs.push({ level: 'error', event, fields }),
  }
  const modelCatalog: ModelCatalog = {
    async getCatalog() {
      return {
        models: [{ id: 'demo-model', label: 'demo-model' }],
        source: 'configured' as const,
      }
    },
  }
  let idCounter = 0
  const service = new ReviewService({
    store,
    github,
    runner: { name: 'fake-agent' } as AgentRunner,
    modelCatalog,
    config: testConfig,
    logger,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    newId: () => `run-${++idCounter}`,
  })
  const enqueued: string[] = []
  const app = createApp({
    config: testConfig,
    service,
    queue: {
      enqueue: (id: string) => enqueued.push(id),
    } as unknown as RunQueue,
    github,
    logger,
  })
  return { app, service, store, logs, enqueued }
}

function authHeaders(extra: Record<string, string> = {}) {
  return {
    authorization: 'Bearer dashboard-token-123456',
    'content-type': 'application/json',
    ...extra,
  }
}

describe('dashboard API audit actor headers', () => {
  it('forwards actor metadata to mutations and audit logs', async (t) => {
    const { app, service, store, logs, enqueued } = createTestApp(t)

    await service.handleInstallationEvent({
      action: 'created',
      installationId: 42,
      accountLogin: 'acme',
      accountType: 'Organization',
    })
    await service.setInstallationAllowed(42, true)
    await service.handleInstallationEvent({
      action: 'created',
      installationId: DEMO_INSTALLATION_ID,
      accountLogin: 'demo-org',
      accountType: 'Organization',
    })
    await service.setInstallationAllowed(DEMO_INSTALLATION_ID, true)
    const source = await store.createReviewRun({
      id: 'source-run',
      installationId: 42,
      repoFullName: 'acme/widgets',
      prNumber: 7,
      prTitle: 'Harden session checks',
      prAuthor: 'dev',
      headSha: 'head-sha-1',
      baseSha: 'base-sha-1',
      trigger: 'manual',
      model: 'demo-model',
    })
    logs.length = 0

    const patch = await app.request('/api/installations/42', {
      method: 'PATCH',
      headers: authHeaders(actorHeaders),
      body: JSON.stringify({ allowed: false }),
    })
    assert.equal(patch.status, 200)
    assert.deepEqual(
      logs.find((entry) => entry.event === 'installation_allowlist_updated')
        ?.fields?.actor,
      actor,
    )

    await service.setInstallationAllowed(42, true)
    logs.length = 0
    const settings = await app.request('/api/settings', {
      method: 'PUT',
      headers: authHeaders(actorHeaders),
      body: JSON.stringify(REVIEW_SETTINGS_DEFAULTS),
    })
    assert.equal(settings.status, 200)
    assert.deepEqual(
      logs.find((entry) => entry.event === 'settings_updated')?.fields?.actor,
      actor,
    )

    logs.length = 0
    const retry = await app.request(`/api/runs/${source.id}/retry`, {
      method: 'POST',
      headers: authHeaders(actorHeaders),
    })
    assert.equal(retry.status, 202)
    assert.deepEqual(
      logs.find((entry) => entry.event === 'review_retry_queued')?.fields
        ?.actor,
      actor,
    )
    assert.equal(enqueued.length, 1)

    logs.length = 0
    const simulate = await app.request('/api/demo/simulate', {
      method: 'POST',
      headers: authHeaders(actorHeaders),
      body: JSON.stringify({ title: 'Validate request payloads at the edge' }),
    })
    assert.equal(simulate.status, 202)
    const queued = logs.find((entry) => entry.event === 'review_queued')
    assert.equal(queued?.fields?.repo, DEMO_REPOSITORY)
    assert.deepEqual(queued?.fields?.actor, actor)
  })

  it('rejects invalid or partial actor headers without weakening bearer auth', async (t) => {
    const { app } = createTestApp(t)
    const body = JSON.stringify(REVIEW_SETTINGS_DEFAULTS)

    const noToken = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...actorHeaders },
      body,
    })
    assert.equal(noToken.status, 401)

    const wrongToken = await app.request('/api/settings', {
      method: 'PUT',
      headers: {
        authorization: 'Bearer wrong-token',
        'content-type': 'application/json',
        [AUDIT_ACTOR_ID_HEADER]: 'not-an-email-role',
      },
      body,
    })
    assert.equal(wrongToken.status, 401)

    for (const headers of [
      { [AUDIT_ACTOR_ID_HEADER]: 'user-1' },
      { ...actorHeaders, [AUDIT_ACTOR_ROLE_HEADER]: 'superadmin' },
      {
        ...actorHeaders,
        [AUDIT_ACTOR_EMAIL_HEADER]: 'not-an-email-secret-value',
      },
    ]) {
      const response = await app.request('/api/settings', {
        method: 'PUT',
        headers: authHeaders(headers),
        body,
      })
      assert.equal(response.status, 400)
      const text = await response.text()
      assert.deepEqual(JSON.parse(text), { error: 'Invalid actor headers' })
      assert.ok(!text.includes('not-an-email-secret-value'))
      assert.ok(!text.includes('superadmin'))
    }
  })

  it('keeps mutations working without actor headers', async (t) => {
    const { app, logs } = createTestApp(t)

    const response = await app.request('/api/settings', {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(REVIEW_SETTINGS_DEFAULTS),
    })
    assert.equal(response.status, 200)
    const entry = logs.find((log) => log.event === 'settings_updated')
    assert.ok(entry)
    assert.equal('actor' in (entry.fields ?? {}), false)
  })

  it('fails closed on /api/* when no dashboard token is configured', async (t) => {
    const { app } = createTestApp(t, {
      ...config,
      dashboardApiToken: undefined,
    })
    for (const request of [
      app.request('/api/overview'),
      app.request('/api/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(REVIEW_SETTINGS_DEFAULTS),
      }),
    ]) {
      const response = await request
      assert.equal(response.status, 503)
    }
  })
})

describe('setup status API', () => {
  it('is bearer protected and reports no real installations or webhook in demo mode', async (t) => {
    const { app, service } = createTestApp(t)
    await service.ensureDemoInstallation()

    assert.equal((await app.request('/api/setup')).status, 401)
    const response = await app.request('/api/setup', { headers: authHeaders() })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      mode: 'demo',
      installations: { active: 0, allowed: 0 },
      lastWebhook: null,
    })
  })

  it('counts active allowed installations and tracks only accepted verified webhooks in memory', async (t) => {
    const productionConfig: AppConfig = {
      ...config,
      mode: 'production',
      dashboardApiToken: 'dashboard-token-123456',
      github: { appId: 1, privateKey: 'private-key', webhookSecret: 'secret' },
      agent: { name: 'test', url: 'http://runner', token: 'runner-token' },
    }
    const github = {
      async verifyWebhook(_raw: string, signature: string) {
        return signature === 'sha256=valid'
      },
    } as GitHubGateway
    const { app, service } = createTestApp(t, productionConfig, github)

    for (const [id, login, action] of [
      [10, 'allowed-org', 'created'],
      [11, 'blocked-org', 'created'],
      [12, 'suspended-org', 'created'],
      [DEMO_INSTALLATION_ID, 'demo-org', 'created'],
    ] as const) {
      await service.handleInstallationEvent({
        action,
        installationId: id,
        accountLogin: login,
        accountType: 'Organization',
      })
    }
    await service.setInstallationAllowed(10, true)
    await service.setInstallationAllowed(12, true)
    await service.handleInstallationEvent({
      action: 'suspend',
      installationId: 12,
      accountLogin: 'suspended-org',
      accountType: 'Organization',
    })

    const status = async (target = app) => {
      const response = await target.request('/api/setup', {
        headers: authHeaders(),
      })
      assert.equal(response.status, 200)
      const body = await response.json()
      const parsed = setupStatusSchema.parse(body)
      assert.deepEqual(
        body,
        parsed,
        'setup response contains unexpected fields',
      )
      return parsed
    }
    assert.deepEqual(await status(), {
      mode: 'production',
      installations: { active: 2, allowed: 1 },
      lastWebhook: null,
    })

    const webhook = (event: string, body: string, signature = 'sha256=valid') =>
      app.request('/webhooks/github', {
        method: 'POST',
        headers: {
          'x-github-event': event,
          'x-github-delivery': 'delivery-secret-must-not-leak',
          'x-hub-signature-256': signature,
        },
        body,
      })

    const rejected = await webhook('ping', '{}', 'sha256=invalid')
    assert.equal(rejected.status, 401)
    assert.equal((await status()).lastWebhook, null)

    const invalidPayload = await webhook('pull_request', '{not-json')
    assert.equal(invalidPayload.status, 400)
    assert.ok(!(await invalidPayload.text()).includes('delivery-secret'))
    assert.equal((await status()).lastWebhook, null)

    assert.equal((await webhook('ping', '{}')).status, 200)
    const ping = (await status()).lastWebhook
    assert.equal(ping?.event, 'ping')
    assert.equal((await webhook('push', '{}')).status, 202)
    assert.equal((await webhook('installation', '{}')).status, 400)
    assert.deepEqual((await status()).lastWebhook, ping)
    const installed = await webhook(
      'installation',
      JSON.stringify({
        action: 'created',
        installation: {
          id: 20,
          account: { login: 'other', type: 'Organization' },
        },
      }),
    )
    assert.equal(installed.status, 202)
    const afterInstallation = await status()
    assert.equal(afterInstallation.lastWebhook?.event, 'installation')
    assert.deepEqual(afterInstallation.installations, { active: 3, allowed: 1 })

    const accepted = await webhook(
      'pull_request',
      JSON.stringify({
        action: 'opened',
        installation: { id: 11 },
        repository: {
          id: 110,
          full_name: 'blocked-org/widgets',
          private: false,
          owner: { login: 'blocked-org', type: 'Organization' },
        },
        pull_request: {
          number: 1,
          title: 'Private request title',
          draft: false,
          user: { login: 'private-user', type: 'User' },
          head: { sha: 'head', ref: 'branch', repo: { id: 110 } },
          base: { sha: 'base', ref: 'main' },
          html_url: 'https://github.com/blocked-org/widgets/pull/1',
        },
      }),
    )
    assert.equal(accepted.status, 202)
    assert.equal((await status()).lastWebhook?.event, 'pull_request')
    const restarted = createTestApp(t, productionConfig, github).app
    assert.equal((await status(restarted)).lastWebhook, null)
  })
})

describe('repository model API', () => {
  it('scopes changes to known repositories on allowed installations and audits the actor', async (t) => {
    const { app, service, logs } = createTestApp(t)
    await service.ensureDemoInstallation()
    await service.simulateDemoPullRequest()
    const path = '/api/repository-models'
    const list = async () =>
      (await app.request(path, { headers: authHeaders() })).json()
    const save = (
      body: unknown,
      headers: Record<string, string> = authHeaders(actorHeaders),
    ) =>
      app.request(path, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
      })
    const input = {
      installationId: DEMO_INSTALLATION_ID,
      repositoryId: DEMO_REPOSITORY_ID,
      model: 'provider/model-v2',
    }
    const repository = { ...input, fullName: DEMO_REPOSITORY }

    assert.equal((await app.request(path)).status, 401)
    assert.equal((await save(input, actorHeaders)).status, 401)
    for (const invalid of [
      { ...input, model: 'bad model' },
      { ...input, model: '' },
      { ...input, model: undefined },
      { ...input, installationId: -1 },
      { ...input, repositoryId: 1.5 },
      repository,
    ]) {
      assert.equal((await save(invalid)).status, 400)
    }
    assert.equal((await save({ ...input, repositoryId: 9999 })).status, 404)
    assert.deepEqual(await list(), {
      repositories: [{ ...repository, model: null }],
    })
    const saved = await save(input)
    assert.equal(saved.status, 200)
    assert.deepEqual(await saved.json(), { repository })
    assert.deepEqual(await list(), { repositories: [repository] })
    assert.deepEqual(
      logs.find((log) => log.event === 'repository_model_updated')?.fields,
      {
        ...repository,
        actor,
      },
    )
    await service.setInstallationAllowed(DEMO_INSTALLATION_ID, false)
    assert.deepEqual(await list(), { repositories: [] })
    assert.equal((await save({ ...input, model: null })).status, 404)
    await service.setInstallationAllowed(DEMO_INSTALLATION_ID, true)
    assert.deepEqual(await list(), { repositories: [repository] })
    assert.equal((await save({ ...input, model: null })).status, 200)
    assert.deepEqual(await list(), {
      repositories: [{ ...repository, model: null }],
    })
  })
})

describe('durable dashboard history', () => {
  it('records only committed operator actions, including actorless API changes', async (t) => {
    const { app, service } = createTestApp(t)
    await service.ensureDemoInstallation()
    await service.simulateDemoPullRequest()
    const history = async (suffix = '') => {
      const response = await app.request(`/api/audit${suffix}`, {
        headers: authHeaders(),
      })
      assert.equal(response.status, 200)
      assert.match(response.headers.get('cache-control') ?? '', /no-store/)
      return auditPageSchema.parse(await response.json())
    }
    assert.equal((await app.request('/api/audit')).status, 401)
    for (const bad of ['0', '-1', '1.5', '1x', '9007199254740992']) {
      assert.equal(
        (
          await app.request(`/api/audit?before=${bad}`, {
            headers: authHeaders(),
          })
        ).status,
        400,
      )
    }
    assert.deepEqual(await history(), { events: [], nextBefore: null })
    const write = (
      path: string,
      method: string,
      body: unknown,
      withActor = true,
    ) =>
      app.request(`/api/${path}`, {
        method,
        headers: authHeaders(withActor ? actorHeaders : {}),
        body: JSON.stringify(body),
      })
    const settings = {
      ...REVIEW_SETTINGS_DEFAULTS,
      reviewBots: true,
      privateExtra: 'never persist',
    }
    assert.equal((await write('settings', 'PUT', settings)).status, 200)
    const target = {
      installationId: DEMO_INSTALLATION_ID,
      repositoryId: DEMO_REPOSITORY_ID,
    }
    for (const model of ['special', 'special', null]) {
      assert.equal(
        (await write('repository-models', 'PUT', { ...target, model })).status,
        200,
      )
    }
    assert.equal(
      (await write('demo/simulate', 'POST', { title: 'never persist' })).status,
      202,
    )
    assert.equal((await write('runs/run-2/retry', 'POST', {})).status, 202)
    const path = `installations/${DEMO_INSTALLATION_ID}`
    assert.equal(
      (await write(path, 'PATCH', { allowed: false }, false)).status,
      200,
    )
    assert.equal((await write(path, 'PATCH', { allowed: false })).status, 200)
    assert.equal((await write('demo/simulate', 'POST', {})).status, 202)
    assert.equal(
      (await write('repository-models', 'PUT', { ...target, model: 'other' }))
        .status,
      404,
    )
    assert.equal((await write('settings', 'PUT', {})).status, 400)

    const { events } = await history()
    assert.deepEqual(
      events.map(({ action }) => action.kind),
      [
        'installation_access',
        'retry',
        'simulation',
        'repository_model',
        'repository_model',
        'settings',
      ],
    )
    assert.equal(events[0]?.actor, null)
    for (const entry of events.slice(1)) assert.deepEqual(entry.actor, actor)
    assert.deepEqual(events[3]?.action, {
      kind: 'repository_model',
      ...target,
      fullName: DEMO_REPOSITORY,
      previousModel: 'special',
      model: null,
    })
    assert.deepEqual(events[5]?.action, {
      kind: 'settings',
      previous: {
        ...REVIEW_SETTINGS_DEFAULTS,
        defaultModel: config.defaultModel,
      },
      settings: { ...REVIEW_SETTINGS_DEFAULTS, reviewBots: true },
    })
    assert.doesNotMatch(JSON.stringify(events), /never persist|dashboard-token/)
    assert.deepEqual((await history('?before=3')).events, events.slice(-2))
  })
})

it('preserves thresholds on legacy saves and rejects invalid settings without auditing a change', async (t) => {
  const { app, service } = createTestApp(t)
  const put = (settings: unknown) =>
    app.request('/api/settings', {
      method: 'PUT',
      headers: authHeaders(actorHeaders),
      body: JSON.stringify(settings),
    })
  const policy = {
    ...(await service.getSettings()),
    minInlineSeverity: 'minor',
    maxInlineComments: 0,
    requestChangesSeverity: 'minor',
    failCheckSeverity: 'nit',
  }
  assert.equal((await put(policy)).status, 200)
  const oldDashboard = {
    defaultModel: policy.defaultModel,
    checkName: 'Renamed',
    blockOnRequestChanges: true,
    reviewBots: false,
    reviewDrafts: false,
    reviewForks: false,
    reviewDocsOnly: true,
  }
  assert.equal((await put(oldDashboard)).status, 200)
  assert.equal(
    (await put({ ...policy, failCheckSeverity: 'unknown' })).status,
    400,
  )
  assert.equal((await put({ ...policy, maxInlineComments: -1 })).status, 400)
  const expected = { ...policy, checkName: 'Renamed' }
  assert.deepEqual(await service.getSettings(), expected)
  const { events } = await service.getAuditPage({})
  assert.equal(events.length, 2)
  assert.deepEqual(events[0]?.action, {
    kind: 'settings',
    previous: policy,
    settings: expected,
  })

  assert.equal(
    (await put({ ...expected, protectedPaths: ['!src/**'] })).status,
    400,
  )
  assert.equal(
    (await put({ ...expected, protectedPaths: ['infra/**'] })).status,
    200,
  )
  assert.deepEqual((await service.getSettings()).protectedPaths, ['infra/**'])
  const afterProtected = await service.getAuditPage({})
  assert.equal(afterProtected.events.length, 3)
})
