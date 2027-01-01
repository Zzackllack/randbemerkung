import { z } from 'zod'

export const MAX_LINKED_ISSUES = 8
export const MAX_REQUIREMENTS = 50
// Prompt context budgets keep total instructions well under agentRunInputSchema's
// 64,000-character limit even with the maximum number of linked issues.
export const PR_BODY_LIMIT = 12_000
export const ISSUE_BODY_LIMIT = 4_000
export const ISSUE_TITLE_LIMIT = 300

export const requirementStatusSchema = z.enum([
  'verified',
  'partial',
  'missing',
  'question',
])
export type RequirementStatus = z.infer<typeof requirementStatusSchema>

export const REQUIREMENT_STATUS_LABELS: Record<RequirementStatus, string> = {
  verified: 'Verified',
  partial: 'Partial',
  missing: 'Missing',
  question: 'Question',
}

export const requirementItemSchema = z.strictObject({
  requirement: z.string().trim().min(1).max(500),
  source: z.string().trim().min(1).max(200),
  status: requirementStatusSchema,
  evidence: z.string().trim().min(1).max(2000),
})
export type RequirementItem = z.infer<typeof requirementItemSchema>

export interface RequirementSource {
  kind: 'pr_body' | 'issue'
  /** Exact label the agent must cite back in requirement items. */
  label: string
  number?: number
  title: string
  text: string
  truncated: boolean
}

export interface RequirementContext {
  sources: RequirementSource[]
  unavailable: Array<{ label: string; reason: string }>
}

export function emptyRequirementContext(): RequirementContext {
  return { sources: [], unavailable: [] }
}

// Combined with standards' 20,000 text budget and JSON overhead, total
// instructions stay comfortably below the 64,000-character input cap.
export const REQUIREMENT_TOTAL_TEXT_LIMIT = 26_000

/** Enforce a combined text budget across already-bounded context sources. */
export function fitRequirementContextBudget(
  context: RequirementContext,
  maxTotalText = REQUIREMENT_TOTAL_TEXT_LIMIT,
): RequirementContext {
  let remaining = maxTotalText
  const sources: RequirementSource[] = []
  const unavailable = [...context.unavailable]
  for (const source of context.sources) {
    if (remaining <= 0) {
      unavailable.push({
        label: source.label,
        reason: 'omitted to fit prompt size budget',
      })
      continue
    }
    const text = source.text.slice(0, remaining)
    const truncated = source.truncated || text.length < source.text.length
    remaining -= text.length
    sources.push({ ...source, text, truncated })
  }
  return { sources, unavailable }
}

export function boundRequirementText(
  raw: string | null | undefined,
  limit: number,
): { text: string; truncated: boolean } {
  // Strip control characters other than newline/tab before bounding length.
  const cleaned = (raw ?? '')
    .replace(/\r\n?/g, '\n')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping untrusted control bytes
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim()
  if (cleaned.length <= limit) return { text: cleaned, truncated: false }
  return { text: cleaned.slice(0, limit), truncated: true }
}

/**
 * Extract same-repository issue numbers referenced by closing keywords
 * ("Fixes #12", "resolves: #34") or full github.com issue URLs in the PR body.
 * Cross-repository references are never returned, and candidate URLs are
 * never fetched directly.
 */
export function extractLinkedIssueNumbers(
  body: string | null | undefined,
  repoFullName: string,
  pullRequestNumber?: number,
): number[] {
  if (!body) return []
  const positions: Array<{ index: number; number: number }> = []
  const closing =
    /\b(?:close[sd]?|resolve[sd]?|fix(?:es|ed)?)(?:\s*:?\s+|\s*:\s*)#(\d+)\b/gi
  for (const match of body.matchAll(closing)) {
    if (match.index !== undefined)
      positions.push({
        index: match.index,
        number: Number(match[1]),
      })
  }
  const urls =
    /https?:\/\/github\.com\/([^/\s)>\]]+)\/([^/\s)>\]]+)\/issues\/(\d+)\b/gi
  for (const match of body.matchAll(urls)) {
    const fullName = `${match[1]}/${match[2]}`
    if (
      match.index !== undefined &&
      fullName.toLowerCase() === repoFullName.toLowerCase()
    ) {
      positions.push({ index: match.index, number: Number(match[3]) })
    }
  }
  const seen = new Set<number>()
  const result: number[] = []
  for (const { number } of positions.sort((a, b) => a.index - b.index)) {
    if (
      !Number.isSafeInteger(number) ||
      number <= 0 ||
      number > 2_147_483_647 ||
      number === pullRequestNumber ||
      seen.has(number)
    )
      continue
    seen.add(number)
    result.push(number)
    if (result.length >= MAX_LINKED_ISSUES) break
  }
  return result
}
