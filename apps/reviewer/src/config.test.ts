import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { describe, it } from 'node:test'
import { ConfigError, loadConfig } from './config'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const pem = privateKey
  .export({ format: 'pem', type: 'pkcs1' })
  .toString()
  .trim()

const productionEnv = {
  REVIEWER_MODE: 'production',
  DASHBOARD_API_TOKEN: 'dashboard-token-123456',
  GITHUB_APP_ID: '12345',
  GITHUB_APP_PRIVATE_KEY: pem.replaceAll('\n', '\\n'),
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
      assert.equal(config.github.privateKey, pem)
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

  it('parses RSA PEM keys and rejects malformed, encrypted, public and unrelated keys', () => {
    const pkcs8 = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    assert.equal(
      loadConfig({ ...productionEnv, GITHUB_APP_PRIVATE_KEY: pkcs8 }).mode,
      'production',
    )
    const unrelated = generateKeyPairSync('ed25519').privateKey
    for (const value of [
      '-----BEGIN PRIVATE KEY-----\\nmalformed-data\\n-----END PRIVATE KEY-----',
      publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      unrelated.export({ format: 'pem', type: 'pkcs8' }).toString(),
      privateKey
        .export({
          format: 'pem',
          type: 'pkcs8',
          cipher: 'aes-256-cbc',
          passphrase: 'for-test-only',
        })
        .toString(),
    ]) {
      assert.throws(
        () => loadConfig({ ...productionEnv, GITHUB_APP_PRIVATE_KEY: value }),
        (error: unknown) =>
          error instanceof ConfigError &&
          error.message.includes('GITHUB_APP_PRIVATE_KEY') &&
          !error.message.includes(value),
      )
    }
    for (const id of ['0', '9007199254740992', '001', '1e3']) {
      assert.throws(
        () => loadConfig({ ...productionEnv, GITHUB_APP_ID: id }),
        /GITHUB_APP_ID/,
      )
    }
    assert.throws(
      () =>
        loadConfig({
          ...productionEnv,
          AGENT_RUNNER_TOKEN: productionEnv.DASHBOARD_API_TOKEN,
        }),
      /distinct/,
    )
    assert.throws(
      () =>
        loadConfig({
          ...productionEnv,
          AGENT_RUNNER_TOKEN: 'agent token with spaces',
        }),
      /AGENT_RUNNER_TOKEN/,
    )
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
