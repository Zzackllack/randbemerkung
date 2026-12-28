import { randomBytes, randomUUID } from 'node:crypto'
import { buildReviewInstructions } from '@randbemerkung/agent'
import {
  type AgentRunner,
  type AnchoredFinding,
  anchorFindings,
  buildUnanchoredSection,
  type CreateCheckRunInput,
  type CreateReviewRunInput,
  checkConclusionForRun,
  evaluatePullRequestPolicy,
  formatFindingBody,
  type GitHubGateway,
  type IngestionOutcome,
  type Installation,
  type NewStoredFinding,
  type OverviewDto,
  type PullRequestEvent,
  REVIEW_SETTINGS_DEFAULTS,
  type ReviewResult,
  type ReviewRun,
  type ReviewRunDetail,
  type ReviewSettings,
  type ReviewStore,
  type RunCounts,
  reviewEventForVerdict,
  reviewResultSchema,
  reviewSettingsSchema,
  type UnanchoredFinding,
} from '@randbemerkung/core'
import type { InstallationWebhookEvent } from '@randbemerkung/github'
import { ZodError } from 'zod'
import type { AppConfig } from './config'
import {
  DEMO_INSTALLATION_ID,
  DEMO_REPOSITORY,
  DEMO_REPOSITORY_ID,
  DEMO_TITLES,
} from './demo'
import type { Logger } from './logger'
import type { ModelCatalog } from './models'

export interface ReviewServiceOptions {
  store: ReviewStore
  github: GitHubGateway
  runner: AgentRunner
  modelCatalog: ModelCatalog
  config: AppConfig
  logger: Logger
  now?: () => Date
  newId?: () => string
}

export interface DemoSimulateInput {
  title?: string
  draft?: boolean
  fork?: boolean
}

export class ReviewService {
  private readonly store: ReviewStore
  private readonly github: GitHubGateway
  private readonly runner: AgentRunner
  private readonly modelCatalog: ModelCatalog
  private readonly config: AppConfig
  private readonly logger: Logger
  private readonly now: () => Date
  private readonly newId: () => string

  constructor(options: ReviewServiceOptions) {
    this.store = options.store
    this.github = options.github
    this.runner = options.runner
    this.modelCatalog = options.modelCatalog
    this.config = options.config
    this.logger = options.logger
    this.now = options.now ?? (() => new Date())
    this.newId = options.newId ?? randomUUID
  }

  private timestamp(): string {
    return this.now().toISOString()
  }

  private defaultSettings(): ReviewSettings {
    return {
      ...REVIEW_SETTINGS_DEFAULTS,
      defaultModel: this.config.defaultModel,
      checkName: this.config.checkName,
    }
  }

  async getSettings(): Promise<ReviewSettings> {
    return this.store.getSettings(this.defaultSettings())
  }

  async updateSettings(input: unknown): Promise<ReviewSettings> {
    const settings = reviewSettingsSchema.parse(input)
    await this.store.saveSettings(settings)
    this.logger.info('settings_updated', {
      defaultModel: settings.defaultModel,
      checkName: settings.checkName,
    })
    return settings
  }

  async listInstallations(): Promise<Installation[]> {
    return this.store.listInstallations()
  }

  async setInstallationAllowed(
    id: number,
    allowed: boolean,
  ): Promise<Installation | null> {
    const installation = await this.store.setInstallationAllowed(id, allowed)
    if (installation) {
      this.logger.info('installation_allowlist_updated', {
        installationId: id,
        accountLogin: installation.accountLogin,
        allowed,
      })
    }
    return installation
  }

  async handleInstallationEvent(
    event: InstallationWebhookEvent,
  ): Promise<void> {
    if (event.action === 'deleted') {
      const existing = await this.store.getInstallation(event.installationId)
      if (existing) {
        await this.store.setInstallationAllowed(event.installationId, false)
      }
      return
    }
    if (
      event.action === 'created' ||
      event.action === 'unsuspend' ||
      event.action === 'new_permissions_accepted'
    ) {
      await this.store.upsertInstallation({
        id: event.installationId,
        accountLogin: event.accountLogin,
        accountType: event.accountType,
      })
      this.logger.info('installation_recorded', {
        installationId: event.installationId,
        accountLogin: event.accountLogin,
        action: event.action,
      })
    }
  }

