import type {
  AuditAction,
  AuditActor,
  CheckConclusion,
  DiffSide,
  FindingSeverity,
  InstallationState,
  ProtectedMatch,
  RequirementItem,
  ReviewVerdict,
  RunStatus,
  RunTrigger,
  StoredReviewStandards,
} from '@randbemerkung/core'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const installations = sqliteTable('installations', {
  id: integer('id').primaryKey(),
  accountLogin: text('account_login').notNull(),
  accountType: text('account_type').notNull().default('User'),
  state: text('state').$type<InstallationState>().notNull().default('active'),
  allowed: integer('allowed', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const repositories = sqliteTable(
  'repositories',
  {
    id: integer('id').primaryKey(),
    installationId: integer('installation_id')
      .notNull()
      .references(() => installations.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    model: text('model'),
    private: integer('private', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('repositories_installation_idx').on(table.installationId)],
)

export const reviewRuns = sqliteTable(
  'review_runs',
  {
    sequence: integer('sequence').primaryKey({ autoIncrement: true }),
    id: text('id').notNull().unique(),
    installationId: integer('installation_id').notNull(),
    repoFullName: text('repo_full_name').notNull(),
    prNumber: integer('pr_number').notNull(),
    prTitle: text('pr_title').notNull(),
    prAuthor: text('pr_author').notNull(),
    headSha: text('head_sha').notNull(),
    baseSha: text('base_sha').notNull(),
    trigger: text('trigger').$type<RunTrigger>().notNull(),
    status: text('status').$type<RunStatus>().notNull(),
    verdict: text('verdict').$type<ReviewVerdict>(),
    summary: text('summary'),
    model: text('model').notNull(),
    effectiveModel: text('effective_model'),
    checkName: text('check_name'),
    checkRunId: integer('check_run_id'),
    checkConclusion: text('check_conclusion').$type<CheckConclusion>(),
    protectedMatches: text('protected_matches', { mode: 'json' }).$type<
      ProtectedMatch[]
    >(),
    requirements: text('requirements', { mode: 'json' }).$type<
      RequirementItem[]
    >(),
    standards: text('review_standards', {
      mode: 'json',
    }).$type<StoredReviewStandards>(),
    reviewId: integer('review_id'),
    reviewUrl: text('review_url'),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('review_runs_status_idx').on(table.status),
    index('review_runs_head_idx').on(
      table.repoFullName,
      table.prNumber,
      table.headSha,
    ),
    index('review_runs_created_idx').on(table.createdAt),
  ],
)

export const reviewFindings = sqliteTable(
  'review_findings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: text('run_id')
      .notNull()
      .references(() => reviewRuns.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    line: integer('line').notNull(),
    startLine: integer('start_line'),
    side: text('side').$type<DiffSide>().notNull(),
    severity: text('severity').$type<FindingSeverity>().notNull(),
    title: text('title'),
    body: text('body').notNull(),
    anchored: integer('anchored', { mode: 'boolean' }).notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('review_findings_run_idx').on(table.runId)],
)

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
})

// No foreign keys to mutable resources. History survives renames and deletion.
export const auditEvents = sqliteTable('audit_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: text('created_at').notNull(),
  actor: text('actor', { mode: 'json' }).$type<AuditActor>(),
  action: text('action', { mode: 'json' }).$type<AuditAction>().notNull(),
})
