import picomatch from 'picomatch'
import { z } from 'zod'
import type { GitHubPullRequestFile } from './ports'

// Bound stored evidence and rendered summaries on very large pull requests.
export const MAX_PROTECTED_MATCHES = 200

export const protectedPathPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((pattern) => !pattern.startsWith('/') && !pattern.startsWith('!'), {
    message: 'Patterns are repository-relative and cannot be negated with !',
  })
  .refine(
    (pattern) =>
      !pattern.includes('\\') &&
      !/[\r\n\0]/.test(pattern) &&
      !pattern.split('/').includes('..'),
    { message: 'Patterns use POSIX paths without .. segments or backslashes' },
  )

export const protectedPathsSchema = z.array(protectedPathPatternSchema).max(100)

export const protectedMatchSchema = z.object({
  path: z.string().min(1),
  pattern: protectedPathPatternSchema,
})
export type ProtectedMatch = z.infer<typeof protectedMatchSchema>

// Approval-policy and merge-gate files always start protected: ownership rules,
// GitHub Actions workflows/composite actions, rulesets and Randbemerkung policy.
export const DEFAULT_PROTECTED_PATHS: string[] = [
  '**/CODEOWNERS',
  '.github/workflows/**',
  '.github/actions/**',
  '.github/rulesets/**',
  '.github/settings.yml',
  '.randbemerkung.yml',
  '.randbemerkung.yaml',
  '.randbemerkung.json',
  '.randbemerkung/**',
]

/**
 * Match changed files against operator-configured globs. Dotfiles match (`dot`)
 * and renames check both names so moving a file out of a protected directory
 * still requires human approval. File paths are only ever matched as candidate
 * strings, never compiled as glob patterns.
 */
export function findProtectedMatches(
  files: readonly GitHubPullRequestFile[],
  patterns: readonly string[],
): ProtectedMatch[] {
  if (!files.length || !patterns.length) return []
  const matchers = [...new Set(patterns)].map((pattern) => ({
    pattern,
    isMatch: picomatch(pattern, { dot: true, nonegate: true }),
  }))
  const seen = new Set<string>()
  const matches: ProtectedMatch[] = []
  for (const file of files) {
    const candidates = new Set(
      file.previousFilename
        ? [file.filename, file.previousFilename]
        : [file.filename],
    )
    for (const candidate of candidates) {
      for (const { pattern, isMatch } of matchers) {
        if (!isMatch(candidate)) continue
        const key = `${pattern}\0${candidate}`
        if (seen.has(key)) continue
        seen.add(key)
        if (matches.length < MAX_PROTECTED_MATCHES) {
          matches.push({ path: candidate, pattern })
        }
      }
    }
  }
  return matches.sort(
    (a, b) =>
      a.path.localeCompare(b.path) || a.pattern.localeCompare(b.pattern),
  )
}