  async handlePullRequestEvent(
    event: PullRequestEvent,
  ): Promise<IngestionOutcome> {
    const installation = await this.store.upsertInstallation({
      id: event.installationId,
      accountLogin: event.account.login,
      accountType: event.account.type,
    })

    const logBase = {
      deliveryId: event.deliveryId,
      repo: event.repository.fullName,
      pr: event.pullRequest.number,
      action: event.action,
    }

    if (!installation.allowed) {
      this.logger.info('pr_ingestion_ignored', {
        ...logBase,
        reason: 'installation_not_allowed',
      })
      return { status: 'ignored', reason: 'installation_not_allowed' }
    }

    await this.store.saveRepository({
      id: event.repository.id,
      installationId: event.installationId,
      fullName: event.repository.fullName,
      private: event.repository.private,
    })

    const settings = await this.store.getSettings(this.defaultSettings())
    const decision = evaluatePullRequestPolicy({
      action: event.action,
      draft: event.pullRequest.draft,
      fork: event.pullRequest.fork,
      authorType: event.pullRequest.authorType,
      settings,
    })
    if (!decision.accepted) {
      this.logger.info('pr_ingestion_ignored', {
        ...logBase,
        reason: decision.reason,
      })
      return { status: 'ignored', reason: decision.reason }
    }

    const existing = await this.store.findLatestRunForHead({
      repoFullName: event.repository.fullName,
      prNumber: event.pullRequest.number,
      headSha: event.pullRequest.headSha,
    })
    if (existing && existing.status !== 'failed') {
      this.logger.info('pr_ingestion_deduplicated', {
        ...logBase,
        existingRunId: existing.id,
      })
      return { status: 'ignored', reason: 'duplicate_head' }
    }

    const run = await this.store.createReviewRun({
      id: this.newId(),
      installationId: event.installationId,
      repoFullName: event.repository.fullName,
      prNumber: event.pullRequest.number,
      prTitle: event.pullRequest.title,
      prAuthor: event.pullRequest.authorLogin,
      headSha: event.pullRequest.headSha,
      baseSha: event.pullRequest.baseSha,
      trigger: decision.action,
      model: settings.defaultModel,
    })

    this.logger.info('review_queued', {
      ...logBase,
      runId: run.id,
      trigger: decision.action,
      model: run.model,
    })
    return { status: 'queued', runId: run.id, duplicate: false }
  }

