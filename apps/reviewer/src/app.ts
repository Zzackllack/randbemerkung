import { timingSafeEqual } from 'node:crypto'
import {
  AUDIT_ACTOR_EMAIL_HEADER,
  AUDIT_ACTOR_ID_HEADER,
  AUDIT_ACTOR_ROLE_HEADER,
  type AuditActor,
  auditActorSchema,
  auditQuerySchema,
  type GitHubGateway,
  type SetupStatus,
  setRepositoryModelInputSchema,
} from '@randbemerkung/core'
import {
  normalizeInstallationWebhook,
  normalizePullRequestWebhook,
} from '@randbemerkung/github'
import { type Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ZodError, z } from 'zod'
import type { AppConfig } from './config'
import type { Logger } from './logger'
import type { RunQueue } from './queue'
import type { ReviewService } from './service'

const setInstallationAllowedBodySchema = z.object({
  allowed: z.boolean(),
})

const simulateBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  draft: z.boolean().optional(),
  fork: z.boolean().optional(),
})

export interface AppDependencies {
  config: AppConfig
  service: ReviewService
  queue: RunQueue
  github: GitHubGateway
  logger: Logger
}

interface AuditActorEnv {
  Variables: {
    auditActor: AuditActor | undefined
  }
}

export function createApp(deps: AppDependencies): Hono<AuditActorEnv> {
  const { config, service, queue, github, logger } = deps
  const app = new Hono<AuditActorEnv>()
  let lastWebhook: SetupStatus['lastWebhook'] = null

  app.get('/healthz', (c) =>
    c.json({
      ok: true,
      mode: config.mode,
    }),
  )

  app.use('/api/*', async (c, next) => {
    if (!config.dashboardApiToken) {
      return c.json({ error: 'Dashboard API token is not configured' }, 503)
    }
    const provided = readBearer(c.req.header('authorization'))
    if (!safeEqual(provided, config.dashboardApiToken)) {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    // Actor headers are BFF metadata only, never an authorization signal.
    // Anyone holding the dashboard bearer token can set them.
    c.set('auditActor', parseAuditActor(c))
    await next()
  })

  app.post('/webhooks/github', async (c) => {
    if (config.mode !== 'production') {
      return c.json(
        {
          error: 'webhooks_disabled',
          message: 'GitHub webhooks are only accepted in production mode',
        },
        503,
      )
    }

    const raw = await c.req.text()
    if (raw.length > 2_000_000) {
      return c.json({ error: 'Payload too large' }, 413)
    }

    const signature = c.req.header('x-hub-signature-256') ?? ''
    const eventName = c.req.header('x-github-event')
    const deliveryId = c.req.header('x-github-delivery')
    if (!eventName || !deliveryId) {
      throw new HTTPException(400, {
        message: 'Missing X-GitHub-Event or X-GitHub-Delivery header',
      })
    }
    if (!(await github.verifyWebhook(raw, signature))) {
      throw new HTTPException(401, { message: 'Invalid webhook signature' })
    }

    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new HTTPException(400, { message: 'Invalid JSON body' })
    }

    if (eventName === 'ping') {
      lastWebhook = { event: 'ping', receivedAt: new Date().toISOString() }
      return c.json({ ok: true })
    }

    if (eventName === 'pull_request') {
      const event = normalizePullRequestWebhook(deliveryId, payload)
      const outcome = await service.handlePullRequestEvent(event)
      lastWebhook = {
        event: 'pull_request',
        receivedAt: new Date().toISOString(),
      }
      if (outcome.status === 'queued') {
        queue.enqueue(outcome.runId)
        return c.json({ status: 'queued', runId: outcome.runId }, 202)
      }
      return c.json({ status: 'ignored', reason: outcome.reason }, 202)
    }

    if (eventName === 'installation') {
      const event = normalizeInstallationWebhook(payload)
      await service.handleInstallationEvent(event)
      lastWebhook = {
        event: 'installation',
        receivedAt: new Date().toISOString(),
      }
      return c.json({ status: 'ok' }, 202)
    }

    return c.json({ status: 'ignored', reason: 'unsupported_event' }, 202)
  })

  app.get('/api/overview', async (c) => c.json(await service.getOverview()))

  app.get('/api/setup', async (c) => {
    const status: SetupStatus =
      config.mode === 'demo'
        ? {
            mode: 'demo',
            installations: { active: 0, allowed: 0 },
            lastWebhook: null,
          }
        : {
            mode: 'production',
            installations: await service.getSetupInstallationCounts(),
            lastWebhook,
          }
    return c.json(status)
  })

  app.get('/api/audit', async (c) => {
    const { before, ...rest } = c.req.query()
    const query = auditQuerySchema.parse({
      ...rest,
      before:
        before === undefined
          ? undefined
          : parsePositiveInt(before, 'audit cursor'),
    })
    c.header('Cache-Control', 'private, no-store')
    return c.json(await service.getAuditPage(query))
  })

  app.get('/api/runs', async (c) => {
    const rawLimit = c.req.query('limit')
    const limit = rawLimit === undefined ? 100 : Number(rawLimit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new HTTPException(400, {
        message: 'limit must be an integer between 1 and 200',
      })
    }
    return c.json({ runs: await service.listRuns(limit) })
  })

  app.get('/api/runs/:id', async (c) => {
    const run = await service.getRun(c.req.param('id'))
    if (!run) throw new HTTPException(404, { message: 'Run not found' })
    return c.json(run)
  })

  app.post('/api/runs/:id/retry', async (c) => {
    const run = await service.createRetry(c.req.param('id'), getAuditActor(c))
    if (!run) throw new HTTPException(404, { message: 'Run not found' })
    queue.enqueue(run.id)
    return c.json({ run }, 202)
  })

  app.get('/api/installations', async (c) =>
    c.json({ installations: await service.listInstallations() }),
  )

  app.patch('/api/installations/:id', async (c) => {
    const id = parsePositiveInt(c.req.param('id'), 'installation id')
    const body = setInstallationAllowedBodySchema.parse(await readJson(c))
    const installation = await service.setInstallationAllowed(
      id,
      body.allowed,
      getAuditActor(c),
    )
    if (!installation) {
      throw new HTTPException(404, { message: 'Installation not found' })
    }
    if (body.allowed && installation.state !== 'active')
      return c.json({ error: 'Installation is inactive' }, 409)
    return c.json({ installation })
  })

  app.get('/api/settings', async (c) =>
    c.json({ settings: await service.getSettings() }),
  )

  app.put('/api/settings', async (c) => {
    const body = await readJson(c)
    const settings = await service.updateSettings(body, getAuditActor(c))
    return c.json({ settings })
  })

  app.get('/api/models', async (c) => c.json(await service.getModels()))

  app.get('/api/repository-models', async (c) =>
    c.json({ repositories: await service.listRepositoryModels() }),
  )

  app.put('/api/repository-models', async (c) => {
    const input = setRepositoryModelInputSchema.parse(await readJson(c))
    const repository = await service.setRepositoryModel(input, getAuditActor(c))
    if (!repository) {
      throw new HTTPException(404, { message: 'Repository unavailable' })
    }
    return c.json({ repository })
  })

  app.post('/api/demo/simulate', async (c) => {
    if (config.mode !== 'demo') {
      throw new HTTPException(404, { message: 'Demo mode is disabled' })
    }
    const raw = await c.req.text()
    const body =
      raw.trim() === '' ? {} : simulateBodySchema.parse(parseJson(raw))
    const outcome = await service.simulateDemoPullRequest(body, {
      actor: getAuditActor(c) ?? null,
    })
    if (outcome.status === 'queued') {
      queue.enqueue(outcome.runId)
      return c.json({ status: 'queued', runId: outcome.runId }, 202)
    }
    return c.json({ status: 'ignored', reason: outcome.reason }, 202)
  })

  app.notFound((c) => c.json({ error: 'Not found' }, 404))

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message }, error.status)
    }
    if (error instanceof ZodError) {
      return c.json(
        {
          error: 'Invalid request',
          details: error.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            message: issue.message,
          })),
        },
        400,
      )
    }
    logger.error('http_error', {
      method: c.req.method,
      status: 500,
    })
    return c.json({ error: 'Internal server error' }, 500)
  })

  return app
}

