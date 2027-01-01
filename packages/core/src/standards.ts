import { z } from 'zod'
import type { GitHubPullRequestFile } from './ports'
import { boundRequirementText } from './requirements'

export const RULES_FILENAME = '.randbemerkung/rules.md'
const RULES_SUFFIX = `/${RULES_FILENAME}`

export const MAX_STANDARD_FILES = 8
export const STANDARD_CONTENT_LIMIT = 6_000
export const STANDARDS_TOTAL_TEXT_LIMIT = 20_000

export const appliedStandardSchema = z.object({
  path: z.string().min(1).max(1000),
  blobSha: z.string().min(1).max(64),
  // '' means repository-wide; otherwise a repository-relative directory prefix.
  scope: z.string().max(1000),
  matchedFiles: z.number().int().nonnegative(),
  truncated: z.boolean(),
})
export type AppliedStandard = z.infer<typeof appliedStandardSchema>

export interface StandardRuleContent extends AppliedStandard {
  text: string
}

export interface ReviewStandardsContext {
  baseSha: string
  rules: StandardRuleContent[]
  /** Sanitized provenance notes (truncations, size limits, omitted files). */
  notes: string[]
}

export const storedStandardsSchema = z.object({
  baseSha: z.string().nullable(),
  rules: z.array(appliedStandardSchema),
  notes: z.array(z.string().max(500)).max(30),
})
export type StoredReviewStandards = z.infer<typeof storedStandardsSchema>

export function emptyStandardsContext(baseSha: string): ReviewStandardsContext {
  return { baseSha, rules: [], notes: [] }
}

/** Enforce per-file and combined standards text limits before prompt assembly. */
export function fitStandardsContextBudget(
  context: ReviewStandardsContext,
): ReviewStandardsContext {
  let remaining = STANDARDS_TOTAL_TEXT_LIMIT
  const rules: StandardRuleContent[] = []
  const notes = [...context.notes]
  for (const rule of context.rules.slice(0, MAX_STANDARD_FILES)) {
    if (remaining <= 0) break
    const bounded = boundRequirementText(
      rule.text,
      Math.min(STANDARD_CONTENT_LIMIT, remaining),
    )
    if (!bounded.text) continue
    remaining -= bounded.text.length
    rules.push({
      ...rule,
      text: bounded.text,
      truncated: rule.truncated || bounded.truncated,
    })
  }
  if (
    rules.length < context.rules.length &&
    rules.length >= MAX_STANDARD_FILES
  ) {
    notes.push('Additional rule files omitted after the standards file limit.')
  }
  return { baseSha: context.baseSha, rules, notes }
}

export function emptyStoredStandards(): StoredReviewStandards {
  return { baseSha: null, rules: [], notes: [] }
}

/** Strip rule bodies for persistence and bound notes to schema-safe sizes. */
export function toStoredStandards(
  context: ReviewStandardsContext,
): StoredReviewStandards {
  return storedStandardsSchema.parse({
    baseSha: context.baseSha || null,
    rules: context.rules.map((rule) => ({
      path: rule.path.slice(0, 1000),
      blobSha: rule.blobSha,
      scope: rule.scope.slice(0, 1000),
      matchedFiles: rule.matchedFiles,
      truncated: rule.truncated,
    })),
    notes: context.notes.slice(0, 20).map((note) => note.slice(0, 400)),
  })
}

/** Return the scope directory of a .randbemerkung/rules.md path, or null. */
export function standardScopeForPath(rulePath: string): string | null {
  if (
    !rulePath ||
    rulePath.startsWith('/') ||
    rulePath.includes('\\') ||
    rulePath.split('/').includes('..')
  )
    return null
  if (rulePath === RULES_FILENAME) return ''
  if (rulePath.endsWith(RULES_SUFFIX)) {
    const scope = rulePath.slice(0, rulePath.length - RULES_SUFFIX.length)
    return scope.length > 0 ? scope : null
  }
  return null
}

export function standardMatchesFile(
  scope: string,
  file: Pick<GitHubPullRequestFile, 'filename' | 'previousFilename'>,
): boolean {
  if (scope === '') return true
  const prefix = `${scope}/`
  return (
    file.filename.startsWith(prefix) ||
    (file.previousFilename?.startsWith(prefix) ?? false)
  )
}

/** Count matching changed files per candidate rule path in the base tree. */
export function countRuleMatches(
  rulePaths: readonly string[],
  files: readonly GitHubPullRequestFile[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const path of rulePaths) {
    const scope = standardScopeForPath(path)
    if (scope === null) continue
    let count = 0
    for (const file of files) {
      if (standardMatchesFile(scope, file)) count++
    }
    if (count > 0) counts.set(path, count)
  }
  return counts
}
