import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { toJSON } from 'seroval'

const webDir = fileURLToPath(new URL('../', import.meta.url))
const outputEntry = join(webDir, '.output/server/index.mjs')
const cliEntry = join(webDir, 'dist/cli/create-admin.mjs')
if (!existsSync(outputEntry) || !existsSync(cliEntry)) {
  console.error(
    'Built web output is missing. Run `pnpm --filter @randbemerkung/web build` first.',
  )
  process.exit(1)
}

const appOrigin = 'https://app.example.test'
const authSecret = 'built-smoke-secret-0123456789abcdef0123456789abcdef'
const reviewerToken = 'built-smoke-reviewer-token'
const adminEmail = 'admin@example.test'
const adminPassword = 'admin-password-1234'
const migrationDir = join(webDir, 'drizzle')
const tempDir = mkdtempSync(join(tmpdir(), 'rb-web-built-smoke-'))
const databasePath = join(tempDir, 'auth.db')
const children = []

const now = new Date().toISOString()
const sampleRun = {
  id: 'run-1',
  installationId: 1,
  repoFullName: 'demo-org/sample',
  prNumber: 42,
  prTitle: 'Built smoke PR',
  prAuthor: 'dev',
  headSha: 'a'.repeat(40),
  baseSha: 'b'.repeat(40),
  trigger: 'manual',
  status: 'queued',
  verdict: null,
  summary: null,
  model: 'go-kimi-k3',
  effectiveModel: null,
  checkName: null,
  checkRunId: null,
  checkConclusion: null,
  reviewId: null,
  reviewUrl: null,
  error: null,
  createdAt: now,
  startedAt: null,
  finishedAt: null,
}
const skippedRun = {
  ...sampleRun,
  id: 'run-docs',
  trigger: 'opened',
  status: 'skipped',
  prTitle: 'Update the installation guide',
  summary: 'Only documentation changed.',
  checkName: 'Code review',
  checkRunId: 42,
  checkConclusion: 'neutral',
  startedAt: now,
  finishedAt: now,
}
const protectedRun = {
  ...sampleRun,
  id: 'run-protected',
  status: 'completed',
  verdict: 'comment',
  summary: 'Human approval required — protected paths.',
  checkName: 'Randbemerkung',
  checkRunId: 77,
  checkConclusion: 'action_required',
  protectedMatches: [{ path: 'CODEOWNERS', pattern: '**/CODEOWNERS' }],
  standards: {
    baseSha: 'b'.repeat(40),
    rules: [
      {
        path: '.randbemerkung/rules.md',
        blobSha: 'c'.repeat(40),
        scope: '',
        matchedFiles: 1,
        truncated: false,
      },
    ],
    notes: [],
  },
  requirements: [
    {
      requirement: 'Reject expired tokens before loading users',
      source: 'issue #12',
      status: 'missing',
      evidence: 'src/session.ts never checks payload.exp.',
    },
    {
      requirement: 'Validate request bodies',
      source: 'PR description',
      status: 'verified',
      evidence: 'src/api/handler.ts returns 400 on invalid input.',
    },
  ],
  startedAt: now,
  finishedAt: now,
}
const sampleInstallation = {
  id: 1,
  accountLogin: 'demo-org',
  accountType: 'Organization',
  state: 'active',
  allowed: true,
  createdAt: now,
  updatedAt: now,
}
let settings = {
  defaultModel: 'go-kimi-k3',
  checkName: 'Randbemerkung',
  blockOnRequestChanges: true,
  minInlineSeverity: 'nit',
  requestChangesSeverity: 'major',
  failCheckSeverity: 'major',
  maxInlineComments: 50,
  reviewDrafts: false,
  reviewForks: false,
  reviewBots: false,
  protectedPaths: ['**/CODEOWNERS', '.github/workflows/**'],
}

function readNodeRequestBody(request) {
  return new Promise((resolve) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () =>
      resolve(Buffer.concat(chunks).toString('utf8') || undefined),
    )
  })
}

