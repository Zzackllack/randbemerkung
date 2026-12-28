import assert from 'node:assert/strict'
import { it } from 'node:test'
import { input } from './fixtures'
import { createRelay, RateLimitError } from './relay'
import { endpoint, type ModelRoute, modelCandidates } from './route'

const route: ModelRoute = {
  provider: 'bridge',
  baseUrl: 'http://bridge.invalid/v1',
  apiKey: 'synthetic-provider-key',
  allowed: [],
  fallbacks: [],
}
const completion = {
  model: 'selected',
  messages: [{ role: 'user', content: 'Inspect the diff' }],
  tools: [{ type: 'function', function: { name: 'shell' } }],
  stream: true,
}
const signal = new AbortController().signal
const sse = 'data: {"choices":[]}\n\ndata: [DONE]\n\n'

function post(
  relay: ReturnType<typeof createRelay>,
  body: unknown = completion,
  token = relay.token,
) {
  return relay.app.request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      cookie: 'do-not-forward',
      'x-opencode-session': 'do-not-forward',
    },
    body: JSON.stringify(body),
  })
}

it('maps paid Go IDs and restricts the proxy and operator allowlist', () => {
  assert.equal(
    endpoint('bridge', 'http://models.internal/prefix/v1/'),
    'http://models.internal/prefix/v1',
  )
  assert.equal(
    endpoint('opencode-go', ''),
    'https://opencode.ai/inference/go/openai/v1',
  )
  assert.deepEqual(
    modelCandidates(
      { ...route, provider: 'opencode-go', fallbacks: ['kimi-k3', 'go-other'] },
      'go-kimi-k3',
    ),
    [
      { id: 'go-kimi-k3', upstream: 'kimi-k3' },
      { id: 'go-other', upstream: 'other' },
    ],
  )
  assert.throws(() => modelCandidates(route, 'zen-free'))
  assert.throws(() => modelCandidates(route, 'go-'))
  assert.throws(() => modelCandidates(route, 'go-provider/model'))
  assert.throws(() =>
    modelCandidates({ ...route, allowed: ['go-first'] }, 'go-second'),
  )
  assert.throws(() =>
    modelCandidates(
      { ...route, allowed: ['go-first'], fallbacks: ['go-second'] },
      'go-first',
    ),
  )
})

it('accepts only authenticated completions for the fixed worker alias', async () => {
  let calls = 0
  const relay = createRelay(route, 'go-test', input.runId, signal, async () => {
    calls++
    return Response.json({})
  })
  assert.equal((await post(relay, completion, 'wrong')).status, 401)
  assert.equal(
    (await post(relay, { ...completion, model: 'go-expensive' })).status,
    400,
  )
  assert.equal((await post(relay, { ...completion, messages: [] })).status, 400)
  assert.equal((await relay.app.request('/v1/models')).status, 404)
  assert.equal(calls, 0)
  assert.throws(() => relay.effectiveModel(), /did not use/)
  assert.equal((await post(relay)).status, 200)
  relay.close()
  assert.equal((await post(relay)).status, 502)
  assert.equal(calls, 1)
  assert.throws(() => relay.effectiveModel())
})

it('streams completions and tools only to the configured endpoint with fresh headers', async () => {
  for (const [provider, requested, upstream] of [
    ['openai', 'org/paid:latest', 'org/paid:latest'],
    ['opencode-go', 'go-kimi-k3', 'kimi-k3'],
    ['bridge', 'go-kimi-k3', 'go-kimi-k3'],
  ] as const) {
    const baseUrl = endpoint(
      provider,
      provider === 'opencode-go' ? '' : route.baseUrl,
    )
    const calls: Request[] = []
    const relay = createRelay(
      { ...route, provider, baseUrl },
      requested,
      input.runId,
      signal,
      async (url, init) => {
        calls.push(new Request(url, init))
        return new Response(sse, {
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'set-cookie': 'private',
          },
        })
      },
    )
    const response = await post(relay)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), sse)
    assert.equal(response.headers.get('set-cookie'), null)
    assert.equal(relay.effectiveModel(), requested)
    const request = calls[0]
    assert.ok(request)
    assert.equal(request.url, `${baseUrl}/chat/completions`)
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('authorization'), `Bearer ${route.apiKey}`)
    assert.equal(request.headers.get('cookie'), null)
    assert.equal(
      request.headers.get('x-opencode-session'),
      provider !== 'openai' ? input.runId : null,
    )
    assert.deepEqual(await request.json(), { ...completion, model: upstream })
  }
})

it('advances once per 429, skips duplicate routes and stays on the fallback', async () => {
  const models: string[] = []
  const relay = createRelay(
    { ...route, fallbacks: ['go-first', 'go-second', 'go-second', 'go-third'] },
    'go-first',
    input.runId,
    signal,
    async (_url, init) => {
      const { model } = JSON.parse(String(init?.body))
      models.push(model)
      if (model !== 'go-third')
        return new Response('private failure', { status: 429 })
      return Response.json({ ok: true })
    },
  )
  assert.equal((await post(relay)).status, 200)
  assert.equal((await post(relay)).status, 200)
  assert.deepEqual(models, ['go-first', 'go-second', 'go-third', 'go-third'])
  assert.equal(relay.effectiveModel(), 'go-third')
})

it('does not skip a fallback when two calls to the same model return 429', async () => {
  const release = Promise.withResolvers<void>()
  let count = 0
  const relay = createRelay(
    { ...route, fallbacks: ['go-second'] },
    'go-first',
    input.runId,
    signal,
    async (_url, init) => {
      if (JSON.parse(String(init?.body)).model === 'go-first') {
        if (++count === 2) release.resolve()
        await release.promise
        return new Response(null, { status: 429 })
      }
      return Response.json({})
    },
  )
  const responses = await Promise.all([post(relay), post(relay)])
  assert.deepEqual(
    responses.map((res) => res.status),
    [200, 200],
  )
  assert.equal(relay.effectiveModel(), 'go-second')
})

it('aborts the agent on exhaustion, invalid media or an upstream failure and drops diagnostics', async () => {
  for (const status of [429, 401, 403, 404, 500, 503, 307, 200, 0]) {
    let calls = 0
    const relay = createRelay(
      { ...route, fallbacks: ['go-other'] },
      'go-first',
      input.runId,
      signal,
      async () => {
        calls++
        if (!status) throw new Error(route.apiKey)
        return new Response(route.apiKey, { status })
      },
    )
    const response = await post(relay)
    assert.equal(response.status, 502)
    assert.deepEqual(await response.json(), { error: 'inference_failed' })
    assert.equal(calls, status === 429 ? 2 : 1)
    assert.equal(relay.signal.aborted, true)
    assert.equal(relay.signal.reason instanceof RateLimitError, status === 429)
    assert.ok(!String(relay.signal.reason).includes(route.apiKey))
    assert.throws(() => relay.effectiveModel())
  }
})
