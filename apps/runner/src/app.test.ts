import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createRunnerApp, type ExecuteReview } from './app'
import { loadRunnerConfig } from './config'
import { config, input, result } from './fixtures'

function setup(execute: ExecuteReview, maxTimeoutMs = config.maxTimeoutMs) {
  const shutdown = new AbortController()
  const app = createRunnerApp(
    { ...config, maxTimeoutMs },
    execute,
    shutdown.signal,
  )
  return {
    shutdown,
    post: (
      value: unknown = input,
      headers: Record<string, string> = {},
      signal?: AbortSignal,
    ) =>
      app.request('/v1/review-runs', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': 'application/json',
          ...headers,
        },
        body: typeof value === 'string' ? value : JSON.stringify(value),
        signal,
      }),
  }
}

it('authenticates before parsing and bounds request bytes', async () => {
  let calls = 0
  const { post } = setup(async () => {
    calls++
    return result
  })
  for (const authorization of [
    '',
    'Basic a',
    'Bearer wrong',
    `Bearer ${'x'.repeat(config.token.length)}`,
  ]) {
    assert.equal((await post('{', { authorization })).status, 401)
  }
  assert.equal(
    (await post(input, { 'content-type': 'text/plain' })).status,
    415,
  )
  assert.equal((await post('あ'.repeat(50000))).status, 413)
  assert.equal((await post('invalid json')).status, 400)
  assert.equal(calls, 0)
  assert.deepEqual(await (await post(input)).json(), result)
})

it('rejects arbitrary fetch URLs, git options, unsafe IDs and unreasonable timeouts', async () => {
  const { post } = setup(async () => result)
  for (const value of [
    { runId: '../../personal' },
    { allowPush: true },
    { repository: { ...input.repository, pushUrl: input.repository.cloneUrl } },
    { model: '--dangerous-flag' },
    { model: 'x\n-y' },
    { timeoutMs: 0 },
    { timeoutMs: 3_600_001 },
    { installationToken: 'value\npassword=second' },
    { pullRequest: { ...input.pullRequest, headSha: '--help' } },
    {
      repository: {
        fullName: 'owner/..',
        cloneUrl: 'https://github.com/owner/...git',
      },
    },
    ...[
      'file:///workspace',
      'https://github.com/acme/other.git',
      'https://github.com@invalid.local/acme/widgets.git',
      'https://github.com/acme/widgets.git?x',
      'https://github.com:443/acme/widgets.git',
    ].map((cloneUrl) => ({ repository: { ...input.repository, cloneUrl } })),
  ]) {
    const response = await post({ ...input, ...value })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'invalid_request' })
  }
})

it('rejects duplicate and competing runs and releases the slot after cleanup', async () => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const { post } = setup(async () => {
    started.resolve()
    await finish.promise
    return result
  })
  const first = post()
  await started.promise
  assert.equal((await post()).status, 409)
  assert.equal((await post({ ...input, runId: randomUUID() })).status, 503)
  finish.resolve()
  assert.equal((await first).status, 200)
  assert.equal((await post()).status, 200)
})

it('cancels work on server deadline, shutdown and client disconnect', async () => {
  for (const source of ['deadline', 'server', 'client']) {
    const client = new AbortController()
    const started = Promise.withResolvers<void>()
    let cleaned = false
    const { post, shutdown } = setup(
      async (_input, signal) => {
        started.resolve()
        try {
          await delay(5000, undefined, { signal })
          return result
        } finally {
          cleaned = true
        }
      },
      source === 'deadline' ? 20 : 1000,
    )
    const response = post(input, {}, client.signal)
    await started.promise
    if (source === 'server') shutdown.abort()
    if (source === 'client') client.abort()
    assert.equal((await response).status, source === 'deadline' ? 504 : 503)
    assert.equal(cleaned, true)
  }
})

it('never returns credentials from process failures or model output', async () => {
  for (const secret of [config.token, input.installationToken]) {
    for (const execute of [
      async () => {
        throw new Error(secret)
      },
      async () => ({ ...result, summary: secret }),
    ]) {
      const response = await setup(execute).post()
      assert.equal(response.status, 502)
      assert.ok(!(await response.text()).includes(secret))
    }
  }
})

it('fails closed outside the configured toolchain or with malformed runner settings', () => {
  const env = {
    AGENT_RUNNER_TOKEN: config.token,
    RUNNER_IMAGE: 'ghcr.io/zzackllack/agent-container:latest',
    WORKSPACE_DOCKER_ENABLED: 'true',
    RUNNER_MODEL_BASE_URL: 'https://proxy.invalid/v1',
    RUNNER_MODEL_API_KEY: 'test-upstream-secret',
  }
  const loaded = loadRunnerConfig(env)
  assert.equal(loaded.host, '127.0.0.1')
  assert.equal(loaded.port, 8791)
  assert.equal(loaded.maxTimeoutMs, 600_000)
  for (const override of [
    { WORKSPACE_DOCKER_ENABLED: 'false' },
    { RUNNER_IMAGE: '--network=host' },
    { AGENT_RUNNER_TOKEN: 'secret' },
    { RUNNER_PORT: '0' },
    { RUNNER_MODEL_API_KEY: '' },
    { RUNNER_MODEL_API_KEY: config.token },
    { RUNNER_MODEL_BASE_URL: '' },
    { RUNNER_MODEL_BASE_URL: 'http://user:secret@example.invalid' },
    { RUNNER_MODEL_BASE_URL: 'https://proxy.invalid/v1?secret=yes' },
    { RUNNER_MODEL_BASE_URL: 'file:///tmp/other' },
    { RUNNER_MODEL_PROVIDER: 'opencode-go' },
    { RUNNER_MODEL_PROVIDER: 'other' },
    { RUNNER_MODEL_FALLBACKS: 'free-tier' },
    { RUNNER_MODEL_FALLBACKS: 'go-b', RUNNER_MODEL_ALLOWED: 'go-a' },
    { RUNNER_MODEL_FALLBACKS: 'go-a,go-b,go-c,go-d,go-e,go-f' },
    { RUNNER_MAX_TIMEOUT_MS: 'NaN' },
  ]) {
    assert.throws(
      () => loadRunnerConfig({ ...env, ...override }),
      (error: Error) =>
        !error.message.includes('test-upstream-secret') &&
        !error.message.includes(config.token),
    )
  }
})
