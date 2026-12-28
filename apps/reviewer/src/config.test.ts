import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConfigError, loadConfig } from './config'

const productionEnv = {
  REVIEWER_MODE: 'production',
  DASHBOARD_API_TOKEN: 'dashboard-token-123456',
  GITHUB_APP_ID: '12345',
  GITHUB_APP_PRIVATE_KEY:
    '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
  GITHUB_WEBHOOK_SECRET: 'webhook-secret-123456',
  AGENT_RUNNER_URL: 'http://agent-container:8791',
  AGENT_RUNNER_TOKEN: 'agent-runner-token-123456',
} satisfies NodeJS.ProcessEnv

describe('loadConfig', () => {
  it('defaults to demo mode with a local database', () => {
    const config = loadConfig({})
    assert.equal(config.mode, 'demo')
    assert.equal(config.port, 8790)
    assert.equal(config.databasePath, './data/randbemerkung.db')
    assert.equal(config.defaultModel, 'go-kimi-k3')
    assert.equal(config.checkName, 'Randbemerkung')
    if (config.mode === 'demo') assert.equal(config.demoDelayMs, 550)
  })

  it('fails fast when production credentials are missing', () => {
    assert.throws(
      () => loadConfig({ REVIEWER_MODE: 'production' }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message.includes('DASHBOARD_API_TOKEN'),
    )
  })

  it('parses a complete production configuration', () => {
    const config = loadConfig({
      ...productionEnv,
      AVAILABLE_MODELS: 'go-kimi-k3, go-other,go-kimi-k3',
      MODEL_CATALOG_URL: 'http://bridge:8787/v1/models',
    })
    assert.equal(config.mode, 'production')
    assert.deepEqual(config.availableModels, ['go-kimi-k3', 'go-other'])
    if (config.mode === 'production') {
      assert.equal(config.github.appId, 12345)
      assert.match(config.github.privateKey, /BEGIN PRIVATE KEY/)
      assert.match(config.github.privateKey, /\nabc\n/)
      assert.equal(config.agent.url, 'http://agent-container:8791')
    }
  })

  it('rejects an unknown mode and invalid numbers', () => {
    assert.throws(() => loadConfig({ REVIEWER_MODE: 'staging' }), ConfigError)
    assert.throws(() => loadConfig({ PORT: 'abc' }), ConfigError)
    assert.throws(() => loadConfig({ PORT: '70000' }), ConfigError)
  })

  it('rejects invalid routing and catalog config without printing values', () => {
    for (const [key, value] of [
      ['DEFAULT_MODEL', '--invalid'],
      ['AVAILABLE_MODELS', 'go-valid,wrong name'],
      ['MODEL_CATALOG_URL', 'https://user:secret@example.invalid/models'],
      ['MODEL_CATALOG_PREFIX', '?secret='],
      ['AGENT_RUNNER_URL', 'https://example.invalid/reviews?key=secret'],
    ] as const) {
      assert.throws(
        () => loadConfig({ ...productionEnv, [key]: value }),
        (error: unknown) =>
          error instanceof ConfigError &&
          error.message.includes(key) &&
          !error.message.includes(value),
      )
    }
  })

  it('rejects weak secrets in production', () => {
    assert.throws(
      () => loadConfig({ ...productionEnv, DASHBOARD_API_TOKEN: 'short' }),
      /DASHBOARD_API_TOKEN/,
    )
    assert.throws(
      () => loadConfig({ ...productionEnv, GITHUB_APP_ID: 'abc' }),
      /GITHUB_APP_ID/,
    )
    assert.throws(
      () =>
        loadConfig({
          ...productionEnv,
          AGENT_RUNNER_URL: 'not a url',
        }),
      /AGENT_RUNNER_URL/,
    )
  })
})
