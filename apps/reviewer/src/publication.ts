import {
  type AnchoredFinding,
  anchorFindings,
  buildUnanchoredSection,
  decideReview,
  emptyRequirementContext,
  emptyStoredStandards,
  evaluatePullRequestPolicy,
  findProtectedMatches,
  formatFindingBody,
  type GitHubGateway,
  isDocumentationOnly,
  type NewStoredFinding,
  type PullRequestState,
  REQUIREMENT_STATUS_LABELS,
  type RequirementContext,
  type RequirementItem,
  type ReviewDecision,
  ReviewFailure,
  type ReviewFinding,
  type ReviewResult,
  type ReviewRun,
  type ReviewSettings,
  type ReviewStore,
  type StoredReviewStandards,
  severityRank,
  type UnanchoredFinding,
} from '@randbemerkung/core'
import { canReview } from './installations'
import { planReviewThreads } from './threads'

export class ReviewPublication {
  constructor(
    private readonly github: GitHubGateway,
    private readonly store: ReviewStore,
    private readonly run: ReviewRun,
    private readonly settings: ReviewSettings,
    private readonly signal: AbortSignal,
  ) {}

  async allowed(): Promise<boolean> {
    const installation = await this.store.getInstallation(
      this.run.installationId,
    )
    return !this.signal.aborted && canReview(installation)
  }

  async requireCurrent() {
    if (!(await this.allowed())) throw new ReviewFailure('blocked')
    const pr = await this.github.getPullRequestState(this.run)
    if (pr.closed || pr.headSha !== this.run.headSha)
      throw new ReviewFailure('changed')
    const settings = await this.store.getSettings(this.settings)
    const policy = evaluatePullRequestPolicy({
      action: 'synchronize',
      draft: pr.draft,
      fork: pr.fork,
      authorType: pr.authorType,
      settings,
    })
    if (!policy.accepted) throw new ReviewFailure('ineligible')
    this.signal.throwIfAborted()
    return { pr, settings }
  }

  private async listFiles() {
    const { run, github } = this
    if (!(await this.allowed())) throw new ReviewFailure('blocked')
    return github.listPullRequestFiles(
      run.installationId,
      run.repoFullName,
      run.prNumber,
    )
  }

  async canSkipDocumentation(pr: PullRequestState): Promise<boolean> {
    if (pr.baseSha !== this.run.baseSha || pr.changedFiles === 0) return false
    const files = await this.listFiles()
    // The files endpoint follows the live PR. Check both ends of the diff
    // and the latest operator policy again after fetching all pages.
    const { pr: latest, settings } = await this.requireCurrent()
    return (
      !settings.reviewDocsOnly &&
      latest.repositoryId === pr.repositoryId &&
      latest.baseSha === pr.baseSha &&
      latest.changedFiles === pr.changedFiles &&
      isDocumentationOnly(files, latest.changedFiles)
    )
  }

  async publish(
    result: ReviewResult,
    requirementContext: RequirementContext = emptyRequirementContext(),
    standards: StoredReviewStandards = emptyStoredStandards(),
  ) {
    const { run, github, store } = this
    const files = await this.listFiles()
    const entries = anchorFindings(files, result.findings)
    const anchored = entries.filter(
      (entry): entry is AnchoredFinding => entry.anchored,
    )
    const unanchored = entries.filter(
      (entry): entry is UnanchoredFinding => !entry.anchored,
    )
    await store.replaceFindings(run.id, toStoredFindings(entries))

    this.signal.throwIfAborted()
    const threads = await github.listReviewThreads(run)
    // The files endpoint follows the live PR head. A force-push during the
    // agent run or pagination must not result in a review of a different diff.
    const { pr, settings } = await this.requireCurrent()
    const protectedMatches = findProtectedMatches(
      files,
      settings.protectedPaths,
    )
    const decision = decideReview(result, settings, protectedMatches)
    const visible = anchored
      .filter(
        ({ finding }) =>
          severityRank(finding.severity) <=
          severityRank(settings.minInlineSeverity),
      )
      .sort(
        (a, b) =>
          severityRank(a.finding.severity) - severityRank(b.finding.severity),
      )
    // A filtered finding is not evidence that an earlier issue was fixed.
    const complete =
      pr.changedFiles === files.length &&
      unanchored.length === 0 &&
      visible.length === anchored.length
    const plan = planReviewThreads(
      visible,
      threads,
      complete && result.verdict !== 'comment',
      settings.maxInlineComments,
    )
    const body = composeReviewBody(
      decision,
      unanchored,
      plan.overflow,
      anchored.length - visible.length,
      requirementContext,
      result.requirements ?? [],
      standards,
    )
    const review = await github.submitReview({
      installationId: run.installationId,
      repoFullName: run.repoFullName,
      pullRequestNumber: run.prNumber,
      headSha: run.headSha,
      body,
      event: decision.event,
      comments: plan.comments,
    })
    const saved = await store.updateReviewRun(run.id, {
      reviewId: review.id,
      reviewUrl: review.htmlUrl,
      protectedMatches,
      requirements: result.requirements ?? [],
      standards,
    })
    if (!saved) throw new Error('Could not persist the submitted review')
    let changes = 0
    for (const change of plan.changes) {
      if (!(await this.allowed())) throw new ReviewFailure('blocked')
      if (await github.applyThreadChange(run, change)) changes++
    }
    return {
      body,
      ...decision,
      protectedMatches: saved.protectedMatches,
      requirements: saved.requirements,
      unanchored: unanchored.length,
      changes,
      suppressed: plan.suppressed,
    }
  }
}

