import type { GitHubPullRequestFile } from './ports'

const rootDocuments = new Set([
  'readme.md',
  'changelog.md',
  'contributing.md',
  'code_of_conduct.md',
  'security.md',
  'license.md',
])

// Markdown elsewhere can be an agent instruction, a prompt or a test fixture.
// Keep the opt-out deliberately narrower than "anything ending in .md".
function documentationPath(path: string): boolean {
  if (rootDocuments.has(path.toLowerCase())) return true
  if (!path.startsWith('docs/') || !path.toLowerCase().endsWith('.md'))
    return false
  return path
    .split('/')
    .every(
      (part) =>
        part.length > 0 && !part.startsWith('.') && !/[\\\r\n]/.test(part),
    )
}

export function isDocumentationOnly(
  files: readonly GitHubPullRequestFile[],
  changedFiles: number,
): boolean {
  // A truncated list or overlap between pages can hide a code change.
  if (!files.length || files.length !== changedFiles) return false
  const seen = new Set<string>()
  for (const { filename, previousFilename, status } of files) {
    if (!documentationPath(filename) || seen.has(filename)) return false
    seen.add(filename)
    if (previousFilename !== undefined && !documentationPath(previousFilename))
      return false
    switch (status) {
      case 'added':
      case 'modified':
      case 'removed':
        break
      case 'renamed':
      case 'copied':
        if (!previousFilename) return false
        break
      default:
        return false
    }
  }
  return true
}
