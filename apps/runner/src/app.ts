import {
  type AgentRunInput,
  agentRunInputSchema,
  modelIdSchema,
  type ReviewResult,
  reviewResultSchema,
} from '@randbemerkung/core'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { authenticated } from './auth'
import type { RunnerConfig } from './config'
import { RateLimitError } from './relay'

export type ExecuteReview = (
  input: AgentRunInput,
  signal: AbortSignal,
  onModel?: (model: string) => void,
) => Promise<ReviewResult>

export function createRunnerApp(
  config: Pick<RunnerConfig, 'token' | 'maxTimeoutMs'>,
  execute: ExecuteReview,
  shutdown: AbortSignal,
) {
  const app = new Hono()
  const token = Buffer.from(config.token)
  // Matches the backend's single FIFO worker. Do not start a second
  // credential-bearing checkout while cleaning up the previous run.
  let active: string | undefined

  app.post(
    '/v1/review-runs',
    async (c, next) => {
      if (!authenticated(c.req.header('authorization'), token)) {
        return c.json({ error: 'unauthorized' }, 401)
      }
      if (
        !/^application\/json(?:\s*;|$)/i.test(
          c.req.header('content-type') ?? '',
        )
      ) {
        return c.json({ error: 'expected_json' }, 415)
      }
      await next()
    },
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ error: 'body_too_large' }, 413),
    }),
    async (c) => {
      const parsed = agentRunInputSchema.safeParse(
        await c.req.json().catch(() => null),
      )
      if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
      const input = parsed.data
      if (active === input.runId) return c.json({ error: 'duplicate_run' }, 409)
      if (active || shutdown.aborted)
        return c.json({ error: 'unavailable' }, 503)

      const deadline = AbortSignal.timeout(
        Math.min(input.timeoutMs, config.maxTimeoutMs),
      )
      const signal = AbortSignal.any([deadline, shutdown, c.req.raw.signal])
      active = input.runId
      try {
        signal.throwIfAborted()
        let model = input.model
        const result = reviewResultSchema.parse(
          await execute(input, signal, (value) => {
            model = modelIdSchema.parse(value)
          }),
        )
        signal.throwIfAborted()
        const json = JSON.stringify([result, model])
        if (
          json.includes(input.installationToken) ||
          json.includes(config.token)
        ) {
          return c.json({ error: 'invalid_result' }, 502)
        }
        c.header('x-review-model', model)
        return c.json(result)
      } catch (error) {
        // Never echo Git, Docker or model diagnostics. They can contain source,
        // bearer credentials or a full untrusted command transcript.
        if (deadline.aborted) return c.json({ error: 'timeout' }, 504)
        if (signal.aborted) return c.json({ error: 'cancelled' }, 503)
        if (error instanceof RateLimitError)
          return c.json({ error: 'rate_limited' }, 429)
        return c.json({ error: 'review_failed' }, 502)
      } finally {
        active = undefined
      }
    },
  )
  app.onError((_error, c) => c.json({ error: 'internal_error' }, 500))
  return app
}
