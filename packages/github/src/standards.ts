import {
  boundRequirementText,
  countRuleMatches,
  type GitHubPullRequestFile,
  MAX_STANDARD_FILES,
  type ReviewStandardsContext,
  STANDARD_CONTENT_LIMIT,
  STANDARDS_TOTAL_TEXT_LIMIT,
  type StandardRuleContent,
  standardScopeForPath,
} from '@randbemerkung/core'
import type { Octokit } from 'octokit'

// Raw byte cap checked from tree metadata before fetching a blob.
const MAX_BLOB_BYTES = 65_536

function decodeBlob(data: {
  content: string
  encoding: string
}): string | null {
  if (data.encoding === 'base64') {
    return Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString(
      'utf8',
    )
  }
  if (data.encoding === 'utf-8' || data.encoding === 'utf8') return data.content
  return null
}

function scopeDepth(scope: string): number {
  return scope === '' ? 0 : scope.split('/').length
}

/**
 * Load .randbemerkung/rules.md policy files strictly from the approved base
 * commit tree and immutable blob SHAs. A PR's own edits (or new rule files
 * introduced only on head) are never read as review policy.
 */
export async function loadBaseReviewStandards(
  client: Octokit,
  repository: { owner: string; repo: string },
  baseSha: string,
  files: readonly GitHubPullRequestFile[],
): Promise<ReviewStandardsContext> {
  const notes: string[] = []
  if (files.length === 0) return { baseSha, rules: [], notes }

  const { data: tree } = await client.rest.git.getTree({
    ...repository,
    tree_sha: baseSha,
    recursive: '1',
  })
  if (tree.truncated) {
    notes.push(
      'Repository tree listing was truncated by GitHub; some nested rule files may be unlisted.',
    )
  }

  const blobs = new Map<string, { sha: string; size?: number }>()
  const rulePaths: string[] = []
  for (const entry of tree.tree) {
    if (entry.type !== 'blob' || !entry.path) continue
    if (entry.path.length > 1000 || standardScopeForPath(entry.path) === null)
      continue
    rulePaths.push(entry.path)
    blobs.set(entry.path, { sha: entry.sha, size: entry.size })
  }

  const matches = countRuleMatches(rulePaths, files)
  // Repository-wide standards first, then shallowest directory standards.
  const selected = [...matches.keys()]
    .sort((a, b) => {
      const scopeA = standardScopeForPath(a) ?? ''
      const scopeB = standardScopeForPath(b) ?? ''
      return scopeDepth(scopeA) - scopeDepth(scopeB) || a.localeCompare(b)
    })
    .slice(0, MAX_STANDARD_FILES)
  if (matches.size > selected.length) {
    notes.push(
      `${matches.size - selected.length} additional applicable rule file(s) omitted after the first ${MAX_STANDARD_FILES}.`,
    )
  }

  const rules: StandardRuleContent[] = []
  let usedText = 0
  for (const path of selected) {
    const entry = blobs.get(path)
    const scope = standardScopeForPath(path) ?? ''
    const matchedFiles = matches.get(path) ?? 0
    if (!entry) continue
    if (typeof entry.size === 'number' && entry.size > MAX_BLOB_BYTES) {
      notes.push(
        `Skipped oversized rule file ${path} (exceeds ${MAX_BLOB_BYTES} bytes).`,
      )
      continue
    }
    try {
      const { data: blob } = await client.rest.git.getBlob({
        ...repository,
        file_sha: entry.sha,
      })
      if (blob.sha !== entry.sha) {
        notes.push(
          `Skipped rule file ${path} because GitHub returned a different blob SHA.`,
        )
        continue
      }
      const decoded = decodeBlob(blob)
      if (decoded === null) {
        notes.push(
          `Skipped rule file ${path} with unsupported content encoding.`,
        )
        continue
      }
      const remaining = STANDARDS_TOTAL_TEXT_LIMIT - usedText
      if (remaining <= 0) {
        notes.push(
          'Remaining applicable rule files omitted to fit the prompt budget.',
        )
        break
      }
      const bounded = boundRequirementText(
        decoded,
        Math.min(STANDARD_CONTENT_LIMIT, remaining),
      )
      if (!bounded.text) {
        notes.push(`Ignored empty rule file ${path}.`)
        continue
      }
      usedText += bounded.text.length
      rules.push({
        path,
        blobSha: entry.sha,
        scope,
        matchedFiles,
        truncated: bounded.truncated,
        text: bounded.text,
      })
    } catch {
      notes.push(`Could not read rule file ${path} at base commit.`)
    }
  }
  return { baseSha, rules, notes: notes.slice(0, 20) }
}
