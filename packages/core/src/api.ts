import { z } from 'zod'
import { modelIdSchema, repositoryFullNameSchema } from './agent'
import {
  DEFAULT_PROTECTED_PATHS,
  protectedMatchSchema,
  protectedPathsSchema,
} from './protected-paths'
import { requirementItemSchema } from './requirements'
import {
  checkConclusionSchema,
  FINDING_POLICY_DEFAULTS,
  findingPolicySchema,
  reviewFindingSchema,
  reviewSettingsSchema,
  runStatusSchema,
} from './review'
import { emptyStoredStandards, storedStandardsSchema } from './standards'

export const installationDtoSchema = z.object({
  id: z.number().int(),
  accountLogin: z.string(),
  accountType: z.string(),
  state: z.enum(['active', 'suspended', 'deleted']).default('active'),
  allowed: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type InstallationDto = z.infer<typeof installationDtoSchema>

export const reviewRunSummarySchema = z.object({
  id: z.string(),
  installationId: z.number().int(),
  repoFullName: z.string(),
  prNumber: z.number().int(),
  prTitle: z.string(),
  prAuthor: z.string(),
  headSha: z.string(),
  baseSha: z.string(),
  trigger: z.string(),
  status: runStatusSchema,
  verdict: z.enum(['approve', 'request_changes', 'comment']).nullable(),
  summary: z.string().nullable(),
  model: z.string(),
  effectiveModel: modelIdSchema.nullable().default(null),
  checkName: z.string().nullable(),
  checkRunId: z.number().int().nullable(),
  checkConclusion: checkConclusionSchema.nullable(),
  protectedMatches: z.array(protectedMatchSchema).default([]),
  requirements: z.array(requirementItemSchema).default([]),
  standards: storedStandardsSchema.default(emptyStoredStandards),
  reviewId: z.number().int().nullable(),
  reviewUrl: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
})
export type ReviewRunSummaryDto = z.infer<typeof reviewRunSummarySchema>

export const storedFindingDtoSchema = reviewFindingSchema.extend({
  id: z.number().int(),
  runId: z.string(),
  startLine: z.number().int().nullable(),
  title: z.string().nullable(),
  body: z.string(),
  anchored: z.boolean(),
  createdAt: z.string(),
})
export type StoredFindingDto = z.infer<typeof storedFindingDtoSchema>

export const reviewRunDetailSchema = reviewRunSummarySchema.extend({
  findings: z.array(storedFindingDtoSchema),
})
export type ReviewRunDetailDto = z.infer<typeof reviewRunDetailSchema>

export const runCountsSchema = z.object({
  total: z.number().int(),
  queued: z.number().int(),
  running: z.number().int(),
  completed: z.number().int(),
  skipped: z.number().int().nonnegative().default(0),
  failed: z.number().int(),
})

export const runtimeInfoSchema = z.object({
  mode: z.enum(['demo', 'production']),
  agentRunner: z.string(),
  githubAppConfigured: z.boolean(),
  webhookConfigured: z.boolean(),
})
export type RuntimeInfo = z.infer<typeof runtimeInfoSchema>

export const setupStatusSchema = z
  .object({
    mode: z.enum(['demo', 'production']),
    installations: z.object({
      active: z.number().int().nonnegative(),
      allowed: z.number().int().nonnegative(),
    }),
    lastWebhook: z
      .object({
        event: z.enum(['ping', 'installation', 'pull_request']),
        receivedAt: z.iso.datetime(),
      })
      .nullable(),
  })
  .superRefine((status, context) => {
    if (status.installations.allowed > status.installations.active) {
      context.addIssue({
        code: 'custom',
        path: ['installations', 'allowed'],
        message: 'Allowed installations cannot exceed active installations',
      })
    }
    if (
      status.mode === 'demo' &&
      (status.installations.active !== 0 ||
        status.installations.allowed !== 0 ||
        status.lastWebhook !== null)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Demo mode cannot expose production setup evidence',
      })
    }
  })
export type SetupStatus = z.infer<typeof setupStatusSchema>

export const overviewSchema = z.object({
  counts: runCountsSchema,
  installations: z.object({
    total: z.number().int(),
    allowed: z.number().int(),
  }),
  recentRuns: z.array(reviewRunSummarySchema),
  runtime: runtimeInfoSchema,
  models: z.array(z.string()),
})
export type OverviewDto = z.infer<typeof overviewSchema>

export const modelInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
})
export type ModelInfo = z.infer<typeof modelInfoSchema>

export const modelCatalogSchema = z.object({
  models: z.array(modelInfoSchema),
  source: z.enum(['catalog', 'configured', 'fallback']),
})
export type ModelCatalogDto = z.infer<typeof modelCatalogSchema>

export const setRepositoryModelInputSchema = z.strictObject({
  installationId: z.number().int().positive(),
  repositoryId: z.number().int().positive(),
  model: modelIdSchema.nullable(),
})
export type SetRepositoryModelInput = z.infer<
  typeof setRepositoryModelInputSchema
