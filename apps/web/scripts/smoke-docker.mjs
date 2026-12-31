import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const image = process.env.WEB_SMOKE_IMAGE ?? 'randbemerkung-web:smoke'
const volume = 'rb-web-smoke-auth'
const container = 'rb-web-smoke'
const appOrigin = 'https://app.example.test'
const authSecret = 'docker-smoke-secret-0123456789abcdef0123456789abcdef'
const reviewerToken = 'docker-smoke-reviewer-token'
const adminEmail = 'admin@example.test'
const adminPassword = 'admin-password-1234'

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Could not allocate a port'))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

if (process.env.WEB_SMOKE_SKIP_BUILD !== '1') {
  const build = run(
    'docker',
    ['build', '-f', 'apps/web/Dockerfile', '-t', image, '.'],
    { cwd: repoRoot, stdio: 'inherit' },
  )
  assert.equal(build.status, 0, 'docker build failed')
}

const webPort = await freePort()
const reviewerPort = await freePort()
const baseUrl = `http://127.0.0.1:${webPort}`
const authEnv = [
  '-e',
  'NODE_ENV=production',
  '-e',
  `PORT=${webPort}`,
  '-e',
  `BETTER_AUTH_SECRET=${authSecret}`,
  '-e',
  `BETTER_AUTH_URL=${appOrigin}`,
  '-e',
  'AUTH_DATABASE_PATH=/data/auth.db',
  '-e',
  'AUTH_MIGRATIONS_DIR=/app/migrations',
  '-e',
  'AUTH_LOCAL_ADMIN_ENABLED=true',
  '-e',
  `AUTH_ADMIN_EMAILS=${adminEmail}`,
  '-e',
  'AUTH_ALLOWED_EMAILS=viewer@example.test',
  '-e',
  `REVIEWER_API_URL=http://127.0.0.1:${reviewerPort}`,
  '-e',
  `REVIEWER_API_TOKEN=${reviewerToken}`,
]

let lastReviewerRequest = null
const reviewer = createHttpServer((request, response) => {
  lastReviewerRequest = {
    method: request.method,
    url: request.url,
    headers: request.headers,
  }
  response.writeHead(200, { 'content-type': 'application/json' })
  if (request.url === '/api/overview') {
    response.end(
      JSON.stringify({
        counts: {
          total: 0,
          queued: 0,
          running: 0,
          completed: 0,
          failed: 0,
          skipped: 0,
        },
        installations: { total: 0, allowed: 0 },
        recentRuns: [],
        runtime: {
          mode: 'demo',
          agentRunner: 'demo-agent',
          githubAppConfigured: false,
          webhookConfigured: false,
        },
        models: ['go-kimi-k3'],
      }),
    )
  } else {
    response.end(JSON.stringify({ error: 'not found' }))
  }
})
await new Promise((resolve) =>
  reviewer.listen(reviewerPort, '127.0.0.1', resolve),
)

function startContainer() {
  const started = run('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    container,
    '--network',
    'host',
    '-v',
    `${volume}:/data`,
    ...authEnv,
    image,
  ])
  assert.equal(started.status, 0, `docker run failed: ${started.stderr}`)
}

async function waitForLogin() {
  for (let attempt = 0; attempt < 120; attempt++) {
    const ps = run('docker', ['inspect', '-f', '{{.State.Running}}', container])
    if (ps.status !== 0 || ps.stdout.trim() !== 'true') {
      const logs = run('docker', ['logs', container])
      throw new Error(`container exited\n${logs.stdout}\n${logs.stderr}`)
    }
    try {
      const response = await fetch(`${baseUrl}/login`)
      if (response.ok) return
    } catch {}
    await delay(150)
  }
  throw new Error('container did not become ready')
}

