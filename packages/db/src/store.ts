import {
  type CreateReviewRunInput,
  type Installation,
  type InstallationRecord,
  type NewStoredFinding,
  type PullRequestKey,
  type RepositoryModel,
  type ReviewHead,
  type ReviewRun,
  type ReviewRunDetail,
  type ReviewSettings,
  type ReviewStore,
  type RunCounts,
  type RunPatch,
  type RunStatus,
  reviewSettingsSchema,
  type SetRepositoryModelInput,
  type StoredFinding,
} from '@randbemerkung/core'
import { and, count, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import type { AppDatabase } from './database'
import {
  installations,
  repositories,
  reviewFindings,
  reviewRuns,
  settings as settingsTable,
} from './schema'

const SETTINGS_KEY = 'review_settings'

const repositoryModelColumns = {
  installationId: repositories.installationId,
  repositoryId: repositories.id,
  fullName: repositories.fullName,
  model: repositories.model,
}

export function createReviewStore(
  db: AppDatabase,
  now: () => Date = () => new Date(),
): ReviewStore {
  return new SqliteReviewStore(db, now)
}

export class SqliteReviewStore implements ReviewStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private timestamp(): string {
    return this.now().toISOString()
  }

  async upsertInstallation(input: InstallationRecord): Promise<Installation> {
    const timestamp = this.timestamp()
    this.db
      .insert(installations)
      .values({
        id: input.id,
        accountLogin: input.accountLogin,
        accountType: input.accountType,
        state: input.state ?? 'active',
        allowed: false,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: installations.id,
        // A PR delivery must never undo a suspension. Deletion is terminal
        // for this ID and unsuspending requires fresh operator approval.
        setWhere:
          input.state === 'active'
            ? eq(installations.state, 'suspended')
            : ne(installations.state, 'deleted'),
        set: {
          ...(input.state ? { state: input.state, allowed: false } : {}),
          accountLogin: input.accountLogin,
          accountType: input.accountType,
          updatedAt: timestamp,
        },
      })
      .run()
    const installation = await this.getInstallation(input.id)
    if (!installation) throw new Error('Installation upsert did not persist')
    return installation
  }

  async getInstallation(id: number): Promise<Installation | null> {
    const row = this.db
      .select()
      .from(installations)
      .where(eq(installations.id, id))
      .get()
    return row ?? null
  }

  async listInstallations(): Promise<Installation[]> {
    return this.db
      .select()
      .from(installations)
      .orderBy(desc(installations.updatedAt))
      .all()
  }

  async setInstallationAllowed(
    id: number,
    allowed: boolean,
  ): Promise<Installation | null> {
    this.db
      .update(installations)
      .set({ allowed, updatedAt: this.timestamp() })
      .where(
        and(
          eq(installations.id, id),
          allowed ? eq(installations.state, 'active') : undefined,
        ),
      )
      .run()
    return this.getInstallation(id)
  }

  async saveRepository(input: {
    id: number
    installationId: number
    fullName: string
    private: boolean
  }): Promise<RepositoryModel> {
    const timestamp = this.timestamp()
    const repository = this.db
      .insert(repositories)
      .values({
        id: input.id,
        installationId: input.installationId,
        fullName: input.fullName,
        private: input.private,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: repositories.id,
        set: {
          // A rename keeps the override. A transfer or reinstall must not
          // carry the previous installation's model choice across.
          model: sql`case when ${repositories.installationId} = ${input.installationId} then ${repositories.model} else null end`,
          installationId: input.installationId,
          fullName: input.fullName,
          private: input.private,
          updatedAt: timestamp,
        },
      })
      .returning(repositoryModelColumns)
      .get()
    return repository
  }

  private allowedRepositories() {
    return inArray(
      repositories.installationId,
      this.db
        .select({ id: installations.id })
        .from(installations)
        .where(
          and(
            eq(installations.allowed, true),
            eq(installations.state, 'active'),
          ),
        ),
    )
  }

  async listRepositoryModels(): Promise<RepositoryModel[]> {
    return this.db
      .select(repositoryModelColumns)
      .from(repositories)
      .where(this.allowedRepositories())
      .orderBy(repositories.fullName, repositories.id)
      .all()
  }

  async setRepositoryModel(
    input: SetRepositoryModelInput,
  ): Promise<RepositoryModel | null> {
    // Check access and identity in the write itself, even for a stale UI.
    return (
      this.db
        .update(repositories)
        .set({ model: input.model, updatedAt: this.timestamp() })
        .where(
          and(
            eq(repositories.id, input.repositoryId),
            eq(repositories.installationId, input.installationId),
            this.allowedRepositories(),
          ),
        )
        .returning(repositoryModelColumns)
        .get() ?? null
    )
  }

  async createReviewRun(input: CreateReviewRunInput): Promise<ReviewRun> {
    this.db
      .insert(reviewRuns)
      .values({
        id: input.id,
        installationId: input.installationId,
        repoFullName: input.repoFullName,
        prNumber: input.prNumber,
        prTitle: input.prTitle,
        prAuthor: input.prAuthor,
        headSha: input.headSha,
        baseSha: input.baseSha,
        trigger: input.trigger,
        status: 'queued',
        model: input.model,
        createdAt: this.timestamp(),
      })
      .run()
    const run = await this.getReviewRun(input.id)
    if (!run) throw new Error('Review run insert did not persist')
    return run
  }

  async getReviewRun(id: string): Promise<ReviewRun | null> {
    const row = this.db
      .select()
      .from(reviewRuns)
      .where(eq(reviewRuns.id, id))
      .get()
    return row ? mapRun(row) : null
  }

  async getReviewRunDetail(id: string): Promise<ReviewRunDetail | null> {
    const run = await this.getReviewRun(id)
    if (!run) return null
    const findingRows = this.db
      .select()
      .from(reviewFindings)
      .where(eq(reviewFindings.runId, id))
      .orderBy(reviewFindings.path, reviewFindings.line, reviewFindings.id)
      .all()
    return {
      ...run,
      findings: findingRows.map(mapFinding),
    }
  }

  async listReviewRuns(options?: { limit?: number }): Promise<ReviewRun[]> {
    const requested = options?.limit ?? 100
    const limit = Math.min(Math.max(requested, 1), 500)
    return this.db
      .select()
      .from(reviewRuns)
      .orderBy(desc(reviewRuns.sequence))
      .limit(limit)
      .all()
      .map(mapRun)
  }

  async findLatestRunForPullRequest(
    input: PullRequestKey,
  ): Promise<ReviewRun | null> {
    const row = this.db
      .select()
      .from(reviewRuns)
      .where(forPullRequest(input))
      .orderBy(desc(reviewRuns.sequence))
      .get()
    return row ? mapRun(row) : null
  }

  async findCheckRunId(
    input: ReviewHead & { checkName: string },
  ): Promise<number | null> {
    // Look past the queued retry and failed attempts which never reached GitHub.
    // Legacy rows without a recorded name cannot safely identify this check.
    const row = this.db
      .select({ id: reviewRuns.checkRunId })
      .from(reviewRuns)
      .where(
        and(
          forPullRequest(input),
          eq(reviewRuns.headSha, input.headSha),
          eq(reviewRuns.checkName, input.checkName),
          isNotNull(reviewRuns.checkRunId),
        ),
      )
      .orderBy(desc(reviewRuns.sequence))
      .get()
    return row?.id ?? null
  }

  async updateReviewRun(
    id: string,
    patch: RunPatch,
  ): Promise<ReviewRun | null> {
    const values: Partial<typeof reviewRuns.$inferInsert> = {}
    for (const key of Object.keys(patch) as Array<keyof RunPatch>) {
      const value = patch[key]
      if (value !== undefined) {
        ;(values as Record<string, unknown>)[key] = value
      }
    }
    if (Object.keys(values).length > 0) {
      this.db.update(reviewRuns).set(values).where(eq(reviewRuns.id, id)).run()
    }
    return this.getReviewRun(id)
  }

  async replaceFindings(
    runId: string,
    findings: NewStoredFinding[],
  ): Promise<void> {
    const timestamp = this.timestamp()
    this.db.transaction((tx) => {
      tx.delete(reviewFindings).where(eq(reviewFindings.runId, runId)).run()
      if (findings.length > 0) {
        tx.insert(reviewFindings)
          .values(
            findings.map((finding) => ({
              runId,
              path: finding.path,
              line: finding.line,
              startLine: finding.startLine,
              side: finding.side,
              severity: finding.severity,
              title: finding.title,
              body: finding.body,
              anchored: finding.anchored,
              createdAt: timestamp,
            })),
          )
          .run()
      }
    })
  }

  async recoverRunningRuns(): Promise<number> {
    const result = this.db
      .update(reviewRuns)
      .set({ status: 'queued', startedAt: null, finishedAt: null, error: null })
      .where(eq(reviewRuns.status, 'running'))
      .run()
    return result.changes
  }

  async listRunIdsByStatus(status: RunStatus): Promise<string[]> {
    return this.db
      .select({ id: reviewRuns.id })
      .from(reviewRuns)
      .where(eq(reviewRuns.status, status))
      .orderBy(reviewRuns.sequence)
      .all()
      .map((row) => row.id)
  }

  async countRuns(): Promise<number> {
    const row = this.db.select({ value: count() }).from(reviewRuns).get()
    return row?.value ?? 0
  }

  async getRunCounts(): Promise<RunCounts> {
    const rows = this.db
      .select({ status: reviewRuns.status, value: count() })
      .from(reviewRuns)
      .groupBy(reviewRuns.status)
      .all()
    const counts: RunCounts = {
      total: 0,
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
    }
    for (const row of rows) {
      counts.total += row.value
      if (row.status in counts) {
        counts[row.status] = row.value
      }
    }
    return counts
  }

  async getSettings(defaults: ReviewSettings): Promise<ReviewSettings> {
    const row = this.db
      .select({ value: settingsTable.value })
      .from(settingsTable)
      .where(eq(settingsTable.key, SETTINGS_KEY))
      .get()
    if (!row) return defaults
    try {
      const stored: unknown = JSON.parse(row.value)
      const merged =
        stored && typeof stored === 'object' && !Array.isArray(stored)
          ? { ...defaults, ...stored }
          : defaults
      const parsed = reviewSettingsSchema.safeParse(merged)
      return parsed.success ? parsed.data : defaults
    } catch {
      return defaults
    }
  }

  async saveSettings(settings: ReviewSettings): Promise<void> {
    const valid = reviewSettingsSchema.parse(settings)
    this.db
      .insert(settingsTable)
      .values({
        key: SETTINGS_KEY,
        value: JSON.stringify(valid),
        updatedAt: this.timestamp(),
      })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { value: JSON.stringify(valid), updatedAt: this.timestamp() },
      })
      .run()
  }
}

