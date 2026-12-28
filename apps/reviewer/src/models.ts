import {
  type ModelCatalogDto,
  type ModelInfo,
  modelIdSchema,
  readBoundedText,
} from '@randbemerkung/core'
import { z } from 'zod'
import type { Logger } from './logger'

const openAiModelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
    }),
  ),
})

export interface ModelCatalog {
  getCatalog(): Promise<ModelCatalogDto>
}

export interface ModelCatalogOptions {
  defaultModel: string
  availableModels: string[]
  catalogUrl?: string
  catalogApiKey?: string
  catalogPrefix?: string
  logger: Logger
  fetchImpl?: typeof fetch
  cacheTtlMs?: number
}

export function createModelCatalog(options: ModelCatalogOptions): ModelCatalog {
  const fetchImpl = options.fetchImpl ?? fetch
  const ttlMs = options.cacheTtlMs ?? 60_000
  let pending: Promise<ModelCatalogDto> | undefined
  let cached: { at: number; catalog: ModelCatalogDto } | null = null

  async function load(): Promise<ModelCatalogDto> {
    if (options.catalogUrl) {
      try {
        const headers: Record<string, string> = { accept: 'application/json' }
        if (options.catalogApiKey) {
          headers.authorization = `Bearer ${options.catalogApiKey}`
        }
        const response = await fetchImpl(options.catalogUrl, {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(5_000),
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          throw new Error('Catalog unavailable')
        }
        const json = await readBoundedText(response, 2 * 1024 * 1024)
        const parsed = openAiModelsSchema.parse(JSON.parse(json))
        const models: ModelInfo[] = parsed.data
          .filter(
            ({ id }) =>
              modelIdSchema.safeParse(id).success &&
              id.startsWith(options.catalogPrefix ?? '') &&
              (!options.catalogApiKey || !id.includes(options.catalogApiKey)),
          )
          .map(({ id }) => ({ id, label: id }))
        if (!models.length) throw new Error('No matching catalog models')
        return {
          models: withDefaultModel(models, options.defaultModel),
          source: 'catalog',
        }
      } catch {
        // Fetch and validation errors can contain credentials and response data.
        options.logger.warn('model_catalog_unavailable')
      }
    }

    const configured = options.availableModels.map((id) => ({ id, label: id }))
    const source = configured.length > 0 ? 'configured' : 'fallback'
    return {
      models: withDefaultModel(configured, options.defaultModel),
      source,
    }
  }

  return {
    async getCatalog() {
      if (cached && Date.now() - cached.at < ttlMs) return cached.catalog
      pending ??= load()
        .then((catalog) => {
          cached = { at: Date.now(), catalog }
          return catalog
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    },
  }
}

function withDefaultModel(
  models: ModelInfo[],
  defaultModel: string,
): ModelInfo[] {
  const unique = new Map(models.map((model) => [model.id, model]))
  if (!unique.has(defaultModel)) {
    unique.set(defaultModel, { id: defaultModel, label: defaultModel })
  }
  return [...unique.values()]
}
