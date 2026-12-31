import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createWebAuth } from '../server/auth'
import {
  baseTestConfig,
  createTempDir,
  TEST_BASE_URL,
  TEST_SECRET,
} from '../server/test-helpers'

const SCRIPT = fileURLToPath(new URL('./create-admin.ts', import.meta.url))
const ADMIN_EMAIL = 'admin@example.test'
const ADMIN_PASSWORD = 'admin-password-1234'

function cliEnv(
  databasePath: string,
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (
      key.startsWith('AUTH_') ||
      key.startsWith('BETTER_AUTH_') ||
      key.startsWith('REVIEWER_') ||
      key === 'DASHBOARD_API_TOKEN' ||
      key === 'NODE_ENV'
    ) {
      continue
    }
    env[key] = value
  }
  Object.assign(env, {
    NODE_ENV: 'test',
    BETTER_AUTH_SECRET: TEST_SECRET,
    BETTER_AUTH_URL: TEST_BASE_URL,
    AUTH_DATABASE_PATH: databasePath,
    AUTH_MIGRATIONS_DIR: baseTestConfig().migrationsDir ?? '',
    AUTH_LOCAL_ADMIN_ENABLED: 'true',
    AUTH_ADMIN_EMAILS: ADMIN_EMAIL,
    ...overrides,
  })
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key]
  }
  return env
}

function runCli(
  args: string[],
  options: {
    databasePath: string
    input?: string
    env?: Record<string, string | undefined>
  },
) {
  return spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
    encoding: 'utf8',
    env: cliEnv(options.databasePath, options.env),
    input: options.input,
    timeout: 30_000,
  })
}

describe('create-admin CLI', () => {
  it('prints help without touching the auth database', () => {
    const temp = createTempDir()
    try {
      const databasePath = join(temp.dir, 'auth.db')
      const result = runCli(['--help'], { databasePath })
      assert.equal(result.status, 0)
      assert.match(
        result.stdout,
        /Usage: pnpm --filter @randbemerkung\/web auth:create-admin/,
      )
      assert.equal(existsSync(databasePath), false)
    } finally {
      temp.cleanup()
    }
  })

  it('fails with clear errors for bad config, non-TTY prompting and non-admin emails', () => {
    const temp = createTempDir()
    try {
      const databasePath = join(temp.dir, 'auth.db')
      const missingSecret = runCli(
        ['--email', ADMIN_EMAIL, '--password-stdin'],
        {
          databasePath,
          input: ADMIN_PASSWORD,
          env: { BETTER_AUTH_SECRET: undefined },
        },
      )
      assert.equal(missingSecret.status, 1)
      assert.match(
        missingSecret.stderr,
        /Auth configuration error: BETTER_AUTH_SECRET/,
      )

      const missingPasswordStdin = runCli(['--email', ADMIN_EMAIL], {
        databasePath,
      })
      assert.equal(missingPasswordStdin.status, 1)
      assert.match(missingPasswordStdin.stderr, /--password-stdin/)

      const notAdmin = runCli(
        ['--email', 'viewer@example.test', '--password-stdin'],
        { databasePath, input: ADMIN_PASSWORD },
      )
      assert.equal(notAdmin.status, 1)
      assert.match(notAdmin.stderr, /AUTH_ADMIN_EMAILS/)

      const disabled = runCli(['--email', ADMIN_EMAIL, '--password-stdin'], {
        databasePath,
        input: ADMIN_PASSWORD,
        env: { AUTH_LOCAL_ADMIN_ENABLED: 'false' },
      })
      assert.equal(disabled.status, 1)
      assert.match(
        disabled.stderr,
        /AUTH_ADMIN_EMAILS|AUTH_LOCAL_ADMIN_ENABLED/,
      )
    } finally {
      temp.cleanup()
    }
  })

  it('creates a verified local admin from --password-stdin and rejects duplicates', async () => {
    const temp = createTempDir()
    try {
      const databasePath = join(temp.dir, 'auth.db')
      const created = runCli(
        ['--email', ADMIN_EMAIL, '--name', 'Admin User', '--password-stdin'],
        { databasePath, input: `${ADMIN_PASSWORD}\n` },
      )
      assert.equal(
        created.status,
        0,
        `stdout:\n${created.stdout}\nstderr:\n${created.stderr}`,
      )
      assert.match(created.stdout, /Created local admin admin@example\.test/)

      const webAuth = createWebAuth(
        baseTestConfig({
          databasePath,
          localAdminEnabled: true,
          adminEmails: [ADMIN_EMAIL],
        }),
      )
      try {
        const row = webAuth.sqlite
          .prepare('select name, email_verified from user where email = ?')
          .get(ADMIN_EMAIL) as { name: string; email_verified: number }
        assert.equal(row.name, 'Admin User')
        assert.equal(row.email_verified, 1)
        const account = webAuth.sqlite
          .prepare(
            "select password from account where provider_id = 'credential'",
          )
          .get() as { password: string }
        assert.ok(account.password.length > 20)
        assert.notEqual(account.password, ADMIN_PASSWORD)

        const signIn = await webAuth.auth.handler(
          new Request(`${TEST_BASE_URL}/api/auth/sign-in/email`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: TEST_BASE_URL,
            },
            body: JSON.stringify({
              email: ADMIN_EMAIL,
              password: ADMIN_PASSWORD,
            }),
          }),
        )
        assert.equal(signIn.status, 200)
      } finally {
        webAuth.close()
      }

      const duplicate = runCli(['--email', ADMIN_EMAIL, '--password-stdin'], {
        databasePath,
        input: ADMIN_PASSWORD,
      })
      assert.equal(duplicate.status, 1)
      assert.match(duplicate.stderr, /already exists/)
    } finally {
      temp.cleanup()
    }
  })
})
