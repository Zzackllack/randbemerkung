import {
  type AnchoredFinding,
  anchorFindings,
  buildUnanchoredSection,
  evaluatePullRequestPolicy,
  type GitHubGateway,
  isDocumentationOnly,
  type NewStoredFinding,
  type PullRequestState,
  ReviewFailure,
  type ReviewResult,
  type ReviewRun,
  type ReviewSettings,
  type ReviewStore,
  reviewEventForVerdict,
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

  async publish(result: ReviewResult) {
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
    const { pr } = await this.requireCurrent()
    const complete = pr.changedFiles === files.length && unanchored.length === 0
    const plan = planReviewThreads(
      anchored,
      threads,
      complete && result.verdict !== 'comment',
    )
    const event = reviewEventForVerdict(
      result.verdict,
      this.settings.blockOnRequestChanges,
    )
    const body = composeReviewBody(result, unanchored)
    const review = await github.submitReview({
      installationId: run.installationId,
      repoFullName: run.repoFullName,
      pullRequestNumber: run.prNumber,
      headSha: run.headSha,
      body,
      event,
      comments: plan.comments,
    })
    const saved = await store.updateReviewRun(run.id, {
      reviewId: review.id,
      reviewUrl: review.htmlUrl,
    })
    if (!saved) throw new Error('Could not persist the submitted review')
    let changes = 0
    for (const change of plan.changes) {
      if (!(await this.allowed())) throw new ReviewFailure('blocked')
      if (await github.applyThreadChange(run, change)) changes++
    }
    return {
      body,
      event,
      unanchored: unanchored.length,
      changes,
      suppressed: plan.suppressed,
    }
  }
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
  result: ReviewResult,
  unanchored: UnanchoredFinding[],
): string {
  const verdict =
    result.verdict === 'approve'
      ? 'Approve'
      : result.verdict === 'request_changes'
        ? 'Request changes'
        : 'Comment'
  return `**${verdict}**\n\n${result.summary}${buildUnanchoredSection(unanchored)}`
}