try {
  run('docker', ['rm', '-f', container])
  run('docker', ['volume', 'rm', '-f', volume])
  let result = run('docker', ['volume', 'create', volume])
  assert.equal(result.status, 0, result.stderr)

  // Fail fast in the image with missing secret.
  const envWithoutSecret = []
  for (let index = 0; index < authEnv.length; index += 2) {
    if (
      authEnv[index] === '-e' &&
      authEnv[index + 1]?.startsWith('BETTER_AUTH_SECRET=')
    ) {
      continue
    }
    envWithoutSecret.push(authEnv[index], authEnv[index + 1])
  }
  result = run('docker', ['run', '--rm', ...envWithoutSecret, image])
  assert.notEqual(result.status, 0, 'container should fail without auth secret')
  assert.match(result.stdout + result.stderr, /BETTER_AUTH_SECRET/)
  console.log('PASS image fail-fast on missing auth config')

  // Create local admin in the persistent volume using the bundled CLI.
  result = run(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '-v',
      `${volume}:/data`,
      ...authEnv,
      image,
      'node',
      'create-admin.mjs',
      '--email',
      adminEmail,
      '--password-stdin',
    ],
    { input: adminPassword },
  )
  assert.equal(
    result.status,
    0,
    `create-admin failed:\n${result.stdout}\n${result.stderr}`,
  )
  assert.match(result.stdout, /Created local admin/)
  console.log('PASS bundled create-admin CLI in runtime image')

  startContainer()
  await waitForLogin()
  const logs = run('docker', ['logs', container])
  assert.match(logs.stdout + logs.stderr, /web_auth_ready/)
  const imageFiles = run('docker', [
    'exec',
    container,
    'sh',
    '-c',
    'test ! -d /app/src && test -f /app/migrations/meta/_journal.json && test -f /app/create-admin.mjs',
  ])
  assert.equal(
    imageFiles.status,
    0,
    'runtime image contains unexpected source or lacks migrations',
  )
  result = run('docker', [
    'exec',
    container,
    'node',
    '-e',
    "const fs=require('fs'); if(!fs.existsSync('/data/auth.db')) process.exit(1); const Database=require('/app/node_modules/better-sqlite3'); const db=new Database('/data/auth.db',{readonly:true}); const tables=db.prepare(\"select name from sqlite_master where type='table'\").all().map(r=>r.name); console.log(tables.join(',')); if(!['user','session','account','verification'].every(t=>tables.includes(t))) process.exit(1);",
  ])
  assert.equal(
    result.status,
    0,
    `migration verification failed: ${result.stdout}\n${result.stderr}`,
  )
  console.log('PASS container startup migrations and trimmed runtime layout')

  const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: appOrigin },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`)
  }
  const cookie = (signIn.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(';')[0])
    .join('; ')
  assert.match(cookie, /session_token=/)

  const page = await fetch(`${baseUrl}/`, { headers: { cookie } })
  const html = await page.text()
  assert.equal(page.status, 200, html.slice(0, 400))
  assert.match(html, /admin@example\.test/)
  assert.equal(
    lastReviewerRequest?.headers['x-randbemerkung-actor-email'],
    adminEmail,
  )
  assert.equal(
    lastReviewerRequest?.headers.authorization,
    `Bearer ${reviewerToken}`,
  )
  console.log('PASS container login, SSR dashboard and reviewer actor headers')

  run('docker', ['stop', '-t', '5', container])
  startContainer()
  await waitForLogin()
  const afterRestart = await fetch(`${baseUrl}/`, { headers: { cookie } })
  const restartHtml = await afterRestart.text()
  assert.equal(afterRestart.status, 200, restartHtml.slice(0, 400))
  assert.match(restartHtml, /admin@example\.test/)
  console.log('PASS container restart persistence with named auth volume')
} finally {
  run('docker', ['stop', '-t', '3', container])
  run('docker', ['rm', '-f', container])
  run('docker', ['volume', 'rm', '-f', volume])
  reviewer.closeAllConnections()
  reviewer.close()
}
