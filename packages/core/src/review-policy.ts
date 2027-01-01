import type { ProtectedMatch } from './protected-paths'
import {
  type CheckConclusion,
  type FindingSeverity,
  findingSeveritySchema,
  type ReviewEvent,
  type ReviewResult,
  type ReviewSettings,
  type ReviewVerdict,
} from './review'

// The severity schema lists the most serious level first.
export function severityRank(severity: FindingSeverity): number {
  return findingSeveritySchema.options.indexOf(severity)
}

export interface ReviewDecision {
  verdict: ReviewVerdict
  event: ReviewEvent
  conclusion: CheckConclusion
  summary: string
}

/** Decide from all findings before filtering, deduplication or thread matching. */
export function decideReview(
  result: ReviewResult,
  settings: ReviewSettings,
  protectedMatches: readonly ProtectedMatch[] = [],
): ReviewDecision {
  const highest = findingSeveritySchema.options.find((severity) =>
    result.findings.some((finding) => finding.severity === severity),
  )
  const meets = (threshold: FindingSeverity) =>
    highest !== undefined && severityRank(highest) <= severityRank(threshold)

  // A direct request for changes remains a veto, even for a PR-wide issue
  // with no line-level finding. Either severity threshold rules out approval.
  const veto = result.verdict === 'request_changes'
  const request = veto || meets(settings.requestChangesSeverity)
  const fail = veto || meets(settings.failCheckSeverity)
  const verdict = request
    ? 'request_changes'
    : fail
      ? 'comment'
      : result.verdict
  const blocking = settings.blockOnRequestChanges
  let event: ReviewEvent =
    verdict === 'approve'
      ? 'APPROVE'
      : request && blocking
        ? 'REQUEST_CHANGES'
        : 'COMMENT'
  const conclusion: CheckConclusion = fail && blocking ? 'failure' : 'success'

  let summary = result.summary
  if (!veto && (request || fail)) {
    const action = !blocking
      ? 'Advisory mode is enabled.'
      : request && fail
        ? 'Changes requested and check failed.'
        : request
          ? 'Changes requested. The check threshold was not reached.'
          : 'Check failed. The request-changes threshold was not reached.'
    summary = `**Review policy** · Highest severity: ${highest}. ${action}\n\nAgent summary: ${result.summary}`
  }

  // Protected paths never approve, even in advisory mode. Findings can still
  // escalate to REQUEST_CHANGES or a failing check; otherwise humans get
  // action_required rather than a generic failure.
  if (settings.protectedPaths.length > 0 && protectedMatches.length > 0) {
    if (event === 'APPROVE') event = 'COMMENT'
    return {
      verdict: verdict === 'request_changes' ? 'request_changes' : 'comment',
      event,
      conclusion: conclusion === 'failure' ? 'failure' : 'action_required',
      summary: `${protectedSummary(protectedMatches)}\n\n${summary}`,
    }
  }

  return { verdict, event, conclusion, summary }
}

function protectedSummary(matches: readonly ProtectedMatch[]): string {
  const lines = [
    '**Human approval required — protected paths.** Randbemerkung did not approve this pull request because it touches protected paths.',
  ]
  for (const match of matches.slice(0, 12)) {
    lines.push(`- \`${match.path}\` (matched \`${match.pattern}\`)`)
  }
  if (matches.length > 12) {
    lines.push(`- …and ${matches.length - 12} more protected matches`)
  }
  lines.push(
    'A maintainer must review and approve these changes on GitHub. The check reports `action_required` (blocking merge while required), in advisory mode too.',
  )
  return lines.join('\n')
}
