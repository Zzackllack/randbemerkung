import {
  boundRequirementText,
  extractLinkedIssueNumbers,
  ISSUE_BODY_LIMIT,
  ISSUE_TITLE_LIMIT,
  PR_BODY_LIMIT,
  type RequirementContext,
  type RequirementSource,
} from '@randbemerkung/core'
import type { Octokit } from 'octokit'

// Never surface raw GitHub error messages into prompts or dashboards: they can
// echo untrusted input. Keep only the HTTP status class.
function safeFailureReason(error: unknown): string {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number(error.status)
      : Number.NaN
  if (!Number.isInteger(status) || status < 400 || status > 599)
    return 'request failed'
  if (status === 401 || status === 403)
    return `no permission (HTTP ${status}) — the App may need Issues: read`
  if (status === 404) return 'not found (HTTP 404)'
  return `unavailable (HTTP ${status})`
}

/**
 * Read the PR description and up to MAX_LINKED_ISSUES same-repository linked
 * issues using the repository-scoped review client. Failures are recorded as
 * unavailable sources instead of failing the code review.
 */
export async function getRequirementsContext(
  client: Octokit,
  repository: { owner: string; repo: string },
  pullRequestNumber: number,
): Promise<RequirementContext> {
  const fullName = `${repository.owner}/${repository.repo}`
  let body: string | null | undefined
  try {
    const { data } = await client.rest.pulls.get({
      ...repository,
      pull_number: pullRequestNumber,
    })
    body = data.body
  } catch (error) {
    return {
      sources: [],
      unavailable: [
        { label: 'PR description', reason: safeFailureReason(error) },
      ],
    }
  }

  const sources: RequirementSource[] = []
  const unavailable: RequirementContext['unavailable'] = []
  const prText = boundRequirementText(body, PR_BODY_LIMIT)
  if (prText.text) {
    sources.push({
      kind: 'pr_body',
      label: 'PR description',
      title: `Pull request #${pullRequestNumber} description`,
      text: prText.text,
      truncated: prText.truncated,
    })
  }

  const numbers = extractLinkedIssueNumbers(body, fullName, pullRequestNumber)
  await Promise.all(
    numbers.map(async (issueNumber) => {
      const label = `issue #${issueNumber}`
      try {
        const { data } = await client.rest.issues.get({
          ...repository,
          issue_number: issueNumber,
        })
        // REST issues.get also serves pull requests; those are not issue specs.
        if ('pull_request' in data && data.pull_request) {
          unavailable.push({ label, reason: 'reference is a pull request' })
          return
        }
        const title = boundRequirementText(data.title, ISSUE_TITLE_LIMIT)
        const text = boundRequirementText(data.body, ISSUE_BODY_LIMIT)
        sources.push({
          kind: 'issue',
          label,
          number: issueNumber,
          title: title.text || `Issue #${issueNumber}`,
          text: text.text,
          truncated: title.truncated || text.truncated,
        })
      } catch (error) {
        unavailable.push({ label, reason: safeFailureReason(error) })
      }
    }),
  )
  // Promise.all completion order is nondeterministic; keep prompt order stable.
  sources.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'pr_body' ? -1 : 1
    return (a.number ?? 0) - (b.number ?? 0)
  })
  unavailable.sort((a, b) => a.label.localeCompare(b.label))
  return { sources, unavailable }
}
