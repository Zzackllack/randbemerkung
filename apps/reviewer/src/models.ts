import type { ModelCatalogDto, ModelInfo } from '@randbemerkung/core'
import { z } from 'zod'
import type { Logger } from './logger'

const openAiModelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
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
  logger: Logger
  fetchImpl?: typeof fetch
  cacheTtlMs?: number
}

export function createModelCatalog(options: ModelCatalogOptions): ModelCatalog {
  const fetchImpl = options.fetchImpl ?? fetch
  const ttlMs = options.cacheTtlMs ?? 60_000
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
          signal: AbortSignal.timeout(5_000),
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        const parsed = openAiModelsSchema.parse(await response.json())
        const models: ModelInfo[] = parsed.data.map((model) => ({
          id: model.id,
          label: model.id,
        }))
        return {
          models: withDefaultModel(models, options.defaultModel),
          source: 'catalog',
        }
      } catch (error) {
        options.logger.warn('model_catalog_unavailable', {
          error: error instanceof Error ? error.message : String(error),
        })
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
      const catalog = await load()
      cached = { at: Date.now(), catalog }
      return catalog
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
