import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { authenticated } from './auth'
import { type ModelRoute, modelCandidates } from './route'

const completion = z.looseObject({
  model: z.literal('selected'),
  messages: z.array(z.object({ role: z.string() }).loose()).min(1),
})

export class RateLimitError extends Error {
  constructor() {
    super('All configured review models returned HTTP 429')
  }
}

// A per-run relay keeps the upstream key and routing policy outside the
// untrusted worker. There is deliberately no general-purpose proxy endpoint.
export function createRelay(
  route: ModelRoute,
  requested: string,
  runId: string,
  parent: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const candidates = modelCandidates(route, requested)
  const token = randomBytes(32).toString('hex')
  const expected = Buffer.from(token)
  const stop = new AbortController()
  const signal = AbortSignal.any([parent, stop.signal])
  const app = new Hono()
  let selected = 0
  let confirmed = -1

  const fail = (error = new Error('Model request failed')) => {
    stop.abort(error)
    return Response.json({ error: 'inference_failed' }, { status: 502 })
  }

  app.post(
    '/v1/chat/completions',
    async (c, next) => {
      if (!authenticated(c.req.header('authorization'), expected))
        return c.json({ error: 'unauthorized' }, 401)
      await next()
    },
    bodyLimit({ maxSize: 16 * 1024 * 1024, onError: () => fail() }),
    async (c) => {
      const body = completion.safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: 'invalid_completion' }, 400)
      // An auxiliary request (for example a title) can be in flight at the
      // same time. Advance at most once per rate-limited candidate.
      for (;;) {
        signal.throwIfAborted()
        const index = selected
        const model = candidates[index]
        if (!model) return fail(new RateLimitError())
        const upstream = await fetchImpl(`${route.baseUrl}/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, c.req.raw.signal]),
          headers: {
            authorization: `Bearer ${route.apiKey}`,
            'content-type': 'application/json',
            ...(route.provider !== 'openai'
              ? { 'x-opencode-session': runId }
              : {}),
          },
          body: JSON.stringify({ ...body.data, model: model.upstream }),
        })
        if (!upstream.ok) {
          await upstream.body?.cancel().catch(() => {})
          if (upstream.status !== 429) return fail()
          if (selected === index) selected++
          continue
        }
        const contentType = upstream.headers
          .get('content-type')
          ?.split(';')[0]
          ?.trim()
        if (
          !upstream.body ||
          !contentType ||
          !['application/json', 'text/event-stream'].includes(contentType)
        ) {
          await upstream.body?.cancel().catch(() => {})
          return fail()
        }
        confirmed = Math.max(confirmed, index)
        // Never replay a stream. Only an HTTP 429 before a response body can
        // switch models. Do not copy upstream headers, cookies or diagnostics.
        return new Response(upstream.body, {
          headers: { 'content-type': contentType },
        })
      }
    },
  )
  app.onError(() => fail())

  return {
    app,
    token,
    signal,
    effectiveModel() {
      signal.throwIfAborted()
      const model = candidates[confirmed]
      if (!model) throw new Error('Review did not use the model relay')
      return model.id
    },
    close: () => stop.abort(),
  }
}

export async function listenOnGateway(
  relay: ReturnType<typeof createRelay>,
  gateway: string,
) {
  const server = createServer(
    getRequestListener(relay.app.fetch, {
      errorHandler: () => new Response(null, { status: 502 }),
    }),
  )
  const close = () => {
    relay.close()
    server.close()
    server.closeAllConnections()
  }
  try {
    server.listen(0, gateway)
    await once(server, 'listening', { signal: relay.signal })
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('No relay address')
    return { baseUrl: `http://${gateway}:${address.port}/v1`, close }
  } catch (error) {
    close()
    throw error
  }
}