function singleLine(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

function buildRequirementsSection(
  context: RequirementContext,
  items: readonly RequirementItem[],
): string {
  if (
    items.length === 0 &&
    context.sources.length === 0 &&
    context.unavailable.length === 0
  )
    return ''
  const lines = ['\n\n### Requirements verification']
  const sources = [
    ...context.sources.map((source) => source.label),
    ...context.unavailable.map(
      (item) => `${item.label} (unavailable: ${item.reason})`,
    ),
  ]
  if (sources.length) lines.push(`_Sources: ${sources.join(', ')}._`)
  const shown = items.slice(0, 25)
  for (const item of shown) {
    lines.push(
      `- **${REQUIREMENT_STATUS_LABELS[item.status]}** (\`${item.source.replace(/[`]/g, '')}\`): ${singleLine(item.requirement, 300)} — ${singleLine(item.evidence, 500)}`,
    )
  }
  if (items.length > shown.length) {
    lines.push(`\n${items.length - shown.length} more items on the dashboard.`)
  }
  if (items.length) {
    lines.push(
      '\nStatus labels are informational; blocking decisions come from findings, thresholds and protected paths.',
    )
  }
  return lines.join('\n')
}

function buildStandardsSection(standards: StoredReviewStandards): string {
  if (standards.rules.length === 0 && standards.notes.length === 0) return ''
  const lines = ['\n\n### Project review standards']
  if (standards.baseSha) {
    lines.push(
      `_Loaded from approved base commit \`${standards.baseSha}\` (immutable blob SHAs below), never from the PR head._`,
    )
  }
  for (const rule of standards.rules) {
    const path = rule.path.replace(/[`]/g, '')
    const scope = (rule.scope || '/').replace(/[`]/g, '')
    lines.push(
      `- \`${path}\` · scope \`${scope}\` · blob \`${rule.blobSha.slice(0, 12)}\` · ${rule.matchedFiles} matching changed file(s)${rule.truncated ? ' (truncated to fit prompt budget)' : ''}`,
    )
  }
  for (const note of standards.notes) {
    lines.push(`- ${singleLine(note, 300)}`)
  }
  return lines.join('\n')
}

function toStoredFindings(
  entries: Array<AnchoredFinding | UnanchoredFinding>,
): NewStoredFinding[] {
  return entries.map((entry) => ({
    path: entry.finding.path,
    line: entry.finding.line,
    startLine: entry.finding.startLine ?? null,
    side: entry.finding.side,
    severity: entry.finding.severity,
    title: entry.finding.title ?? null,
    body: entry.finding.body,
    anchored: entry.anchored,
  }))
}

function composeReviewBody(
  decision: ReviewDecision,
  unanchored: UnanchoredFinding[],
  overflow: ReviewFinding[],
  hidden: number,
  requirementContext: RequirementContext,
  requirements: readonly RequirementItem[],
  standards: StoredReviewStandards,
): string {
  const heading =
    decision.event === 'APPROVE'
      ? 'Approve'
      : decision.event === 'REQUEST_CHANGES'
        ? 'Request changes'
        : 'Comment'
  let body = `**${heading}**\n\n${decision.summary}`
  body += buildRequirementsSection(requirementContext, requirements)
  body += buildStandardsSection(standards)
  if (hidden)
    body += `\n\nFindings below the inline threshold: ${hidden}. See the dashboard for details.`
  body += buildUnanchoredSection(unanchored)
  if (overflow.length) {
    body += '\n\n### Additional findings\n'
    for (const finding of overflow) {
      body += `\n- \`${finding.path}:${finding.line}\` ${formatFindingBody(finding)}`
    }
  }
  // Both the GitHub review and check adapters cap their payload at 60k.
  if (body.length > 60_000) {
    return (
      body.slice(0, 59_900) +
      '\n\nReview truncated. See the dashboard for all findings.'
    )
  }
  return body
}
