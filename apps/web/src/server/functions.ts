import {
  auditQuerySchema,
  setRepositoryModelInputSchema,
  updateSettingsInputSchema,
} from '@randbemerkung/core'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { brandingInputSchema } from '../lib/branding'
import { requireAdmin, requireUser } from './auth-middleware'

const idInputSchema = z.object({
  id: z.string().min(1).max(128),
})

export const getSetupStatus = createServerFn({ method: 'GET' })
  .middleware([requireAdmin])
  .handler(async ({ context }) => {
    const { fetchSetupStatus } = await import('./reviewer.server')
    return fetchSetupStatus(context.actor)
  })

export const getOverview = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchOverview } = await import('./reviewer.server')
    return fetchOverview(context.actor)
  })

export const getAuditPage = createServerFn({ method: 'GET' })
  .middleware([requireAdmin])
  .validator((input: unknown) => auditQuerySchema.parse(input ?? {}))
  .handler(async ({ data, context }) => {
    const { fetchAuditPage } = await import('./reviewer.server')
    return fetchAuditPage(data, context.actor)
  })

export const listRuns = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchRuns } = await import('./reviewer.server')
    return fetchRuns(context.actor)
  })

export const getRun = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .validator((input: unknown) => idInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { fetchRun } = await import('./reviewer.server')
    return fetchRun(data.id, context.actor)
  })

export const retryRun = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((input: unknown) => idInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { retryReviewRun } = await import('./reviewer.server')
    return retryReviewRun(data.id, context.actor)
  })

export const listInstallations = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchInstallations } = await import('./reviewer.server')
    return fetchInstallations(context.actor)
  })

export const setInstallationAllowed = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive(),
        allowed: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { updateInstallationAllowed } = await import('./reviewer.server')
    return updateInstallationAllowed(data.id, data.allowed, context.actor)
  })

export const getSettings = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchSettings } = await import('./reviewer.server')
    return fetchSettings(context.actor)
  })

export const saveSettings = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((input: unknown) => updateSettingsInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { updateSettings } = await import('./reviewer.server')
    return updateSettings(data, context.actor)
  })

export const getModels = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchModels } = await import('./reviewer.server')
    return fetchModels(context.actor)
  })

export const getRepositoryModels = createServerFn({ method: 'GET' })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    const { fetchRepositoryModels } = await import('./reviewer.server')
    return fetchRepositoryModels(context.actor)
  })

export const saveRepositoryModel = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((input: unknown) => setRepositoryModelInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { updateRepositoryModel } = await import('./reviewer.server')
    return updateRepositoryModel(data, context.actor)
  })

export const simulatePr = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .handler(async ({ context }) => {
    const { simulatePullRequest } = await import('./reviewer.server')
    return simulatePullRequest(context.actor)
  })

export const getBrandingHistory = createServerFn({ method: 'GET' })
  .middleware([requireAdmin])
  .handler(async () => {
    const { getWebAuth } = await import('./auth')
    const { listBrandingChanges } = await import('./branding.server')
    return listBrandingChanges(getWebAuth().db)
  })

export const updateBranding = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((input: unknown) => brandingInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { getWebAuth } = await import('./auth')
    const { readBranding, saveBranding } = await import('./branding.server')
    const { publicBranding, resolveAvatar } = await import('./avatar.server')
    const db = getWebAuth().db
    const avatar = resolveAvatar(data.avatar, readBranding(db))
    return publicBranding(saveBranding(db, { ...data, avatar }, context.actor))
  })