function parseAuditActor(c: Context<AuditActorEnv>): AuditActor | undefined {
  const id = c.req.header(AUDIT_ACTOR_ID_HEADER)
  const email = c.req.header(AUDIT_ACTOR_EMAIL_HEADER)
  const role = c.req.header(AUDIT_ACTOR_ROLE_HEADER)
  if (id === undefined && email === undefined && role === undefined)
    return undefined
  const parsed = auditActorSchema.safeParse({ id, email, role })
  if (!parsed.success) {
    // Deliberately generic: never echo header values back to the caller.
    throw new HTTPException(400, { message: 'Invalid actor headers' })
  }
  return parsed.data
}

function getAuditActor(c: Context<AuditActorEnv>): AuditActor | undefined {
  return c.get('auditActor')
}

function readBearer(header: string | undefined): string {
  if (!header) return ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match?.[1] ?? ''
}

function safeEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function parsePositiveInt(value: string, label: string): number {
  if (!/^\d+$/.test(value)) {
    throw new HTTPException(400, { message: `Invalid ${label}` })
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new HTTPException(400, { message: `Invalid ${label}` })
  }
  return parsed
}

async function readJson(c: Context): Promise<unknown> {
  const raw = await c.req.text()
  return parseJson(raw)
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw new HTTPException(400, { message: 'Invalid JSON body' })
  }
}
