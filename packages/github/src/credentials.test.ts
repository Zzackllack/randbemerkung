import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { it } from 'node:test'
import { AppCredentials } from './credentials'

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const identity = {
  appId: 123,
  privateKey: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
}
const target = {
  installationId: 42,
  repoFullName: 'acme/widgets',
  repositoryId: 100,
}
const repository = { id: 100, full_name: 'acme/widgets' }

function fixture(overrides: Record<string, unknown> = {}, revokeStatus = 204) {
  const calls: {
    path: string
    method: string
    body: unknown
    actor: string
  }[] = []
  let index = 0
  const credentials = new AppCredentials(identity, async (url, init) => {
    const auth = new Headers(init?.headers).get('authorization') ?? ''
    const actor = /^bearer [^.]+\.[^.]+\.[^.]+$/i.test(auth)
      ? 'app'
      : (auth.split(' ')[1] ?? '')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const path = new URL(String(url)).pathname
    assert.equal(new URL(String(url)).origin, 'https://api.github.com')
    assert.equal(init?.redirect, 'error')
    assert.ok(init?.signal)
    calls.push({ path, method: init?.method ?? '', body, actor })
    if (path === '/installation/token')
      return new Response(null, { status: revokeStatus })
    if (path.endsWith('/access_tokens'))
      return Response.json(
        {
          token: `ghs_fixture_${++index}`,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          repository_selection: 'selected',
          repositories: [repository],
          permissions: { metadata: 'read', ...body.permissions },
          ...overrides,
        },
        { status: 201 },
      )
    return Response.json([])
  })
  return { credentials, calls }
}

it('authenticates as the App and keeps checkout and publication grants separate', async () => {
  const { credentials, calls } = fixture()
  const client = await credentials.client(42, 'acme/widgets')
  assert.equal(await credentials.client(42, 'acme/widgets'), client)
  await client.rest.pulls.listFiles({
    owner: 'acme',
    repo: 'widgets',
    pull_number: 7,
  })
  const observed: string[] = []
  for (const _ of [1, 2]) {
    const value = await credentials.withCheckoutToken(target, async (token) => {
      observed.push(token)
      return 'done'
    })
    assert.equal(value, 'done')
  }
  assert.deepEqual(observed, ['ghs_fixture_2', 'ghs_fixture_3'])
  assert.deepEqual(
    calls.map(({ method, path, actor }) => [method, path, actor]),
    [
      ['POST', '/app/installations/42/access_tokens', 'app'],
      ['GET', '/repos/acme/widgets/pulls/7/files', 'ghs_fixture_1'],
      ['POST', '/app/installations/42/access_tokens', 'app'],
      ['DELETE', '/installation/token', 'ghs_fixture_2'],
      ['POST', '/app/installations/42/access_tokens', 'app'],
      ['DELETE', '/installation/token', 'ghs_fixture_3'],
    ],
  )
  assert.deepEqual(calls[0]?.body, {
    repositories: ['widgets'],
    permissions: { pull_requests: 'write', checks: 'write' },
  })
  assert.deepEqual(calls[2]?.body, {
    repository_ids: [100],
    permissions: { contents: 'read' },
  })
  assert.equal(await credentials.client(42, 'acme/widgets'), client)
  assert.notEqual(await credentials.client(43, 'acme/widgets'), client)
  await assert.rejects(credentials.client(43, 'acme/another'), /scope/)
  assert.equal(calls.at(-1)?.method, 'DELETE')
})

it('rejects and revokes ambiguous, expired or overprivileged checkout grants before execution', async () => {
  for (const change of [
    { repositories: undefined },
    { repositories: [] },
    { repositories: [repository, repository] },
    { repositories: [{ ...repository, id: 999 }] },
    { repositories: [{ ...repository, full_name: 'elsewhere/widgets' }] },
    { repository_selection: 'all' },
    { expires_at: new Date(0).toISOString() },
    { permissions: { contents: 'write' } },
    { permissions: { contents: 'read', pull_requests: 'write' } },
    { permissions: { contents: 'read', issues: 'read' } },
    { permissions: {} },
  ]) {
    const { credentials, calls } = fixture(change)
    let invoked = false
    await assert.rejects(
      credentials.withCheckoutToken(target, async () => {
        invoked = true
      }),
      /scope/,
    )
    assert.equal(invoked, false)
    assert.equal(calls.at(-1)?.path, '/installation/token')
    assert.equal(calls.at(-1)?.actor, 'ghs_fixture_1')
  }
})

it('revokes on runner failure and refuses to publish after unexpected revocation errors', async () => {
  for (const status of [204, 401, 403, 503]) {
    const { credentials, calls } = fixture({}, status)
    const run = credentials.withCheckoutToken(target, async () => 'review')
    if (status === 204 || status === 401) assert.equal(await run, 'review')
    else await assert.rejects(run, /Could not revoke/)
    await assert.rejects(
      credentials.withCheckoutToken(target, async () => {
        throw new Error('HTTP 429')
      }),
      /HTTP 429/,
    )
    assert.equal(calls.filter((call) => call.method === 'DELETE').length, 2)
  }
})

it('revokes an overprivileged publication grant and never caches it', async () => {
  for (const extra of ['contents', 'workflows', 'issues']) {
    const permissions: Record<string, string> = {
      pull_requests: 'write',
      checks: 'write',
      [extra]: 'write',
    }
    const { credentials, calls } = fixture({ permissions })
    await assert.rejects(credentials.client(42, 'acme/widgets'), /scope/)
    assert.equal(calls[1]?.path, '/installation/token')
    assert.equal(calls[1]?.method, 'DELETE')
    assert.equal(calls[1]?.actor, 'ghs_fixture_1')

    delete permissions[extra]
    const client = await credentials.client(42, 'acme/widgets')
    assert.equal(await credentials.client(42, 'acme/widgets'), client)
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[2]?.body, {
      repositories: ['widgets'],
      permissions: { pull_requests: 'write', checks: 'write' },
    })
  }
})

it('issues a contents:read client for checkout and revokes after the callback', async () => {
  const { credentials, calls } = fixture()
  const result = await credentials.withCheckoutClient(
    target,
    async (client) => {
      await client.rest.git.getBlob({
        owner: 'acme',
        repo: 'widgets',
        file_sha: 'abc',
      })
      return 'done'
    },
  )
  assert.equal(result, 'done')
  const tokenCall = calls.find((call) => call.path.endsWith('/access_tokens'))
  assert.deepEqual(tokenCall?.body, {
    repository_ids: [100],
    permissions: { contents: 'read' },
  })
  assert.ok(
    calls.some(
      (call) => call.path === '/installation/token' && call.method === 'DELETE',
    ),
  )
})
