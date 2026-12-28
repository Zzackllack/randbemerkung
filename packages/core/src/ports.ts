import type { PullRequestEvent, PullRequestPolicyInput } from './events'
import type {
  CheckConclusion,
  DiffSide,
  FindingSeverity,
  ReviewEvent,
  ReviewResult,
  ReviewSettings,
  ReviewVerdict,
  RunStatus,
  RunTrigger,
} from './review'

export interface Installation {
  id: number
  accountLogin: string
  accountType: string
  allowed: boolean
  createdAt: string
  updatedAt: string
}

export interface ReviewRun {
  id: string
  installationId: number
  repoFullName: string
  prNumber: number
  prTitle: string
  prAuthor: string
  headSha: string
  baseSha: string
  trigger: RunTrigger
  status: RunStatus
  verdict: ReviewVerdict | null
  summary: string | null
  model: string
  checkRunId: number | null
  checkConclusion: CheckConclusion | null
  reviewId: number | null
  reviewUrl: string | null
  error: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface StoredFinding {
  id: number
  runId: string
  path: string
  line: number
  startLine: number | null
  side: DiffSide
  severity: FindingSeverity
  title: string | null
  body: string
  anchored: boolean
  createdAt: string
}

export interface ReviewRunDetail extends ReviewRun {
  findings: StoredFinding[]
}

export interface CreateReviewRunInput {
  id: string
  installationId: number
  repoFullName: string
  prNumber: number
  prTitle: string
  prAuthor: string
  headSha: string
  baseSha: string
  trigger: RunTrigger
  model: string
}

export interface RunPatch {
  status?: RunStatus
  model?: string
  verdict?: ReviewVerdict | null
  summary?: string | null
  checkRunId?: number | null
  checkConclusion?: CheckConclusion | null
  reviewId?: number | null
  reviewUrl?: string | null
  error?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

export interface NewStoredFinding {
  path: string
  line: number
  startLine: number | null
  side: DiffSide
  severity: FindingSeverity
  title: string | null
  body: string
  anchored: boolean
}

export interface RunCounts {
  total: number
  queued: number
  running: number
  completed: number
  failed: number
}

export interface ReviewStore {
  upsertInstallation(input: {
    id: number
    accountLogin: string
    accountType: string
  }): Promise<Installation>
  getInstallation(id: number): Promise<Installation | null>
  listInstallations(): Promise<Installation[]>
  setInstallationAllowed(
    id: number,
    allowed: boolean,
  ): Promise<Installation | null>
  saveRepository(input: {
    id: number
    installationId: number
    fullName: string
    private: boolean
  }): Promise<void>

  createReviewRun(input: CreateReviewRunInput): Promise<ReviewRun>
  getReviewRun(id: string): Promise<ReviewRun | null>
  getReviewRunDetail(id: string): Promise<ReviewRunDetail | null>
  listReviewRuns(options?: { limit?: number }): Promise<ReviewRun[]>
  findLatestRunForHead(input: {
    repoFullName: string
    prNumber: number
    headSha: string
  }): Promise<ReviewRun | null>
  updateReviewRun(id: string, patch: RunPatch): Promise<ReviewRun | null>
  replaceFindings(runId: string, findings: NewStoredFinding[]): Promise<void>
  recoverRunningRuns(): Promise<number>
  listRunIdsByStatus(status: RunStatus): Promise<string[]>
  countRuns(): Promise<number>
  getRunCounts(): Promise<RunCounts>

  getSettings(defaults: ReviewSettings): Promise<ReviewSettings>
  saveSettings(settings: ReviewSettings): Promise<void>
}

export interface GitHubPullRequestFile {
  filename: string
  status: string
  patch?: string | null
  additions?: number
  deletions?: number
}

export interface GitHubToken {
  token: string
  expiresAt: string
}

export interface InlineReviewComment {
  path: string
  line: number
  startLine?: number
  side: DiffSide
  body: string
}

export interface SubmitReviewInput {
  installationId: number
  repoFullName: string
  pullRequestNumber: number
  headSha: string
  body: string
  event: ReviewEvent
  comments: InlineReviewComment[]
}

export interface SubmittedReview {
  id: number
  htmlUrl: string | null
  event: ReviewEvent
}

export interface CreateCheckRunInput {
  installationId: number
  repoFullName: string
  headSha: string
  name: string
  conclusion: CheckConclusion
  title: string
  summary: string
  externalId?: string
}

export interface CreatedCheckRun {
  id: number
  conclusion: CheckConclusion
}

export interface GitHubGateway {
  readonly name: string
  verifyWebhook(payload: string, signature: string): Promise<boolean>
  getInstallationToken(installationId: number): Promise<GitHubToken>
  listPullRequestFiles(
    installationId: number,
    repoFullName: string,
    pullRequestNumber: number,
  ): Promise<GitHubPullRequestFile[]>
  submitReview(input: SubmitReviewInput): Promise<SubmittedReview>
  createCheckRun(input: CreateCheckRunInput): Promise<CreatedCheckRun>
}

export interface AgentRunInput {
  runId: string
  model: string
  repository: {
    fullName: string
    cloneUrl: string
  }
  pullRequest: {
    number: number
    title: string
    author: string
    baseSha: string
    headSha: string
  }
  installationToken: string
  instructions: string
  timeoutMs: number
}

export interface AgentRunner {
  readonly name: string
  run(input: AgentRunInput): Promise<ReviewResult>
}

export interface PolicySettings {
  settings: Pick<ReviewSettings, 'reviewDrafts' | 'reviewForks' | 'reviewBots'>
}

export type IngestionOutcome =
  | { status: 'ignored'; reason: string }
  | { status: 'queued'; runId: string; duplicate: boolean }

export type NormalizedPullRequestEvent = PullRequestEvent

export type PolicyInput = PullRequestPolicyInput
