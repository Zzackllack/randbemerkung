import { z } from 'zod'
import { modelIdSchema } from './agent'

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
  severity: findingSeveritySchema.default('minor'),
  title: z.string().trim().min(1).max(160).optional(),
  body: z.string().trim().min(1).max(8000),
})
export type ReviewFinding = z.infer<typeof reviewFindingSchema>

/** Output contract a review agent must satisfy. Treat it as untrusted input. */
export const reviewResultSchema = z.strictObject({
  verdict: reviewVerdictSchema,
  summary: z.string().trim().min(1).max(20_000),
  findings: z.array(reviewFindingSchema).max(50),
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

export const checkConclusionSchema = z.enum(['success', 'failure', 'neutral'])
export type CheckConclusion = z.infer<typeof checkConclusionSchema>

export const reviewSettingsSchema = z.object({
  defaultModel: z.string().trim().pipe(modelIdSchema),
  checkName: z.string().trim().min(1).max(64),
  blockOnRequestChanges: z.boolean(),
  reviewDrafts: z.boolean(),
  reviewForks: z.boolean(),
  reviewBots: z.boolean(),
  // Older settings and audit snapshots always reviewed docs-only changes.
  reviewDocsOnly: z.boolean().default(true),
})
export type ReviewSettings = z.infer<typeof reviewSettingsSchema>

export const DEFAULT_MODEL = 'go-kimi-k3'

export const REVIEW_SETTINGS_DEFAULTS: ReviewSettings = {
  defaultModel: DEFAULT_MODEL,
  checkName: 'Randbemerkung',
  blockOnRequestChanges: true,
  reviewDrafts: false,
  reviewForks: false,
  reviewBots: false,
  reviewDocsOnly: true,
}

export function reviewEventForVerdict(
  verdict: ReviewVerdict,
  blockOnRequestChanges: boolean,
): ReviewEvent {
  if (verdict === 'approve') return 'APPROVE'
  if (verdict === 'request_changes') {
    return blockOnRequestChanges ? 'REQUEST_CHANGES' : 'COMMENT'
  }
  return 'COMMENT'
}

export function checkConclusionForRun(
  verdict: ReviewVerdict,
  blockOnRequestChanges: boolean,
): CheckConclusion {
  return verdict === 'request_changes' && blockOnRequestChanges
    ? 'failure'
    : 'success'
}