const reviewerRequests = []
const auditEvents = []
const reviewer = createHttpServer((request, response) => {
  void (async () => {
    const rawBody = await readNodeRequestBody(request)
    reviewerRequests.push({
      method: request.method ?? 'GET',
      url: request.url ?? '/',
      headers: request.headers,
      body: rawBody ? JSON.parse(rawBody) : undefined,
    })
    const send = (body) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    const url = request.url ?? '/'
    if (url === '/api/setup') {
      return send({
        mode: 'production',
        installations: { active: 2, allowed: 0 },
        lastWebhook: { event: 'installation', receivedAt: now },
        debug: 'private-backend-value',
      })
    }
    if (url === '/api/overview') {
      return send({
        counts: {
          total: 2,
          queued: 1,
          running: 0,
          completed: 0,
          failed: 0,
          skipped: 1,
        },
        installations: { total: 1, allowed: 1 },
        recentRuns: [sampleRun, skippedRun],
        runtime: {
          mode: 'demo',
          agentRunner: 'demo-agent',
          githubAppConfigured: false,
          webhookConfigured: false,
        },
        models: ['go-kimi-k3'],
      })
    }
    if (url === '/api/audit') {
      return send({
        events: [
          {
            id: 1,
            createdAt: now,
            actor: { id: 'admin', email: adminEmail, role: 'admin' },
            action: {
              kind: 'installation_access',
              installationId: 42,
              accountLogin: 'acme-audit-fixture',
              allowed: true,
            },
          },
          ...auditEvents,
        ],
        nextBefore: null,
      })
    }
    if (url.startsWith('/api/runs?') || url === '/api/runs') {
      return send({ runs: [sampleRun, skippedRun] })
    }
    if (url === '/api/runs/run-docs')
      return send({ ...skippedRun, findings: [] })
    if (url === '/api/runs/run-protected')
      return send({ ...protectedRun, findings: [] })
    if (url === '/api/runs/run-1/retry') return send({ run: sampleRun })
    if (url === '/api/runs/run-1') return send({ ...sampleRun, findings: [] })
    if (url === '/api/installations') {
      return send({ installations: [sampleInstallation] })
    }
    if (url.startsWith('/api/installations/')) {
      return send({ installation: sampleInstallation })
    }
    if (url === '/api/settings' && request.method === 'GET') {
      return send({ settings })
    }
    if (url === '/api/settings' && request.method === 'PUT') {
      const previous = settings
      settings = rawBody ? JSON.parse(rawBody) : settings
      auditEvents.push({
        id: auditEvents.length + 2,
        createdAt: now,
        actor: { id: 'admin', email: adminEmail, role: 'admin' },
        action: { kind: 'settings', previous, settings },
      })
      return send({ settings })
    }
    if (url === '/api/models') {
      return send({
        models: [{ id: 'go-kimi-k3', label: 'go-kimi-k3' }],
        source: 'fallback',
      })
    }
    if (url === '/api/repository-models' && request.method === 'GET') {
      return send({
        repositories: [
          {
            installationId: 1,
            repositoryId: 42,
            fullName: 'demo-org/sample',
            model: null,
          },
        ],
      })
    }
    if (url === '/api/repository-models' && request.method === 'PUT') {
      return send({
        repository: {
          installationId: 1,
          repositoryId: 42,
          fullName: 'demo-org/sample',
          model: JSON.parse(rawBody).model,
        },
      })
    }
    if (url === '/api/demo/simulate') {
      return send({ status: 'queued', runId: 'run-1' })
    }
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'not found' }))
  })()
})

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

function serverEnv(port, overrides = {}) {
  const env = {}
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
  return {
    ...env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    BETTER_AUTH_SECRET: authSecret,
    BETTER_AUTH_URL: appOrigin,
    AUTH_DATABASE_PATH: databasePath,
    AUTH_MIGRATIONS_DIR: migrationDir,
    AUTH_LOCAL_ADMIN_ENABLED: 'true',
    AUTH_ADMIN_EMAILS: adminEmail,
    REVIEWER_API_URL: reviewerUrl,
    REVIEWER_API_TOKEN: reviewerToken,
    ...overrides,
  }
}

