import { createPrivateKey } from 'node:crypto'
import {
  DEFAULT_MODEL,
  modelIdSchema,
  serviceUrlSchema,
} from '@randbemerkung/core'

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export interface BaseConfig {
  host: string
  port: number
  databasePath: string
  migrationsDir?: string
  dashboardApiToken?: string
  agentTimeoutMs: number
  defaultModel: string
  checkName: string
  availableModels: string[]
  modelCatalogUrl?: string
  modelCatalogApiKey?: string
  modelCatalogPrefix?: string
}

export interface DemoConfig extends BaseConfig {
  mode: 'demo'
  demoDelayMs: number
}

export interface ProductionConfig extends BaseConfig {
  mode: 'production'
  dashboardApiToken: string
  github: {
    appId: number
    privateKey: string
    webhookSecret: string
  }
  agent: {
    name: string
    url: string
    token: string
  }
}

export type AppConfig = DemoConfig | ProductionConfig

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const mode = readString(env, 'REVIEWER_MODE') ?? 'demo'
  if (mode !== 'demo' && mode !== 'production') {
    throw new ConfigError('REVIEWER_MODE must be "demo" or "production"')
  }

  const base: BaseConfig = {
    host: readString(env, 'HOST') ?? '0.0.0.0',
    port: readInt(env, 'PORT', 8790, 1, 65_535),
    databasePath: readString(env, 'DATABASE_PATH') ?? './data/randbemerkung.db',
    migrationsDir: readString(env, 'MIGRATIONS_DIR'),
    dashboardApiToken: readString(env, 'DASHBOARD_API_TOKEN'),
    agentTimeoutMs: readInt(env, 'AGENT_TIMEOUT_MS', 600_000, 1_000, 3_600_000),
    defaultModel: readString(env, 'DEFAULT_MODEL') ?? DEFAULT_MODEL,
    checkName: readString(env, 'REVIEW_CHECK_NAME') ?? 'Randbemerkung',
    availableModels: splitList(env.AVAILABLE_MODELS),
    modelCatalogUrl: readString(env, 'MODEL_CATALOG_URL'),
    modelCatalogApiKey: readString(env, 'MODEL_CATALOG_API_KEY'),
    modelCatalogPrefix: readString(env, 'MODEL_CATALOG_PREFIX'),
  }

  if (!modelIdSchema.safeParse(base.defaultModel).success)
    throw new ConfigError('Invalid DEFAULT_MODEL')
  if (base.availableModels.some((id) => !modelIdSchema.safeParse(id).success))
    throw new ConfigError('Invalid AVAILABLE_MODELS')
  if (
    base.modelCatalogUrl &&
    !serviceUrlSchema.safeParse(base.modelCatalogUrl).success
  )
    throw new ConfigError('Invalid MODEL_CATALOG_URL')
  if (
    base.modelCatalogPrefix &&
    !modelIdSchema.safeParse(base.modelCatalogPrefix).success
  )
    throw new ConfigError('Invalid MODEL_CATALOG_PREFIX')

  if (mode === 'demo') {
    return {
      ...base,
      mode: 'demo',
      demoDelayMs: readInt(env, 'DEMO_DELAY_MS', 550, 0, 30_000),
    }
  }

  const dashboardApiToken = required(env, 'DASHBOARD_API_TOKEN')
  if (dashboardApiToken.length < 16) {
    throw new ConfigError(
      'DASHBOARD_API_TOKEN must be at least 16 characters in production',
    )
  }
  const webhookSecret = required(env, 'GITHUB_WEBHOOK_SECRET')
  if (webhookSecret.length < 16) {
    throw new ConfigError(
      'GITHUB_WEBHOOK_SECRET must be at least 16 characters in production',
    )
  }
  const privateKey = required(env, 'GITHUB_APP_PRIVATE_KEY').replace(
    /\\n/g,
    '\n',
  )
  try {
    const key = createPrivateKey({ key: privateKey, format: 'pem' })
    if (key.asymmetricKeyType !== 'rsa') throw new Error('Expected an RSA key')
  } catch {
    // OpenSSL errors can reveal key details. Report only the variable name.
    throw new ConfigError(
      'GITHUB_APP_PRIVATE_KEY must be an unencrypted RSA private key in PEM format',
    )
  }
  const appIdRaw = required(env, 'GITHUB_APP_ID')
  if (!/^[1-9]\d*$/.test(appIdRaw) || !Number.isSafeInteger(Number(appIdRaw)))
    throw new ConfigError(
      'GITHUB_APP_ID must be a positive numeric GitHub App ID',
    )
  const agentUrl = required(env, 'AGENT_RUNNER_URL')
  if (!serviceUrlSchema.safeParse(agentUrl).success) {
    throw new ConfigError('AGENT_RUNNER_URL must be a valid http(s) URL')
  }
  const agentToken = required(env, 'AGENT_RUNNER_TOKEN')
  if (!/^[!-~]{16,512}$/.test(agentToken)) {
    throw new ConfigError(
      'AGENT_RUNNER_TOKEN must be 16 to 512 printable non-space ASCII characters',
    )
  }

  if (new Set([agentToken, webhookSecret, dashboardApiToken]).size !== 3) {
    throw new ConfigError(
      'Use distinct dashboard, webhook and agent runner secrets',
    )
  }
  return {
    ...base,
    mode: 'production',
    dashboardApiToken,
    github: {
      appId: Number(appIdRaw),
      privateKey,
      webhookSecret,
    },
    agent: {
      name: readString(env, 'AGENT_RUNNER_NAME') ?? 'agent-container',
      url: agentUrl,
      token: agentToken,
    },
  }
}

function readString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = readString(env, key)
  if (!value) {
    throw new ConfigError(
      `Missing required environment variable ${key} for production mode`,
    )
  }
  return value.trim()
}

function readInt(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readString(env, key)
  if (raw === undefined) return fallback
  if (!/^\d+$/.test(raw.trim())) {
    throw new ConfigError(`${key} must be an integer`)
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be between ${min} and ${max}`)
  }
  return value
}

function splitList(value: string | undefined): string[] {
  if (!value) return []
  return [
    ...new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
}
