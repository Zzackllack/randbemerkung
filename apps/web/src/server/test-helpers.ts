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

export function createTempDir(): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'randbemerkung-web-auth-'))
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}