  async processRun(runId: string): Promise<ReviewRun | null> {
    const run = await this.store.getReviewRun(runId)
    if (!run) return null
    if (run.status !== 'queued') return run

    const settings = await this.store.getSettings(this.defaultSettings())
    await this.store.updateReviewRun(runId, {
      status: 'running',
      startedAt: this.timestamp(),
      finishedAt: null,
      verdict: null,
      summary: null,
      error: null,
      reviewId: null,
      reviewUrl: null,
      checkRunId: null,
      checkConclusion: null,
    })

    try {
      const installationToken = await this.github.getInstallationToken(
        run.installationId,
      )
      const instructions = buildReviewInstructions({
        repository: run.repoFullName,
        pullRequestNumber: run.prNumber,
        title: run.prTitle,
        author: run.prAuthor,
        baseSha: run.baseSha,
        headSha: run.headSha,
      })

      const rawResult = await this.runner.run({
        runId: run.id,
        model: run.model,
        repository: {
          fullName: run.repoFullName,
          cloneUrl: `https://github.com/${run.repoFullName}.git`,
        },
        pullRequest: {
          number: run.prNumber,
          title: run.prTitle,
          author: run.prAuthor,
          baseSha: run.baseSha,
          headSha: run.headSha,
        },
        installationToken: installationToken.token,
        instructions,
        timeoutMs: this.config.agentTimeoutMs,
      })
      const result = reviewResultSchema.parse(rawResult)

      const files = await this.github.listPullRequestFiles(
        run.installationId,
        run.repoFullName,
        run.prNumber,
      )
      const anchoredResults = anchorFindings(files, result.findings)
      const anchored = anchoredResults.filter(
        (entry): entry is AnchoredFinding => entry.anchored,
      )
      const unanchored = anchoredResults.filter(
        (entry): entry is UnanchoredFinding => !entry.anchored,
      )

      await this.store.replaceFindings(runId, toStoredFindings(anchoredResults))

      const reviewEvent = reviewEventForVerdict(
        result.verdict,
        settings.blockOnRequestChanges,
      )
      const conclusion = checkConclusionForRun(
        result.verdict,
        settings.blockOnRequestChanges,
      )
      const body = composeReviewBody(result, unanchored)

      const review = await this.github.submitReview({
        installationId: run.installationId,
        repoFullName: run.repoFullName,
        pullRequestNumber: run.prNumber,
        headSha: run.headSha,
        body,
        event: reviewEvent,
        comments: anchored.map(({ finding }) => ({
          path: finding.path,
          line: finding.line,
          ...(finding.startLine !== undefined
            ? { startLine: finding.startLine }
            : {}),
          side: finding.side,
          body: formatFindingBody(finding),
        })),
      })

      const check = await this.github.createCheckRun({
        installationId: run.installationId,
        repoFullName: run.repoFullName,
        headSha: run.headSha,
        name: settings.checkName,
        conclusion,
        title: checkTitle(settings.checkName, result.verdict, settings),
        summary: body,
        externalId: run.id,
      })

      const finished = await this.store.updateReviewRun(runId, {
        status: 'completed',
        verdict: result.verdict,
        summary: result.summary,
        model: run.model,
        checkRunId: check.id,
        checkConclusion: check.conclusion,
        reviewId: review.id,
        reviewUrl: review.htmlUrl,
        finishedAt: this.timestamp(),
        error: null,
      })

      this.logger.info('review_completed', {
        runId,
        repo: run.repoFullName,
        pr: run.prNumber,
        verdict: result.verdict,
        reviewEvent,
        checkConclusion: conclusion,
        findings: result.findings.length,
        unanchoredFindings: unanchored.length,
      })
      return finished
    } catch (error) {
      const message = formatError(error)
      this.logger.error('review_failed', {
        runId,
        repo: run.repoFullName,
        pr: run.prNumber,
        error: message,
      })

      let failureCheck: { id: number; conclusion: 'failure' } | null = null
      try {
        const checkInput: CreateCheckRunInput = {
          installationId: run.installationId,
          repoFullName: run.repoFullName,
          headSha: run.headSha,
          name: settings.checkName,
          conclusion: 'failure',
          title: `${settings.checkName}: review did not complete`,
          summary: `The review agent did not finish, so this check fails closed and the pull request is not approved.\n\nError: ${message}`,
          externalId: run.id,
        }
        const check = await this.github.createCheckRun(checkInput)
        failureCheck = { id: check.id, conclusion: 'failure' }
      } catch (checkError) {
        this.logger.error('review_failure_check_failed', {
          runId,
          error: formatError(checkError),
        })
      }

      return this.store.updateReviewRun(runId, {
        status: 'failed',
        error: message,
        finishedAt: this.timestamp(),
        ...(failureCheck
          ? {
              checkRunId: failureCheck.id,
              checkConclusion: failureCheck.conclusion,
            }
          : {}),
      })
    }
  }

  async createRetry(runId: string): Promise<ReviewRun | null> {
    const source = await this.store.getReviewRun(runId)
    if (!source) return null
    const settings = await this.store.getSettings(this.defaultSettings())
    const input: CreateReviewRunInput = {
      id: this.newId(),
      installationId: source.installationId,
      repoFullName: source.repoFullName,
      prNumber: source.prNumber,
      prTitle: source.prTitle,
      prAuthor: source.prAuthor,
      headSha: source.headSha,
      baseSha: source.baseSha,
      trigger: 'manual',
      model: source.model || settings.defaultModel,
    }
    const run = await this.store.createReviewRun(input)
    this.logger.info('review_retry_queued', {
      sourceRunId: source.id,
      runId: run.id,
      repo: run.repoFullName,
      pr: run.prNumber,
    })
    return run
  }