function forPullRequest(input: PullRequestKey) {
  return and(
    eq(reviewRuns.installationId, input.installationId),
    eq(reviewRuns.repoFullName, input.repoFullName),
    eq(reviewRuns.prNumber, input.prNumber),
  )
}

function mapRun(row: typeof reviewRuns.$inferSelect): ReviewRun {
  return {
    id: row.id,
    installationId: row.installationId,
    repoFullName: row.repoFullName,
    prNumber: row.prNumber,
    prTitle: row.prTitle,
    prAuthor: row.prAuthor,
    headSha: row.headSha,
    baseSha: row.baseSha,
    trigger: row.trigger,
    status: row.status,
    verdict: row.verdict,
    summary: row.summary,
    model: row.model,
    effectiveModel: row.effectiveModel,
    checkName: row.checkName,
    checkRunId: row.checkRunId,
    checkConclusion: row.checkConclusion,
    reviewId: row.reviewId,
    reviewUrl: row.reviewUrl,
    error: row.error,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  }
}

function mapFinding(row: typeof reviewFindings.$inferSelect): StoredFinding {
  return {
    id: row.id,
    runId: row.runId,
    path: row.path,
    line: row.line,
    startLine: row.startLine,
    side: row.side,
    severity: row.severity,
    title: row.title,
    body: row.body,
    anchored: row.anchored,
    createdAt: row.createdAt,
  }
}
