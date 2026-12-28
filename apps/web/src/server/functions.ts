import { reviewSettingsSchema } from '@randbemerkung/core'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const idInputSchema = z.object({
  id: z.string().min(1).max(128),
})

export const getOverview = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { fetchOverview } = await import('./reviewer.server')
    return fetchOverview()
  },
)

export const listRuns = createServerFn({ method: 'GET' }).handler(async () => {
  const { fetchRuns } = await import('./reviewer.server')
  return fetchRuns()
})

export const getRun = createServerFn({ method: 'GET' })
  .validator((input: unknown) => idInputSchema.parse(input))
  .handler(async ({ data }) => {
    const { fetchRun } = await import('./reviewer.server')
    return fetchRun(data.id)
  })

export const retryRun = createServerFn({ method: 'POST' })
  .validator((input: unknown) => idInputSchema.parse(input))
  .handler(async ({ data }) => {
    const { retryReviewRun } = await import('./reviewer.server')
    return retryReviewRun(data.id)
  })

export const listInstallations = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { fetchInstallations } = await import('./reviewer.server')
    return fetchInstallations()
  },
)

export const setInstallationAllowed = createServerFn({ method: 'POST' })
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive(),
        allowed: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { updateInstallationAllowed } = await import('./reviewer.server')
    return updateInstallationAllowed(data.id, data.allowed)
  })

export const getSettings = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { fetchSettings } = await import('./reviewer.server')
    return fetchSettings()
  },
)

export const saveSettings = createServerFn({ method: 'POST' })
  .validator((input: unknown) => reviewSettingsSchema.parse(input))
  .handler(async ({ data }) => {
    const { updateSettings } = await import('./reviewer.server')
    return updateSettings(data)
  })

export const getModels = createServerFn({ method: 'GET' }).handler(async () => {
  const { fetchModels } = await import('./reviewer.server')
  return fetchModels()
})

export const simulatePr = createServerFn({ method: 'POST' }).handler(
  async () => {
    const { simulatePullRequest } = await import('./reviewer.server')
    return simulatePullRequest()
  },
)
