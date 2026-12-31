import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WebAuthConfig } from './auth-config'

export const TEST_SECRET = 'test-auth-secret-0123456789abcdef0123456789abcdef'
export const TEST_BASE_URL = 'http://127.0.0.1:3000'

export function baseTestConfig(
  overrides: Partial<WebAuthConfig> = {},
): WebAuthConfig {
  return {
    production: false,
    secret: TEST_SECRET,
    baseURL: TEST_BASE_URL,
    databasePath: ':memory:',
    migrationsDir: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    trustedOrigins: [new URL(TEST_BASE_URL).origin],
    oidcProviders: [],
    github: undefined,
    localAdminEnabled: true,
    allowedEmails: [],
    allowedDomains: [],
    allowedGitHubLogins: [],
    adminEmails: ['admin@example.test'],
    ...overrides,
  }
}

export function snapshotEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...env }
}

export function restoreEnv(snapshot: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in snapshot)) delete process.env[key]
  }
  Object.assign(process.env, snapshot)
}

export function clearAuthTestEnv(prefixes: string[]): void {
  for (const key of Object.keys(process.env)) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      delete process.env[key]
    }
  }
}

export function createTempDir(): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'randbemerkung-web-auth-'))
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}