>

export const repositoryModelSchema = setRepositoryModelInputSchema.extend({
  fullName: repositoryFullNameSchema,
})
export type RepositoryModel = z.infer<typeof repositoryModelSchema>

export const repositoryModelListSchema = z.object({
  repositories: z.array(repositoryModelSchema),
})
export const repositoryModelEnvelopeSchema = z.object({
  repository: repositoryModelSchema,
})

// An older dashboard knows nothing about severity or protected-path controls.
// Omitted policy fields must survive a save during a rolling upgrade.
export const updateSettingsInputSchema = reviewSettingsSchema.extend({
  ...findingPolicySchema.partial().shape,
  protectedPaths: protectedPathsSchema.optional(),
})
export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>

export const setInstallationAllowedInputSchema = z.object({
  id: z.number().int().positive(),
  allowed: z.boolean(),
})

export const reviewRunListSchema = z.object({
  runs: z.array(reviewRunSummarySchema),
})
export type ReviewRunListDto = z.infer<typeof reviewRunListSchema>

export const installationListSchema = z.object({
  installations: z.array(installationDtoSchema),
})
export type InstallationListDto = z.infer<typeof installationListSchema>

export const installationEnvelopeSchema = z.object({
  installation: installationDtoSchema,
})

export const settingsEnvelopeSchema = z.object({
  settings: reviewSettingsSchema,
})
export type SettingsEnvelopeDto = z.infer<typeof settingsEnvelopeSchema>

export const retryRunEnvelopeSchema = z.object({
  run: reviewRunSummarySchema,
})

export const simulatePrEnvelopeSchema = z.object({
  status: z.enum(['queued', 'ignored']),
  runId: z.string().optional(),
  reason: z.string().optional(),
})
export type SimulatePrEnvelope = z.infer<typeof simulatePrEnvelopeSchema>

export const apiErrorSchema = z.object({
  error: z.string(),
  details: z.unknown().optional(),
})

export const auditActorSchema = z.object({
  id: z.string().trim().min(1).max(128),
  email: z.email(),
  role: z.enum(['admin', 'viewer']),
})
export type AuditActor = z.infer<typeof auditActorSchema>

export const AUDIT_ACTOR_ID_HEADER = 'x-randbemerkung-actor-id'
export const AUDIT_ACTOR_EMAIL_HEADER = 'x-randbemerkung-actor-email'
export const AUDIT_ACTOR_ROLE_HEADER = 'x-randbemerkung-actor-role'

// Keep historical events readable when new settings are added. Never copy
// arbitrary request bodies, review text or future credentials into this log.
const auditedSettingsSchema = reviewSettingsSchema
  .pick({
    defaultModel: true,
    checkName: true,
    blockOnRequestChanges: true,
    reviewDrafts: true,
    reviewForks: true,
    reviewBots: true,
    reviewDocsOnly: true,
  })
  .extend({
    ...findingPolicySchema.partial().shape,
    protectedPaths: protectedPathsSchema.optional(),
  })
  .transform((settings) => ({
    ...FINDING_POLICY_DEFAULTS,
    ...settings,
    protectedPaths: settings.protectedPaths ?? [...DEFAULT_PROTECTED_PATHS],
  }))

const auditedRun = {
  runId: z.string().min(1),
  repoFullName: z.string().min(1),
  prNumber: z.number().int().positive(),
}

export const auditActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('installation_access'),
    installationId: z.number().int().positive(),
    accountLogin: z.string().min(1),
    allowed: z.boolean(),
  }),
  z.object({
    kind: z.literal('repository_model'),
    installationId: z.number().int().positive(),
    repositoryId: z.number().int().positive(),
    fullName: z.string().min(1),
    previousModel: modelIdSchema.nullable(),
    model: modelIdSchema.nullable(),
  }),
  z.object({
    kind: z.literal('settings'),
    previous: auditedSettingsSchema,
    settings: auditedSettingsSchema,
  }),
  z.object({
    kind: z.literal('retry'),
    ...auditedRun,
    sourceRunId: z.string().min(1),
  }),
  z.object({ kind: z.literal('simulation'), ...auditedRun }),
])
export type AuditAction = z.infer<typeof auditActionSchema>

export const auditEventSchema = z.object({
  id: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  actor: auditActorSchema.nullable(),
  action: auditActionSchema,
})
export type AuditEvent = z.infer<typeof auditEventSchema>

export const auditQuerySchema = z.strictObject({
  before: z.number().int().positive().optional(),
})
export type AuditQuery = z.infer<typeof auditQuerySchema>

export const AUDIT_PAGE_SIZE = 25
export const auditPageSchema = z.object({
  events: z.array(auditEventSchema).max(AUDIT_PAGE_SIZE),
  nextBefore: z.number().int().positive().nullable(),
})
export type AuditPage = z.infer<typeof auditPageSchema>
