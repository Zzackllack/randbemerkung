import type { AgentRunInput } from './agent'
import type {
  AuditActor,
  AuditPage,
  AuditQuery,
  RepositoryModel,
  SetRepositoryModelInput,
} from './api'
import type { PullRequestEvent, PullRequestPolicyInput } from './events'
import type { ProtectedMatch } from './protected-paths'
import type { RequirementContext, RequirementItem } from './requirements'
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
import type { ReviewStandardsContext, StoredReviewStandards } from './standards'

export type InstallationState = 'active' | 'suspended' | 'deleted'

export interface InstallationRecord {
  id: number
  accountLogin: string
  accountType: string
  state?: InstallationState
}

export interface Installation extends InstallationRecord {
  state: InstallationState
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
  effectiveModel: string | null
  checkName: string | null
  checkRunId: number | null
  checkConclusion: CheckConclusion | null
  protectedMatches: ProtectedMatch[]
  requirements: RequirementItem[]
  standards: StoredReviewStandards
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
  effectiveModel?: string | null
  verdict?: ReviewVerdict | null
  summary?: string | null
  checkName?: string | null
  checkRunId?: number | null
  checkConclusion?: CheckConclusion | null
  protectedMatches?: ProtectedMatch[]
  requirements?: RequirementItem[]
  standards?: StoredReviewStandards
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
  skipped: number
  failed: number
}

// A missing context denotes an automatic write. A null actor denotes an
// authenticated private API call without dashboard identity metadata.
export interface AuditContext {
  actor: AuditActor | null
}

export type RunAudit = AuditContext &
  ({ kind: 'simulation' } | { kind: 'retry'; sourceRunId: string })

export interface ReviewStore {
  getAuditPage(query: AuditQuery): Promise<AuditPage>
  upsertInstallation(input: InstallationRecord): Promise<Installation>
  getInstallation(id: number): Promise<Installation | null>
  listInstallations(): Promise<Installation[]>
  setInstallationAllowed(
    id: number,
    allowed: boolean,
    audit?: AuditContext,
  ): Promise<Installation | null>
  saveRepository(input: {
    id: number
    installationId: number
    fullName: string
    private: boolean
  }): Promise<RepositoryModel>
  listRepositoryModels(): Promise<RepositoryModel[]>
  setRepositoryModel(
    input: SetRepositoryModelInput,
    audit: AuditContext,
  ): Promise<RepositoryModel | null>

  createReviewRun(
    input: CreateReviewRunInput,
    audit?: RunAudit,
  ): Promise<ReviewRun>
  getReviewRun(id: string): Promise<ReviewRun | null>
  getReviewRunDetail(id: string): Promise<ReviewRunDetail | null>
  listReviewRuns(options?: { limit?: number }): Promise<ReviewRun[]>
  findLatestRunForPullRequest(input: PullRequestKey): Promise<ReviewRun | null>
  findCheckRunId(
    input: ReviewHead & { checkName: string },
  ): Promise<number | null>
  updateReviewRun(id: string, patch: RunPatch): Promise<ReviewRun | null>
  replaceFindings(runId: string, findings: NewStoredFinding[]): Promise<void>
  recoverRunningRuns(): Promise<number>
  listRunIdsByStatus(status: RunStatus): Promise<string[]>
  countRuns(): Promise<number>
  getRunCounts(): Promise<RunCounts>

  getSettings(defaults: ReviewSettings): Promise<ReviewSettings>
  saveSettings(
    settings: ReviewSettings,
    defaults: ReviewSettings,
    audit: AuditContext,
  ): Promise<void>
}

export interface GitHubPullRequestFile {
  filename: string
  previousFilename?: string
  status: string
  patch?: string | null
  additions?: number
  deletions?: number
}

export interface CheckoutTarget {
  installationId: number
  repoFullName: string
  repositoryId: number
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

export type PullRequestKey = Pick<
  ReviewRun,
  'installationId' | 'repoFullName' | 'prNumber'
>

export type ReviewHead = PullRequestKey & Pick<ReviewRun, 'headSha'>

export type CheckRunInput = {
  installationId: number
  repoFullName: string
  headSha: string
  name: string
  checkRunId: number | null
  title: string
  summary: string
  externalId: string
} & (
  | { status: 'in_progress'; conclusion?: never }
  | { status: 'completed'; conclusion: CheckConclusion }
)

export interface PullRequestState {
  repositoryId: number
  headSha: string
  baseSha: string
  closed: boolean
  draft: boolean
  fork: boolean
  authorType: string
  changedFiles: number
}

/** Root comment and current position observed together on GitHub. */
export interface ReviewThread {
  id: string
  commentId: string
  body: string
  path: string
  side: DiffSide
  line: number | null
  originalLine: number | null
  outdated: boolean
  resolved: boolean
  hasReplies: boolean
  canUpdate: boolean
  canResolve: boolean
}

export type ThreadChange =
  | { kind: 'update'; thread: ReviewThread; body: string }
  | { kind: 'resolve'; thread: ReviewThread }

export interface GitHubGateway {
  readonly name: string
  verifyWebhook(payload: string, signature: string): Promise<boolean>
  discardInstallation?(installationId: number): void
  withCheckoutToken<T>(
    target: CheckoutTarget,
    run: (token: string) => Promise<T>,
  ): Promise<T>
  getPullRequestState(
    target: ReviewHead & Pick<ReviewRun, 'baseSha'>,
  ): Promise<PullRequestState>
  listReviewThreads(target: ReviewHead): Promise<ReviewThread[]>
  applyThreadChange(target: ReviewHead, change: ThreadChange): Promise<boolean>
  listPullRequestFiles(
    installationId: number,
    repoFullName: string,
    pullRequestNumber: number,
  ): Promise<GitHubPullRequestFile[]>
  getPullRequestRequirementsContext?(
    target: ReviewHead,
  ): Promise<RequirementContext>
  getReviewStandards?(
    target: ReviewHead & { baseSha: string; repositoryId: number },
    files: readonly GitHubPullRequestFile[],
  ): Promise<ReviewStandardsContext>
  submitReview(input: SubmitReviewInput): Promise<SubmittedReview>
  writeCheckRun(input: CheckRunInput): Promise<{ id: number }>
}

export interface AgentRunner {
  readonly name: string
  run(
    input: AgentRunInput,
    onModel?: (model: string) => void,
    signal?: AbortSignal,
  ): Promise<ReviewResult>
}

export interface PolicySettings {
  settings: Pick<ReviewSettings, 'reviewDrafts' | 'reviewForks' | 'reviewBots'>
}

export type IngestionOutcome =
  | { status: 'ignored'; reason: string }
  | { status: 'queued'; runId: string; duplicate: boolean }

export type NormalizedPullRequestEvent = PullRequestEvent

export type PolicyInput = PullRequestPolicyInput