function startServer(env) {
  const child = spawn(process.execPath, ['.output/server/index.mjs'], {
    cwd: webDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()))
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()))
  children.push(child)
  return { child, logs }
}

async function waitForServer(child, logs, port) {
  const base = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) {
      throw new Error(`server exited ${child.exitCode}\n${logs.join('')}`)
    }
    try {
      const response = await fetch(`${base}/login`)
      if (response.ok) return
    } catch {}
    await delay(100)
  }
  throw new Error(`server did not become ready\n${logs.join('')}`)
}

async function stopServer(child) {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) return
    await delay(50)
  }
  child.kill('SIGKILL')
}

function cookieHeader(response) {
  return (response.headers.getSetCookie?.() ?? [])
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

function uploadedServerFnIds() {
  const ssrDir = join(webDir, '.output/server/_ssr')
  const file = readdirSync(ssrDir).find((name) =>
    /^functions-.*\.mjs$/.test(name),
  )
  assert.ok(file, 'compiled functions module not found')
  const source = readFileSync(join(ssrDir, file), 'utf8')
  const idFor = (name) => {
    const match = source.match(
      new RegExp(`id:\\s*"([a-f0-9]+)",\\s*name:\\s*"${name}"`),
    )
    assert.ok(match, `server function id not found for ${name}`)
    return match[1]
  }
  return {
    getOverview: idFor('getOverview'),
    getSetupStatus: idFor('getSetupStatus'),
    getAuditPage: idFor('getAuditPage'),
    getSettings: idFor('getSettings'),
    getBrandingHistory: idFor('getBrandingHistory'),
    updateBranding: idFor('updateBranding'),
    getRepositoryModels: idFor('getRepositoryModels'),
    saveSettings: idFor('saveSettings'),
    saveRepositoryModel: idFor('saveRepositoryModel'),
    retryRun: idFor('retryRun'),
  }
}

function assertNoServerAuthInPublicAssets() {
  const publicDir = join(webDir, '.output/public')
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else files.push(path)
    }
  }
  walk(publicDir)
  const forbidden = [
    authSecret,
    reviewerToken,
    'createWebAuth',
    'resolveAuthState',
    'loadAuthConfig',
    'better-sqlite3',
    'auth-schema',
  ]
  for (const file of files) {
    if (!/\.(?:js|css|html|json|map)$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    for (const needle of forbidden) {
      assert.equal(
        text.includes(needle),
        false,
        `public asset ${file} contains forbidden server-only marker ${needle}`,
      )
    }
  }
}

let reviewerUrl = ''

