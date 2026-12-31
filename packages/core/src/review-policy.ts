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
  const event =
    verdict === 'approve'
      ? 'APPROVE'
      : request && blocking
        ? 'REQUEST_CHANGES'
        : 'COMMENT'
  const conclusion = fail && blocking ? 'failure' : 'success'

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
  return { verdict, event, conclusion, summary }
}
