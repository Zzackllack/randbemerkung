import assert from 'node:assert/strict'
import { it } from 'node:test'
import { createLogger, silentLogger } from './logger'
import { createModelCatalog } from './models'

const options = {
  defaultModel: 'go-default',
  availableModels: ['go-default', 'go-configured'],
  catalogUrl: 'https://proxy.invalid/v1/models',
  catalogApiKey: 'test-catalog-credential',
  catalogPrefix: 'go-',
  logger: silentLogger,
}

it('shares catalog refreshes and selects only usable IDs from the configured namespace', async () => {
  const requests: Request[] = []
  const catalog = createModelCatalog({
    ...options,
    fetchImpl: async (url, init) => {
      requests.push(new Request(url, init))
      return Response.json({
        data: [
          'free',
          'go-first',
          'go-first',
          'not a model',
          'go-invalid value',
          `go-${options.catalogApiKey}`,
        ].map((id) => ({ id })),
      })
    },
  })
  const [first, second] = await Promise.all([
    catalog.getCatalog(),
    catalog.getCatalog(),
  ])
  assert.equal(first.source, 'catalog')
  assert.deepEqual(
    first.models.map((model) => model.id),
    ['go-first', 'go-default'],
  )
  assert.deepEqual(first, second)
  assert.deepEqual(await catalog.getCatalog(), first)
  assert.equal(requests.length, 1)
  assert.equal(requests[0]?.url, options.catalogUrl)
  assert.equal(requests[0]?.redirect, 'error')
  assert.equal(
    requests[0]?.headers.get('authorization'),
    `Bearer ${options.catalogApiKey}`,
  )
})

it('keeps catalog failures and secrets private and falls back to configured choices', async () => {
  const logs: string[] = []
  const logger = createLogger('test', {
    warn: (msg) => logs.push(msg),
    log: () => {},
    error: () => {},
  })
  const failures = [
    async () => {
      throw new Error(options.catalogApiKey)
    },
    async () => new Response(options.catalogApiKey, { status: 429 }),
    async () => new Response('not json'),
    async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
    async () => Response.json({ data: [{ id: 'free' }] }),
  ]
  for (const fetchImpl of failures) {
    const models = await createModelCatalog({
      ...options,
      logger,
      fetchImpl,
    }).getCatalog()
    assert.equal(models.source, 'configured')
    assert.deepEqual(
      models.models.map((model) => model.id),
      options.availableModels,
    )
  }
  assert.equal(logs.length, failures.length)
  assert.ok(!logs.join('').includes(options.catalogApiKey))
})

it('supports arbitrary compatible catalogs and shows the default offline', async () => {
  const models = await createModelCatalog({
    ...options,
    catalogPrefix: undefined,
    fetchImpl: async () => Response.json({ data: [{ id: 'org/model:tag' }] }),
  }).getCatalog()
  assert.equal(models.models[0]?.id, 'org/model:tag')
  const offline = await createModelCatalog({
    ...options,
    catalogUrl: undefined,
    availableModels: [],
  }).getCatalog()
  assert.equal(offline.source, 'fallback')
  assert.equal(offline.models[0]?.id, options.defaultModel)
})
