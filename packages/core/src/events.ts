import { z } from 'zod'

export const pullRequestEventSchema = z.object({
  deliveryId: z.string().min(1),
  action: z.string().min(1),
  installationId: z.number().int().positive(),
  account: z.object({
    login: z.string().min(1),
    type: z.string().min(1),
  }),
  repository: z.object({
    id: z.number().int().positive(),
    fullName: z.string().min(1),
    private: z.boolean(),
  }),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    draft: z.boolean(),
    authorLogin: z.string().min(1),
    authorType: z.string().min(1),
    headSha: z.string().min(1),
    headRef: z.string().min(1),
    baseSha: z.string().min(1),
    baseRef: z.string().min(1),
    fork: z.boolean(),
    htmlUrl: z.string().min(1),
  }),
})
export type PullRequestEvent = z.infer<typeof pullRequestEventSchema>

export const REPO_REVIEW_ACTIONS = [
  'opened',
  'synchronize',
  'reopened',
  'ready_for_review',
] as const
export type ReviewTriggerAction = (typeof REPO_REVIEW_ACTIONS)[number]

export type PolicyDecision =
  | { accepted: true; action: ReviewTriggerAction }
  | { accepted: false; reason: string }

export interface PullRequestPolicyInput {
  action: string
  draft: boolean
  fork: boolean
  authorType: string
  settings: {
    reviewDrafts: boolean
    reviewForks: boolean
    reviewBots: boolean
  }
}

/**
 * Decides whether a webhook delivery should start a review. Drafts, forks and
 * bot authors are skipped by default because a review agent may execute
 * untrusted code inside its runtime.
 */
export function evaluatePullRequestPolicy(
  input: PullRequestPolicyInput,
): PolicyDecision {
  if (!(REPO_REVIEW_ACTIONS as readonly string[]).includes(input.action)) {
    return { accepted: false, reason: `action_${input.action}` }
  }
  if (input.draft && !input.settings.reviewDrafts) {
    return { accepted: false, reason: 'draft_pr' }
  }
  if (input.fork && !input.settings.reviewForks) {
    return { accepted: false, reason: 'fork_pr' }
  }
  if (input.authorType.toLowerCase() === 'bot' && !input.settings.reviewBots) {
    return { accepted: false, reason: 'bot_author' }
  }
  return { accepted: true, action: input.action as ReviewTriggerAction }
}
