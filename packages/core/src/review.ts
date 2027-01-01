import { z } from 'zod'
import { modelIdSchema } from './agent'
import {
  DEFAULT_PROTECTED_PATHS,
  protectedPathsSchema,
} from './protected-paths'
import { MAX_REQUIREMENTS, requirementItemSchema } from './requirements'

export const reviewVerdictSchema = z.enum([
  'approve',
  'request_changes',
  'comment',
])
export type ReviewVerdict = z.infer<typeof reviewVerdictSchema>

export const reviewEventSchema = z.enum([
  'APPROVE',
  'REQUEST_CHANGES',
  'COMMENT',
])
export type ReviewEvent = z.infer<typeof reviewEventSchema>

export const findingSeveritySchema = z.enum([
  'blocker',
  'major',
  'minor',
  'nit',
])
export type FindingSeverity = z.infer<typeof findingSeveritySchema>

export const diffSideSchema = z.enum(['LEFT', 'RIGHT'])
export type DiffSide = z.infer<typeof diffSideSchema>

export const reviewFindingSchema = z.object({
  path: z.string().trim().min(1).max(1000),
  line: z.number().int().positive(),
  startLine: z.number().int().positive().optional(),
  side: diffSideSchema.default('RIGHT'),
  severity: findingSeveritySchema,
  title: z.string().trim().min(1).max(160).optional(),
  body: z.string().trim().min(1).max(8000),
})
export type ReviewFinding = z.infer<typeof reviewFindingSchema>

/** Output contract a review agent must satisfy. Treat it as untrusted input. */
export const reviewResultSchema = z.strictObject({
  verdict: reviewVerdictSchema,
  summary: z.string().trim().min(1).max(20_000),
  findings: z.array(reviewFindingSchema).max(50),
  // Optional so older agents/runners that omit it still parse unchanged.
  requirements: z.array(requirementItemSchema).max(MAX_REQUIREMENTS).optional(),
})
export type ReviewResult = z.infer<typeof reviewResultSchema>

export const runTriggerSchema = z.enum([
  'opened',
  'synchronize',
  'reopened',
  'ready_for_review',
  'manual',
  'demo',
])
export type RunTrigger = z.infer<typeof runTriggerSchema>

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'skipped',
  'failed',
])
export type RunStatus = z.infer<typeof runStatusSchema>

export const checkConclusionSchema = z.enum([
  'success',
  'failure',
  'neutral',
  'action_required',
])
export type CheckConclusion = z.infer<typeof checkConclusionSchema>

export const findingPolicySchema = z.object({
  minInlineSeverity: findingSeveritySchema,
  requestChangesSeverity: findingSeveritySchema,
  failCheckSeverity: findingSeveritySchema,
  maxInlineComments: z.number().int().min(0).max(50),
})

export const reviewSettingsSchema = z.object({
  ...findingPolicySchema.shape,
  defaultModel: z.string().trim().pipe(modelIdSchema),
  checkName: z.string().trim().min(1).max(64),
  blockOnRequestChanges: z.boolean(),
  reviewDrafts: z.boolean(),
  reviewForks: z.boolean(),
  reviewBots: z.boolean(),
  // Older settings and audit snapshots always reviewed docs-only changes.
  reviewDocsOnly: z.boolean().default(true),
  protectedPaths: protectedPathsSchema,
})
export type ReviewSettings = z.infer<typeof reviewSettingsSchema>

export const DEFAULT_MODEL = 'go-kimi-k3'

export const FINDING_POLICY_DEFAULTS = {
  minInlineSeverity: 'nit',
  requestChangesSeverity: 'major',
  failCheckSeverity: 'major',
  maxInlineComments: 50,
} satisfies z.infer<typeof findingPolicySchema>

export const REVIEW_SETTINGS_DEFAULTS: ReviewSettings = {
  ...FINDING_POLICY_DEFAULTS,
  defaultModel: DEFAULT_MODEL,
  checkName: 'Randbemerkung',
  blockOnRequestChanges: true,
  reviewDrafts: false,
  reviewForks: false,
  reviewBots: false,
  reviewDocsOnly: true,
  protectedPaths: [...DEFAULT_PROTECTED_PATHS],
}
