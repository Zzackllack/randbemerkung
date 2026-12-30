import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { it, type TestContext } from 'node:test'
import { serve } from '@hono/node-server'
import { HttpAgentRunner } from '@randbemerkung/agent'
import { createRunnerApp } from './app'
import { config, input, result } from './fixtures'

async function listen(t: TestContext, listener: RequestListener) {
  const server = createServer(listener)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

it('round trips the existing HttpAgentRunner over the bridge HTTP contract', async (t) => {
  const app = createRunnerApp(
    config,
    async (request, _signal, onModel) => {
      onModel?.('test-fallback')
      assert.deepEqual(request, input)
      return result
    },
    new AbortController().signal,
  )
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const runner = new HttpAgentRunner({
    url: `http://127.0.0.1:${addr.port}/`,
    token: config.token,
  })
  let used: string | undefined
  assert.deepEqual(
    await runner.run(input, (model) => {
      used = model
    }),
    result,
  )
  assert.equal(used, 'test-fallback')
})

it('disconnects the real runner request on installation revocation', {
  timeout: 5000,
}, async (t) => {
  const started = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const app = createRunnerApp(
    config,
    async (_input, signal) => {
      started.resolve()
      try {
        await once(signal, 'abort')
        signal.throwIfAborted()
        return result
      } finally {
        cleanup.resolve()
      }
    },
    new AbortController().signal,
  )
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const client = new HttpAgentRunner({
    url: `http://127.0.0.1:${addr.port}`,
    token: config.token,
  })
  const controller = new AbortController()
  const pending = client.run(input, undefined, controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending, /cancelled/)
  await cleanup.promise
})

it('reports cancellation and timeouts while reading a stalled response body', {
  timeout: 5000,
}, async (t) => {
  const written = Promise.withResolvers<void>()
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{"verdict":', () => written.resolve())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const runner = new HttpAgentRunner({
    url: `http://127.0.0.1:${address.port}`,
    token: config.token,
  })
  const controller = new AbortController()
  const pending = runner.run(input, undefined, controller.signal)
  await written.promise
  controller.abort()
  await assert.rejects(pending, { message: 'Review cancelled' })

  await assert.rejects(runner.run({ ...input, timeoutMs: 1000 }), {
    message: 'Agent runner request failed or timed out',
  })
})

it('does not forward credentials on redirects or relay untrusted bridge errors', async (t) => {
  let redirected = false
  let model: string | undefined
  let response = { status: 307, body: '' }
  const url = await listen(t, (req, res) => {
    if (req.url !== '/v1/review-runs') redirected = true
    req.resume()
    res.writeHead(response.status, {
      Location: '/untrusted',
      ...(model ? { 'x-review-model': model } : {}),
    })
    res.end(response.body)
  })
  const runner = new HttpAgentRunner({ url, token: config.token })
  await assert.rejects(runner.run(input), /request failed/)
  assert.equal(redirected, false)
  response = { status: 500, body: JSON.stringify(input) }
  await assert.rejects(runner.run(input), {
    message: 'Agent runner returned HTTP 500',
  })
  response = { status: 429, body: 'private provider details' }
  await assert.rejects(runner.run(input), {
    message: 'Agent runner returned HTTP 429',
  })
  response = { status: 200, body: JSON.stringify(result) }
  for (const id of ['invalid model', config.token, input.installationToken]) {
    model = id
    await assert.rejects(runner.run(input), /invalid or incomplete review/)
  }
  model = undefined
  for (const body of [
    '',
    'not JSON',
    'x'.repeat(3 * 1024 * 1024 + 1),
    JSON.stringify({ verdict: 'approve', summary: 'ok' }),
    JSON.stringify({ ...result, summary: input.installationToken }),
  ]) {
    response = { status: 200, body }
    await assert.rejects(runner.run(input), {
      message: 'Agent runner returned an invalid or incomplete review',
    })
  }
})
