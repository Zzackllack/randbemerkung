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
