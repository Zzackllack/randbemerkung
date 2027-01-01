import { randomBytes, randomUUID } from 'node:crypto'
import { buildReviewInstructions } from '@randbemerkung/agent'
import {
  type AgentRunner,
  type AuditActor,
  type AuditContext,
  type AuditQuery,
  type CreateReviewRunInput,
  emptyRequirementContext,
  emptyStandardsContext,
  emptyStoredStandards,
  evaluatePullRequestPolicy,
  type GitHubGateway,
  type IngestionOutcome,
  type Installation,
  modelIdSchema,
  type OverviewDto,
  type PullRequestEvent,
  REVIEW_SETTINGS_DEFAULTS,
  type RepositoryModel,
  type RequirementContext,
  type ReviewDecision,
  ReviewFailure,
  type ReviewRun,
  type ReviewRunDetail,
  type ReviewSettings,
  type ReviewStandardsContext,
  type ReviewStore,
  type RunCounts,
  type RunPatch,
  reviewResultSchema,
  reviewSettingsSchema,
  type SetRepositoryModelInput,
  type SetupStatus,
  toStoredStandards,
  updateSettingsInputSchema,
} from '@randbemerkung/core'
import type { InstallationWebhookEvent } from '@randbemerkung/github'
import { ReviewCheck } from './check'
import type { AppConfig } from './config'
import {
  DEMO_ACCOUNT,
  DEMO_INSTALLATION_ID,
  DEMO_REPOSITORY,
  DEMO_REPOSITORY_ID,
  DEMO_TITLES,
} from './demo'
import { canReview, InstallationAccess } from './installations'
import type { Logger } from './logger'
import type { ModelCatalog } from './models'
import { ReviewPublication } from './publication'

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
  private readonly access: InstallationAccess
  private readonly store: ReviewStore
  private readonly github: GitHubGateway
  private readonly runner: AgentRunner
  private readonly modelCatalog: ModelCatalog
  private readonly config: AppConfig
  private readonly logger: Logger
  private readonly now: () => Date
  private readonly newId: () => string

  constructor(options: ReviewServiceOptions) {
    this.access = new InstallationAccess(
      options.store,
      options.github,
      options.logger,
    )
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

  async getAuditPage(query: AuditQuery) {
    return this.store.getAuditPage(query)
  }

  async getSettings(): Promise<ReviewSettings> {
    return this.store.getSettings(this.defaultSettings())
  }

  async updateSettings(
    input: unknown,
    actor?: AuditActor,
  ): Promise<ReviewSettings> {
    const update = updateSettingsInputSchema.parse(input)
    const settings = reviewSettingsSchema.parse({
      ...(await this.getSettings()),
      ...update,
    })
    await this.store.saveSettings(settings, this.defaultSettings(), {
      actor: actor ?? null,
    })
    this.logger.info('settings_updated', {
      defaultModel: settings.defaultModel,
      checkName: settings.checkName,
      ...(actor ? { actor } : {}),
    })
    return settings
  }

  async listInstallations(): Promise<Installation[]> {
    return this.store.listInstallations()
  }

  async getSetupInstallationCounts(): Promise<SetupStatus['installations']> {
    // A reviewer switched from demo may still have the seeded approval.
    const active = (await this.store.listInstallations()).filter(
      ({ state, id, accountLogin }) =>
        state === 'active' &&
        !(id === DEMO_INSTALLATION_ID && accountLogin === DEMO_ACCOUNT),
    )
    return {
      active: active.length,
      allowed: active.filter(canReview).length,
    }
  }

  async listRepositoryModels(): Promise<RepositoryModel[]> {
    return this.store.listRepositoryModels()
  }

  async setRepositoryModel(
    input: SetRepositoryModelInput,
    actor?: AuditActor,
  ): Promise<RepositoryModel | null> {
    const repository = await this.store.setRepositoryModel(input, {
      actor: actor ?? null,
    })
    if (repository) {
      this.logger.info('repository_model_updated', {
        ...repository,
        ...(actor ? { actor } : {}),
      })
    }
    return repository
  }

  async setInstallationAllowed(
    id: number,
    allowed: boolean,
    actor?: AuditActor,
  ): Promise<Installation | null> {
    return this.access.setAllowed(id, allowed, actor)
  }

  async handleInstallationEvent(
    event: InstallationWebhookEvent,
  ): Promise<void> {
    await this.access.handle(event)
  }

  async handlePullRequestEvent(
    event: PullRequestEvent,
    demoAudit?: AuditContext,
  ): Promise<IngestionOutcome> {
    const actor = demoAudit?.actor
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
      ...(actor ? { actor } : {}),
    }

    if (!canReview(installation)) {
      this.logger.info('pr_ingestion_ignored', {
        ...logBase,
        reason: 'installation_not_allowed',
      })
      return { status: 'ignored', reason: 'installation_not_allowed' }
    }

    const repository = await this.store.saveRepository({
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

    const existing = await this.store.findLatestRunForPullRequest({
      installationId: event.installationId,
      repoFullName: event.repository.fullName,
      prNumber: event.pullRequest.number,
    })
    // A force-push back to an older commit must reconcile the intervening
    // review. A historical success on this SHA is not a duplicate delivery.
    if (
      existing?.headSha === event.pullRequest.headSha &&
      existing.status !== 'failed'
    ) {
      this.logger.info('pr_ingestion_deduplicated', {
        ...logBase,
        existingRunId: existing.id,
      })
      return { status: 'ignored', reason: 'duplicate_head' }
    }

    const run = await this.store.createReviewRun(
      {
        id: this.newId(),
        installationId: event.installationId,
        repoFullName: event.repository.fullName,
        prNumber: event.pullRequest.number,
        prTitle: event.pullRequest.title,
        prAuthor: event.pullRequest.authorLogin,
        headSha: event.pullRequest.headSha,
        baseSha: event.pullRequest.baseSha,
        trigger: decision.action,
        model: repository.model ?? settings.defaultModel,
      },
      demoAudit ? { kind: 'simulation', actor: demoAudit.actor } : undefined,
    )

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
      effectiveModel: null,
      error: null,
      checkConclusion: null,
      protectedMatches: [],
      requirements: [],
      standards: emptyStoredStandards(),
    })

    const check = new ReviewCheck(
      this.github,
      this.store,
      run,
      settings.checkName,
    )
    const access = this.access.begin(run.installationId)
    const publication = new ReviewPublication(
      this.github,
      this.store,
      run,
      settings,
      access.signal,
    )
    let stage = 'checking the pull request'
    try {
      if (run.reviewId !== null) throw new ReviewFailure('interrupted')
      const { pr: current } = await publication.requireCurrent()
      stage = 'opening the GitHub check'
      const { reused } = await check.start()
      access.signal.throwIfAborted()
      // A manual retry requests an actual review. Never replace an earlier
      // check on this head (including a failure) with a policy skip.
      if (!settings.reviewDocsOnly && run.trigger !== 'manual' && !reused) {
        stage = 'checking for documentation-only changes'
        if (await publication.canSkipDocumentation(current)) {
          stage = 'completing the documentation-only check'
          return await this.finishDocumentationSkip(run, check)
        }
      }
      const requirementContext = await this.loadRequirementContext(
        run,
        access.signal,
      )
      const standardsContext = await this.loadStandardsContext(
        run,
        current.repositoryId,
        access.signal,
      )
      const instructions = buildReviewInstructions({
        repository: run.repoFullName,
        pullRequestNumber: run.prNumber,
        title: run.prTitle,
        author: run.prAuthor,
        baseSha: run.baseSha,
        headSha: run.headSha,
        requirements: requirementContext,
        standards: standardsContext,
      })

      let effectiveModel: string | null = null
      stage = 'preparing the repository checkout'
      const rawResult = await this.github.withCheckoutToken(
        {
          installationId: run.installationId,
          repoFullName: run.repoFullName,
          repositoryId: current.repositoryId,
        },
        async (installationToken) => {
          if (!(await publication.allowed())) throw new ReviewFailure('blocked')
          stage = 'running the review agent'
          return this.runner.run(
            {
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
              installationToken,
              instructions,
              timeoutMs: this.config.agentTimeoutMs,
            },
            (model) => {
              effectiveModel = modelIdSchema.parse(model)
            },
            access.signal,
          )
        },
      )
      const parsed = reviewResultSchema.safeParse(rawResult)
      if (!parsed.success) throw new ReviewFailure('runnerOutput')
      const result = parsed.data
      stage = 'saving the review result'
      if (effectiveModel)
        await this.store.updateReviewRun(runId, { effectiveModel })

      stage = 'publishing the GitHub review'
      const published = await publication.publish(
        result,
        requirementContext,
        toStoredStandards(standardsContext),
      )
      const { verdict, conclusion, summary } = published
      access.signal.throwIfAborted()
      stage = 'completing the GitHub check'
      const completedCheck = await check.finish(
        conclusion,
        checkTitle(check.name, published),
        published.body,
      )

      stage = 'saving the completed review'
      const finished = await this.store.updateReviewRun(runId, {
        status: 'completed',
        verdict,
        summary,
        ...completedCheck,
        finishedAt: this.timestamp(),
        error: null,
      })

      this.logger.info('review_completed', {
        runId,
        repo: run.repoFullName,
        pr: run.prNumber,
        verdict,
        requestedModel: run.model,
        effectiveModel,
        reviewEvent: published.event,
        checkConclusion: conclusion,
        protectedMatches: published.protectedMatches.length,
        findings: result.findings.length,
        requirements: result.requirements?.length ?? 0,
        unanchoredFindings: published.unanchored,
        threadChanges: published.changes,
        suppressedComments: published.suppressed,
      })
      return finished
    } catch (error) {
      const message = access.signal.aborted
        ? 'Review cancelled because installation access was revoked'
        : formatError(error, stage)
      this.logger.error('review_failed', {
        runId,
        repo: run.repoFullName,
        pr: run.prNumber,
        error: message,
      })

      let failureCheck: RunPatch = {}
      try {
        if (await publication.allowed())
          failureCheck = await check.finish(
            'failure',
            `${check.name}: review did not complete`,
            `Review processing did not finish, so this check fails closed.\n\nError: ${message}`,
          )
      } catch (checkError) {
        this.logger.error('review_failure_check_failed', {
          runId,
          error: formatError(checkError, 'reporting a failed review'),
        })
      }

      return this.store.updateReviewRun(runId, {
        status: 'failed',
        error: message,
        finishedAt: this.timestamp(),
        ...failureCheck,
      })
    } finally {
      access.finish()
    }
  }

  // Requirement context enriches the prompt and review body; an unavailable
  // description or issue must never abort the code review itself.
  private async loadRequirementContext(
    run: ReviewRun,
    signal: AbortSignal,
  ): Promise<RequirementContext> {
    signal.throwIfAborted()
    if (!this.github.getPullRequestRequirementsContext)
      return emptyRequirementContext()
    try {
      const context = await this.github.getPullRequestRequirementsContext(run)
      signal.throwIfAborted()
      return context
    } catch {
      if (signal.aborted) signal.throwIfAborted()
      this.logger.warn('requirement_context_unavailable', {
        runId: run.id,
        repo: run.repoFullName,
        pr: run.prNumber,
      })
      return {
        sources: [],
        unavailable: [
          { label: 'PR description and linked issues', reason: 'fetch failed' },
        ],
      }
    }
  }

  // Standards come from the approved base revision via a separate read client;
  // failing to load optional rules never blocks the code review.
  private async loadStandardsContext(
    run: ReviewRun,
    repositoryId: number,
    signal: AbortSignal,
  ): Promise<ReviewStandardsContext> {
    signal.throwIfAborted()
    if (!this.github.getReviewStandards)
      return emptyStandardsContext(run.baseSha)
    try {
      const files = await this.github.listPullRequestFiles(
        run.installationId,
        run.repoFullName,
        run.prNumber,
      )
      signal.throwIfAborted()
      const context = await this.github.getReviewStandards(
        { ...run, baseSha: run.baseSha, repositoryId },
        files,
      )
      signal.throwIfAborted()
      return context
    } catch {
      if (signal.aborted) signal.throwIfAborted()
      this.logger.warn('review_standards_unavailable', {
        runId: run.id,
        repo: run.repoFullName,
        pr: run.prNumber,
      })
      return {
        ...emptyStandardsContext(run.baseSha),
        notes: ['Review standards could not be loaded from the base commit.'],
      }
    }
  }

  private async finishDocumentationSkip(run: ReviewRun, check: ReviewCheck) {
    const runId = run.id
    const summary =
      'Automatic review skipped because only documentation changed. No agent ran and no verdict was issued.'
    const completedCheck = await check.finish(
      'neutral',
      `${check.name}: documentation only`,
      summary,
    )
    const skipped = await this.store.updateReviewRun(runId, {
      status: 'skipped',
      summary,
      ...completedCheck,
      finishedAt: this.timestamp(),
    })
    this.logger.info('review_skipped', {
      runId,
      repo: run.repoFullName,
      pr: run.prNumber,
      reason: 'documentation_only',
    })
    return skipped
  }

  async createRetry(
    runId: string,
    actor?: AuditActor,
  ): Promise<ReviewRun | null> {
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
    const run = await this.store.createReviewRun(input, {
      kind: 'retry',
      sourceRunId: source.id,
      actor: actor ?? null,
    })
    this.logger.info('review_retry_queued', {
      sourceRunId: source.id,
      runId: run.id,
      repo: run.repoFullName,
      pr: run.prNumber,
      ...(actor ? { actor } : {}),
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
    const allowedInstallations = installations.filter(canReview).length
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
      accountLogin: DEMO_ACCOUNT,
      accountType: 'Organization',
    })
    await this.store.setInstallationAllowed(DEMO_INSTALLATION_ID, true)
    this.logger.info('demo_installation_ready', {
      installationId: DEMO_INSTALLATION_ID,
    })
  }

  async simulateDemoPullRequest(
    input: DemoSimulateInput = {},
    audit?: AuditContext,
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
      account: { login: DEMO_ACCOUNT, type: 'Organization' },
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
    return this.handlePullRequestEvent(event, audit)
  }
}

function checkTitle(checkName: string, decision: ReviewDecision): string {
  if (decision.event === 'APPROVE') return `${checkName}: approved`
  if (decision.event === 'REQUEST_CHANGES')
    return `${checkName}: changes requested`
  if (decision.conclusion === 'action_required')
    return `${checkName}: human approval required`
  if (decision.conclusion === 'failure')
    return `${checkName}: severity threshold reached`
  if (decision.verdict === 'request_changes')
    return `${checkName}: changes suggested`
  return `${checkName}: notes posted`
}

function formatError(error: unknown, stage: string): string {
  if (error instanceof ReviewFailure) return error.message
  const status =
    error instanceof Error && 'status' in error ? error.status : null
  const suffix =
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
      ? ` (HTTP ${status})`
      : ''
  return `Review failed while ${stage}${suffix}.`
}