  async getRun(runId: string): Promise<ReviewRunDetail | null> {
    return this.store.getReviewRunDetail(runId)
  }

  async listRuns(limit?: number): Promise<ReviewRun[]> {
    return this.store.listReviewRuns({ limit })
  }

  async getOverview(): Promise<OverviewDto> {
    const [counts, recentRuns, installations, catalog] = await Promise.all([
      this.store.getRunCounts(),
      this.store.listReviewRuns({ limit: 6 }),
      this.store.listInstallations(),
      this.modelCatalog.getCatalog(),
    ])
    const allowedInstallations = installations.filter(
      (installation) => installation.allowed,
    ).length
    return {
      counts,
      installations: {
        total: installations.length,
        allowed: allowedInstallations,
      },
      recentRuns,
      runtime: {
        mode: this.config.mode,
        agentRunner: this.runner.name,
        githubAppConfigured: this.config.mode === 'production',
        webhookConfigured: this.config.mode === 'production',
      },
      models: catalog.models.map((model) => model.id),
    }
  }

  async getModels() {
    return this.modelCatalog.getCatalog()
  }

  async getRunCounts(): Promise<RunCounts> {
    return this.store.getRunCounts()
  }

  async ensureDemoInstallation(): Promise<void> {
    if (this.config.mode !== 'demo') return
    const existing = await this.store.getInstallation(DEMO_INSTALLATION_ID)
    if (existing) return
    await this.store.upsertInstallation({
      id: DEMO_INSTALLATION_ID,
      accountLogin: 'demo-org',
      accountType: 'Organization',
    })
    await this.store.setInstallationAllowed(DEMO_INSTALLATION_ID, true)
    this.logger.info('demo_installation_ready', {
      installationId: DEMO_INSTALLATION_ID,
    })
  }

  async simulateDemoPullRequest(
    input: DemoSimulateInput = {},
  ): Promise<IngestionOutcome> {
    if (this.config.mode !== 'demo') {
      throw new Error('Demo mode is disabled')
    }
    const title =
      input.title?.trim() ||
      DEMO_TITLES[Math.floor(Math.random() * DEMO_TITLES.length)] ||
      'Harden session expiry checks'
    const prNumber = 100 + Math.floor(Math.random() * 900)
    const event: PullRequestEvent = {
      deliveryId: `demo-${randomUUID()}`,
      action: 'opened',
      installationId: DEMO_INSTALLATION_ID,
      account: { login: 'demo-org', type: 'Organization' },
      repository: {
        id: DEMO_REPOSITORY_ID,
        fullName: DEMO_REPOSITORY,
        private: false,
      },
      pullRequest: {
        number: prNumber,
        title,
        draft: input.draft ?? false,
        authorLogin: 'demo-dev',
        authorType: 'User',
        headSha: randomBytes(20).toString('hex'),
        headRef: `feature/${prNumber}`,
        baseSha: randomBytes(20).toString('hex'),
        baseRef: 'main',
        fork: input.fork ?? false,
        htmlUrl: `https://github.com/${DEMO_REPOSITORY}/pull/${prNumber}`,
      },
    }
    return this.handlePullRequestEvent(event)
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

function checkTitle(
  checkName: string,
  verdict: ReviewResult['verdict'],
  settings: ReviewSettings,
): string {
  if (verdict === 'approve') return `${checkName}: approved`
  if (verdict === 'comment') return `${checkName}: notes posted`
  return settings.blockOnRequestChanges
    ? `${checkName}: changes requested`
    : `${checkName}: changes suggested`
}

function formatError(error: unknown): string {
  if (error instanceof ZodError) {
    const message = error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ')
    return `Invalid review result: ${message}`.slice(0, 1500)
  }
  if (error instanceof Error) return error.message.slice(0, 1500)
  return String(error).slice(0, 1500)
}
