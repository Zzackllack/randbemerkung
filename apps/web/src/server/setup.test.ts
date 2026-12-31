import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { it } from 'node:test'
import { suggestedStep } from '../lib/setup'
import { fetchSetupStatus } from './reviewer.server'

const actor = { id: '1', email: 'admin@example.test', role: 'admin' } as const
const status = {
  mode: 'production',
  installations: { active: 1, allowed: 0 },
  lastWebhook: { event: 'ping', receivedAt: '2026-01-02T03:04:05.000Z' },
} as const

it('suggests the next setup step without treating demo mode or ping as approval', () => {
  assert.equal(suggestedStep({ state: 'missing-token' }), 'Reviewer connection')
  assert.equal(
    suggestedStep({
      state: 'connected',
      status: {
        mode: 'demo',
        installations: { active: 0, allowed: 0 },
        lastWebhook: null,
      },
    }),
    'GitHub App',
  )
  assert.equal(
    suggestedStep({ state: 'connected', status }),
    'Installation access',
  )
  assert.equal(
    suggestedStep({
      state: 'connected',
      status: {
        ...status,
        installations: { active: 1, allowed: 1 },
        lastWebhook: null,
      },
    }),
    'First review',
  )
})

it('only exposes validated setup fields and fixed diagnostics to the browser', async (t) => {
  const keys = ['REVIEWER_API_URL', 'REVIEWER_API_TOKEN', 'DASHBOARD_API_TOKEN']
  const before = keys.map((key) => [key, process.env[key]] as const)
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  for (const key of keys) delete process.env[key]
  assert.deepEqual(await fetchSetupStatus(actor), { state: 'missing-token' })
  process.env.REVIEWER_API_TOKEN = 'fixture-token'
  process.env.REVIEWER_API_URL = 'http://user:private@localhost'
  assert.deepEqual(await fetchSetupStatus(actor), { state: 'invalid-url' })

  let code = 200
  let body = JSON.stringify({ ...status, debug: 'private' })
  const paths: string[] = []
  const server = createServer((request, response) => {
    paths.push(request.url ?? '')
    response.writeHead(code, {
      'content-type': 'application/json',
      location: '/elsewhere',
    })
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  process.env.REVIEWER_API_URL = `http://127.0.0.1:${address.port}/`
  assert.deepEqual(await fetchSetupStatus(actor), {
    state: 'connected',
    status,
  })
  for (const invalid of [
    'not JSON',
    JSON.stringify({ ...status, mode: 'demo' }),
    JSON.stringify({ ...status, installations: { active: 1, allowed: 2 } }),
    JSON.stringify({
      ...status,
      lastWebhook: { event: 'ping', receivedAt: 'private' },
    }),
    JSON.stringify({ ...status, padding: 'x'.repeat(5000) }),
  ]) {
    body = invalid
    assert.deepEqual(await fetchSetupStatus(actor), { state: 'unexpected' })
  }
  body = JSON.stringify({ error: 'private backend diagnostics' })
  for (const [http, state] of [
    [401, 'rejected'],
    [403, 'rejected'],
    [503, 'unavailable'],
    [404, 'unexpected'],
    [302, 'unreachable'],
  ] as const) {
    code = http
    assert.deepEqual(await fetchSetupStatus(actor), { state })
  }
  assert.ok(paths.every((path) => path === '/api/setup'))
})
