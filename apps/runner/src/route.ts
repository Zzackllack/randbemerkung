import { modelIdSchema, serviceUrlSchema } from '@randbemerkung/core'
import { z } from 'zod'

export const providers = z.enum(['bridge', 'opencode-go', 'openai'])
const goUrl = 'https://opencode.ai/inference/go/openai/v1'
const goId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

export interface ModelRoute {
  provider: z.infer<typeof providers>
  baseUrl: string
  apiKey: string
  allowed: string[]
  fallbacks: string[]
}

export function endpoint(
  provider: ModelRoute['provider'],
  url: string,
): string {
  if (provider === 'opencode-go') {
    if (url)
      throw new Error('Invalid runner configuration (RUNNER_MODEL_BASE_URL)')
    return goUrl
  }
  if (!serviceUrlSchema.safeParse(url).success)
    throw new Error('Invalid runner configuration (RUNNER_MODEL_BASE_URL)')
  return new URL(url).href.replace(/\/+$/, '')
}

// The existing proxy also serves non-Go models, including free routes.
// Restrict its namespace here, independently of dashboard catalog discovery.
function providerId(provider: ModelRoute['provider'], model: string) {
  if (provider === 'openai') return model
  const bare = model.replace(/^go-/, '')
  if (!goId.test(bare) || (provider === 'bridge' && !model.startsWith('go-')))
    throw new Error('Invalid Go model')
  return provider === 'bridge' ? model : bare
}

export function modelCandidates(route: ModelRoute, requested: string) {
  const allowed = route.allowed.map((id) => providerId(route.provider, id))
  const candidates = new Map<string, string>()
  for (const id of [requested, ...route.fallbacks]) {
    const upstream = providerId(route.provider, modelIdSchema.parse(id))
    if (allowed.length && !allowed.includes(upstream))
      throw new Error('Model not allowed')
    if (!candidates.has(upstream)) candidates.set(upstream, id)
  }
  return [...candidates].map(([upstream, id]) => ({ upstream, id }))
}

export function validateRoute(route: ModelRoute) {
  for (const id of [...route.allowed, ...route.fallbacks])
    modelCandidates(route, id)
}