try {
  await new Promise((resolve) =>
    reviewer.listen(0, '127.0.0.1', () => resolve()),
  )
  const reviewerAddress = reviewer.address()
  assert.ok(reviewerAddress && typeof reviewerAddress !== 'string')
  reviewerUrl = `http://127.0.0.1:${reviewerAddress.port}`

  // 1. Bundled CLI creates the local admin in the temp auth DB.
  const cli = spawnSync(
    process.execPath,
    [cliEntry, '--email', adminEmail, '--password-stdin'],
    {
      cwd: webDir,
      env: serverEnv(0),
      input: adminPassword,
      encoding: 'utf8',
      timeout: 30_000,
    },
  )
  assert.equal(
    cli.status,
    0,
    `create-admin failed:\n${cli.stdout}\n${cli.stderr}`,
  )
  assert.match(cli.stdout, /Created local admin/)
  console.log('PASS built CLI bootstrap')

  // 2. Production config fail-fast with exit code 1.
  const failPort = await freePort()
  const failed = spawnSync(process.execPath, ['.output/server/index.mjs'], {
    cwd: webDir,
    env: serverEnv(failPort, { BETTER_AUTH_SECRET: '' }),
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.notEqual(failed.status, 0)
  assert.match(`${failed.stdout}${failed.stderr}`, /BETTER_AUTH_SECRET/)
  console.log('PASS built fail-fast production config')

  // 3. Start production server and verify startup migrations.
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const first = startServer(serverEnv(port))
  await waitForServer(first.child, first.logs, port)
  assert.match(first.logs.join(''), /web_auth_ready/)
  const db = new Database(databasePath, { readonly: true })
  try {
    const tables = db
      .prepare("select name from sqlite_master where type = 'table'")
      .all()
      .map((row) => row.name)
    for (const table of [
      'user',
      'session',
      'account',
      'verification',
      'branding',
      'branding_changes',
    ]) {
      assert.ok(tables.includes(table), `missing auth table ${table}`)
    }
  } finally {
    db.close()
  }
  console.log('PASS built startup migrations')

  // 4. Public login/route guards and real HTTP auth endpoints.
  const loginPage = await fetch(`${base}/login`)
  assert.equal(loginPage.status, 200)
  assert.match(await loginPage.text(), /Sign in/)
  assert.match(loginPage.headers.get('cache-control') ?? '', /no-store/)
  const anonymousRoot = await fetch(`${base}/`, { redirect: 'manual' })
  assert.ok([301, 302, 303, 307, 308].includes(anonymousRoot.status))
  assert.match(anonymousRoot.headers.get('location') ?? '', /\/login/)

  const crossOriginSignIn = await fetch(`${base}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
    },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
  assert.equal(crossOriginSignIn.status, 403)

  const signIn = await fetch(`${base}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: appOrigin },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
  assert.equal(signIn.status, 200)
  assert.match(cookieHeader(signIn), /session_token=/)
  assert.match(signIn.headers.get('cache-control') ?? '', /no-store/)
  const cookie = cookieHeader(signIn)

  const session = await fetch(`${base}/api/auth/get-session`, {
    headers: { cookie },
  })
  assert.equal(session.status, 200)
  const sessionBody = await session.json()
  assert.equal(sessionBody?.user?.email, adminEmail)
  assert.match(session.headers.get('cache-control') ?? '', /no-store/)

  const adminEndpoint = await fetch(`${base}/api/auth/admin/list-users`, {
    headers: { cookie },
  })
  assert.ok([401, 403, 404].includes(adminEndpoint.status))
  console.log(
    'PASS real HTTP auth handler, CSRF, cookies and admin plugin removal',
  )

  // 5. Real HTTP server function semantics and actor headers.
  const ids = uploadedServerFnIds()
  const unauthFn = await fetch(`${base}/_serverFn/${ids.getOverview}`, {
    headers: { 'sec-fetch-site': 'same-origin' },
  })
  assert.equal(unauthFn.status, 401)
  assert.match(unauthFn.headers.get('cache-control') ?? '', /no-store/)

  const headers = { cookie, 'sec-fetch-site': 'same-origin' }
  const setupPage = await fetch(`${base}/setup`, { headers })
  const setupHtml = await setupPage.text()
  assert.equal(setupPage.status, 200)
  assert.match(setupHtml, /Reviewer setup/)
  assert.match(setupHtml, /Last signed delivery/)
  for (const value of [reviewerToken, reviewerUrl, 'private-backend-value']) {
    assert.ok(!setupHtml.includes(value))
  }
  const setupRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/setup',
  )
  assert.equal(setupRequest?.headers.authorization, `Bearer ${reviewerToken}`)
  assert.equal(setupRequest?.headers['x-randbemerkung-actor-role'], 'admin')

  const readFn = await fetch(`${base}/_serverFn/${ids.getOverview}`, {
    headers,
  })
  const readFnBody = await readFn.text()
  assert.equal(readFn.status, 200, readFnBody)
  assert.match(readFn.headers.get('cache-control') ?? '', /no-store/)
  assert.match(readFnBody, /run-1/)
  const overviewRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/overview',
  )
  assert.ok(overviewRequest)
  assert.equal(overviewRequest.headers.authorization, `Bearer ${reviewerToken}`)
  assert.equal(
    overviewRequest.headers['x-randbemerkung-actor-email'],
    adminEmail,
  )
  assert.equal(overviewRequest.headers['x-randbemerkung-actor-role'], 'admin')

  const adminSettingsPage = await fetch(`${base}/settings`, { headers })
  const adminSettingsHtml = await adminSettingsPage.text()
  assert.equal(adminSettingsPage.status, 200, adminSettingsHtml)
  for (const label of [
    'Request changes at severity',
    'Fail the check at severity',
    'Show inline comments from severity',
    'Maximum inline comments',
    'Protected path patterns',
  ]) {
    assert.ok(
      adminSettingsHtml.includes(label),
      `settings page omitted ${label}`,
    )
  }
  assert.match(adminSettingsHtml, /Save settings/)

  const auditPage = await fetch(`${base}/audit`, {
    headers,
    redirect: 'manual',
  })
  const auditHtml = await auditPage.text()
  assert.equal(auditPage.status, 200, auditHtml)
  assert.match(auditHtml, /acme-audit-fixture/)
  const auditRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/audit',
  )
  assert.equal(auditRequest?.headers['x-randbemerkung-actor-role'], 'admin')

  const repositoryModelsFn = await fetch(
    `${base}/_serverFn/${ids.getRepositoryModels}`,
    { headers },
  )
  const repositoryModelsBody = await repositoryModelsFn.text()
  assert.equal(repositoryModelsFn.status, 200, repositoryModelsBody)
  assert.match(repositoryModelsBody, /demo-org\/sample/)
  const repositoryModelsRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/repository-models',
  )
  assert.equal(repositoryModelsRequest?.method, 'GET')
  assert.equal(
    repositoryModelsRequest?.headers['x-randbemerkung-actor-role'],
    'admin',
  )

  const postServerFn = (origin, id, data) =>
    fetch(`${origin}/_serverFn/${id}`, {
      method: 'POST',
      headers: {
        ...headers,
        origin: appOrigin,
        'content-type': 'application/json',
        'x-tsr-serverfn': 'true',
      },
      body: JSON.stringify(toJSON({ data })),
    })
  const identity = { name: 'ZLB-Review', badgeColor: '#24486e', avatar: 'zlb' }
  const upload = await postServerFn(base, ids.updateBranding, {
    ...identity,
    avatar: { rgba: Buffer.alloc(256 * 256 * 4, 255).toString('base64') },
  })
  assert.equal(upload.status, 200, await upload.text())
  const publicLogin = await (await fetch(`${base}/login`)).text()
  const avatarPath = publicLogin.match(/\/api\/avatar\?v=[a-f0-9]{64}/)?.[0]
  assert.ok(avatarPath)
  assert.ok(!publicLogin.includes('data:image/png;base64,'))
  const image = await fetch(base + avatarPath)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.match(image.headers.get('cache-control') ?? '', /no-store/)
  const png = Buffer.from(await image.arrayBuffer())
  assert.equal(png.readUInt32BE(16), 256)
  assert.equal(png.readUInt32BE(20), 256)
  const branded = await postServerFn(base, ids.updateBranding, identity)
  assert.equal(branded.status, 200, await branded.text())
  assert.equal((await fetch(base + avatarPath)).status, 404)
  const editor = await fetch(`${base}/branding`, { headers })
  const editorHtml = await editor.text()
  assert.equal(editor.status, 200, editorHtml)
  assert.match(editorHtml, /Branding · ZLB-Review/)
  assert.match(editorHtml, /Recent branding changes/)
  const saveDocsPolicy = await postServerFn(base, ids.saveSettings, {
    ...settings,
    reviewDocsOnly: false,
  })
  assert.equal(saveDocsPolicy.status, 200, await saveDocsPolicy.text())
  const policyRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/settings' && request.method === 'PUT',
  )
  assert.equal(policyRequest?.body.reviewDocsOnly, false)
  assert.equal(policyRequest?.body.minInlineSeverity, 'nit')
  assert.equal(policyRequest?.body.requestChangesSeverity, 'major')
  assert.equal(policyRequest?.body.failCheckSeverity, 'major')
  assert.equal(policyRequest?.body.maxInlineComments, 50)
  const updatedReviewSettings = {
    ...policyRequest.body,
    minInlineSeverity: 'minor',
    requestChangesSeverity: 'blocker',
    failCheckSeverity: 'nit',
    maxInlineComments: 0,
  }
  const saveSeverityPolicy = await postServerFn(
    base,
    ids.saveSettings,
    updatedReviewSettings,
  )
  assert.equal(saveSeverityPolicy.status, 200, await saveSeverityPolicy.text())
  const settingsRead = await fetch(`${base}/_serverFn/${ids.getSettings}`, {
    headers,
  })
  const settingsReadBody = await settingsRead.text()
  assert.equal(settingsRead.status, 200, settingsReadBody)
  assert.match(settingsReadBody, /"minInlineSeverity"/)
  assert.match(settingsReadBody, /"s":"minor"/)
  assert.match(settingsReadBody, /"maxInlineComments"/)
  assert.match(settingsReadBody, /"s":0/)
  const settingsAudit = await fetch(`${base}/audit`, { headers })
  const settingsAuditHtml = await settingsAudit.text()
  assert.equal(settingsAudit.status, 200, settingsAuditHtml)
  assert.match(settingsAuditHtml, /Minimum inline severity/)
  assert.match(settingsAuditHtml, /Maximum inline comments/)
  for (const value of ['50', '0', 'nit', 'minor', 'blocker']) {
    assert.ok(settingsAuditHtml.includes(value), `audit page omitted ${value}`)
  }
  const skippedPage = await fetch(`${base}/runs/run-docs`, { headers })
  const skippedHtml = await skippedPage.text()
  assert.equal(skippedPage.status, 200, skippedHtml)
  assert.match(skippedHtml, /Review skipped by policy/)
  assert.match(skippedHtml, /Only documentation changed/)
  assert.match(skippedHtml, /Retry review/)
  assert.doesNotMatch(
    skippedHtml,
    /Findings appear here|Review agent is working/,
  )
  console.log(
    'PASS severity settings persistence, audit and skipped run details',
  )

  const saveProtectedPaths = await postServerFn(base, ids.saveSettings, {
    ...updatedReviewSettings,
    protectedPaths: ['infra/**', '**/CODEOWNERS'],
  })
  assert.equal(saveProtectedPaths.status, 200, await saveProtectedPaths.text())
  const protectedRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/settings' && request.method === 'PUT',
  )
  assert.deepEqual(protectedRequest?.body.protectedPaths, [
    'infra/**',
    '**/CODEOWNERS',
  ])
  const protectedAuditHtml = await (
    await fetch(`${base}/audit`, { headers })
  ).text()
  assert.match(protectedAuditHtml, /Protected paths/)
  assert.ok(protectedAuditHtml.includes('infra/**'))

  const protectedPage = await fetch(`${base}/runs/run-protected`, { headers })
  const protectedHtml = await protectedPage.text()
  assert.equal(protectedPage.status, 200, protectedHtml)
  assert.match(protectedHtml, /Human approval required for protected paths/)
  assert.match(protectedHtml, /action required/)
  assert.match(protectedHtml, /Requirements verification/)
  assert.match(protectedHtml, /Reject expired tokens before loading users/)
  assert.match(protectedHtml, /issue #12/)
  assert.match(protectedHtml, /Project review standards/)
  assert.ok(protectedHtml.includes('.randbemerkung/rules.md'))
  console.log('PASS protected paths settings, audit and run detail evidence')

  const modelInput = { installationId: 1, repositoryId: 42, model: 'model-a' }
  const saveRepositoryModelFn = await postServerFn(
    base,
    ids.saveRepositoryModel,
    modelInput,
  )
  const saveRepositoryModelBody = await saveRepositoryModelFn.text()
  assert.equal(saveRepositoryModelFn.status, 200, saveRepositoryModelBody)
  assert.match(saveRepositoryModelBody, /model-a/)
  const saveRepositoryModelRequest = reviewerRequests.findLast(
    (request) =>
      request.url === '/api/repository-models' && request.method === 'PUT',
  )
  assert.deepEqual(saveRepositoryModelRequest?.body, modelInput)
  assert.equal(
    saveRepositoryModelRequest?.headers['x-randbemerkung-actor-role'],
    'admin',
  )

  const retryFn = await postServerFn(base, ids.retryRun, { id: 'run-1' })
  const retryBody = await retryFn.text()
  assert.equal(retryFn.status, 200, retryBody)
  assert.match(retryBody, /run-1/)
  const retryRequest = reviewerRequests.findLast(
    (request) => request.url === '/api/runs/run-1/retry',
  )
  assert.equal(retryRequest?.method, 'POST')
  assert.equal(retryRequest.headers['x-randbemerkung-actor-role'], 'admin')

  const crossOriginFn = await fetch(`${base}/_serverFn/${ids.retryRun}`, {
    method: 'POST',
    headers: {
      cookie,
      origin: 'https://evil.example',
      'content-type': 'application/json',
      'x-tsr-serverfn': 'true',
    },
    body: JSON.stringify(toJSON({ data: { id: 'run-1' } })),
  })
  assert.equal(crossOriginFn.status, 403)
  console.log('PASS real HTTP server function 401/200, CSRF and actor headers')

  // 6. Restart with same DB, demote existing admin to viewer; session persists
  //    and mutation is rejected with HTTP 403.
  await stopServer(first.child)
  const secondPort = await freePort()
  const secondBase = `http://127.0.0.1:${secondPort}`
  const second = startServer(
    serverEnv(secondPort, {
      AUTH_ADMIN_EMAILS: 'other-admin@example.test',
      AUTH_ALLOWED_EMAILS: adminEmail,
    }),
  )
  await waitForServer(second.child, second.logs, secondPort)
  const login = await fetch(`${secondBase}/login`)
  const loginHtml = await login.text()
  assert.match(loginHtml, /Sign in · ZLB-Review/)
  assert.ok(!loginHtml.includes(adminEmail))
  assert.ok(!loginHtml.includes('Recent branding changes'))
  const deniedBranding = await postServerFn(
    secondBase,
    ids.updateBranding,
    identity,
  )
  assert.equal(deniedBranding.status, 403)
  const deniedHistory = await fetch(
    `${secondBase}/_serverFn/${ids.getBrandingHistory}`,
    { headers },
  )
  assert.equal(deniedHistory.status, 403)
  const viewerBranding = await fetch(`${secondBase}/branding`, {
    headers,
    redirect: 'manual',
  })
  assert.equal(viewerBranding.status, 307)
  console.log(
    'PASS branding persistence, public sign-in and admin-only editor and history',
  )
  const readAfterRestart = await fetch(
    `${secondBase}/_serverFn/${ids.getOverview}`,
    { headers: { cookie, 'sec-fetch-site': 'same-origin' } },
  )
  assert.equal(readAfterRestart.status, 200)
  const viewerSettings = await fetch(
    `${secondBase}/_serverFn/${ids.getSettings}`,
    { headers },
  )
  const viewerSettingsBody = await viewerSettings.text()
  assert.equal(viewerSettings.status, 200, viewerSettingsBody)
  assert.match(viewerSettingsBody, /"maxInlineComments"/)
  assert.match(viewerSettingsBody, /"s":0/)
  const viewerSettingsPage = await fetch(`${secondBase}/settings`, { headers })
  const viewerSettingsHtml = await viewerSettingsPage.text()
  assert.equal(viewerSettingsPage.status, 200, viewerSettingsHtml)
  assert.match(viewerSettingsHtml, /<fieldset disabled/)
  assert.doesNotMatch(viewerSettingsHtml, /Save settings/)
  const deniedSeveritySettings = await postServerFn(
    secondBase,
    ids.saveSettings,
    updatedReviewSettings,
  )
  assert.equal(deniedSeveritySettings.status, 403)
  const setupRequests = () =>
    reviewerRequests.filter((request) => request.url === '/api/setup').length
  const beforeDeniedSetup = setupRequests()
  const deniedSetup = await fetch(
    `${secondBase}/_serverFn/${ids.getSetupStatus}`,
    { headers },
  )
  assert.equal(deniedSetup.status, 403)
  const viewerSetup = await fetch(`${secondBase}/setup`, {
    headers,
    redirect: 'manual',
  })
  assert.equal(viewerSetup.status, 307)
  const auditReads = () =>
    reviewerRequests.filter((request) => request.url === '/api/audit').length
  const previousAuditReads = auditReads()
  const deniedAudit = await fetch(
    `${secondBase}/_serverFn/${ids.getAuditPage}`,
    { headers },
  )
  assert.equal(deniedAudit.status, 403)
  const viewerAudit = await fetch(`${secondBase}/audit`, {
    headers,
    redirect: 'manual',
  })
  assert.equal(viewerAudit.status, 307)
  assert.equal(auditReads(), previousAuditReads)
  console.log('PASS admin audit history and viewer denial')
  assert.equal(setupRequests(), beforeDeniedSetup)
  console.log('PASS admin setup SSR, response redaction and viewer isolation')
  const deniedMutation = await postServerFn(secondBase, ids.retryRun, {
    id: 'run-1',
  })
  assert.equal(deniedMutation.status, 403)
  assert.match(await deniedMutation.text(), /Admin role required/)
  const deniedModelChange = await postServerFn(
    secondBase,
    ids.saveRepositoryModel,
    { ...modelInput, model: null },
  )
  assert.equal(deniedModelChange.status, 403)
  assert.equal(
    reviewerRequests.filter(
      (request) =>
        request.url === '/api/repository-models' && request.method === 'PUT',
    ).length,
    1,
  )
  await stopServer(second.child)
  console.log('PASS restart persistence, env role recheck and HTTP 403')

  // 7. Logout invalidates the session.
  const thirdPort = await freePort()
  const thirdBase = `http://127.0.0.1:${thirdPort}`
  const offlineUrl = 'http://127.0.0.1:1'
  const third = startServer(
    serverEnv(thirdPort, { REVIEWER_API_URL: offlineUrl }),
  )
  await waitForServer(third.child, third.logs, thirdPort)
  const offlineSetup = await fetch(`${thirdBase}/setup`, { headers })
  const offlineHtml = await offlineSetup.text()
  assert.equal(offlineSetup.status, 200)
  assert.match(offlineHtml, /could not reach the reviewer/)
  assert.ok(!offlineHtml.includes(offlineUrl))
  assert.ok(!offlineHtml.includes(reviewerToken))
  console.log('PASS setup remains available when the reviewer is offline')
  const logout = await fetch(`${thirdBase}/api/auth/sign-out`, {
    method: 'POST',
    headers: {
      cookie,
      origin: appOrigin,
      'content-type': 'application/json',
    },
    body: '{}',
  })
  assert.equal(logout.status, 200)
  const afterLogout = await fetch(`${thirdBase}/_serverFn/${ids.getOverview}`, {
    headers: { cookie, 'sec-fetch-site': 'same-origin' },
  })
  assert.equal(afterLogout.status, 401)
  await stopServer(third.child)
  console.log('PASS logout invalidation')

  // 8. Client bundle contains no server auth modules or secret values.
  assertNoServerAuthInPublicAssets()
  console.log('PASS client bundle isolation')
} finally {
  for (const child of children) await stopServer(child)
  reviewer.closeAllConnections()
  await new Promise((resolve) => reviewer.close(() => resolve()))
  rmSync(tempDir, { recursive: true, force: true })
}
