import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import {
  AUDIT_PAGE_SIZE,
  type CreateReviewRunInput,
  REVIEW_SETTINGS_DEFAULTS,
} from '@randbemerkung/core'
import { openDatabase } from './database'
import { createReviewStore } from './store'

const audit = {
  actor: { id: 'admin-1', email: 'admin@example.test', role: 'admin' as const },
}
const defaults = {
  ...REVIEW_SETTINGS_DEFAULTS,
  defaultModel: 'configured-default',
}
const run: CreateReviewRunInput = {
  id: 'run-2',
  installationId: 1,
  repoFullName: 'org/repo',
  prNumber: 8,
  prTitle: 'Private PR title',
  prAuthor: 'author',
  headSha: 'head',
  baseSha: 'base',
  trigger: 'manual',
  model: 'model-a',
}

it('rolls back every dashboard write when the audit insert fails', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  await store.upsertInstallation({
    id: 1,
    accountLogin: 'org',
    accountType: 'Organization',
  })
  await store.setInstallationAllowed(1, true)
  await store.saveRepository({
    id: 2,
    installationId: 1,
    fullName: 'org/repo',
    private: true,
  })
  opened.sqlite.exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON audit_events
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`)
  await assert.rejects(
    store.setInstallationAllowed(1, false, audit),
    /audit unavailable/,
  )
  assert.equal((await store.getInstallation(1))?.allowed, true)
  await assert.rejects(
    store.setRepositoryModel(
      { repositoryId: 2, installationId: 1, model: 'other' },
      audit,
    ),
    /audit unavailable/,
  )
  assert.equal((await store.listRepositoryModels())[0]?.model, null)
  await assert.rejects(
    store.saveSettings({ ...defaults, reviewForks: true }, defaults, audit),
    /audit unavailable/,
  )
  assert.deepEqual(await store.getSettings(defaults), defaults)
  await assert.rejects(
    store.createReviewRun(run, {
      ...audit,
      kind: 'retry',
      sourceRunId: 'run-1',
    }),
    /audit unavailable/,
  )
  assert.equal(await store.countRuns(), 0)
  assert.deepEqual(await store.getAuditPage({}), {
    events: [],
    nextBefore: null,
  })
})

it('preserves audit history on disk and pages by ID despite tied timestamps and new writes', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'rb-audit-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'reviewer.sqlite')
  const opened = openDatabase(file)
  const store = createReviewStore(
    opened.db,
    () => new Date('2026-01-01T00:00:00Z'),
  )
  try {
    for (let i = 1; i <= AUDIT_PAGE_SIZE + 1; i++) {
      await store.saveSettings(
        {
          ...defaults,
          checkName: `Check ${i}`,
          maxInlineComments: i,
          failCheckSeverity: 'minor',
        },
        defaults,
        audit,
      )
    }
  } finally {
    opened.close()
  }
  const restarted = openDatabase(file)
  t.after(() => restarted.close())
  const reader = createReviewStore(restarted.db)
  const saved = await reader.getSettings(defaults)
  assert.equal(saved.maxInlineComments, AUDIT_PAGE_SIZE + 1)
  assert.equal(saved.failCheckSeverity, 'minor')
  const page = await reader.getAuditPage({})
  assert.equal(page.events.length, AUDIT_PAGE_SIZE)
  assert.equal(page.nextBefore, 2)
  assert.deepEqual(
    page.events.map((event) => event.id),
    Array.from({ length: AUDIT_PAGE_SIZE }, (_, i) => AUDIT_PAGE_SIZE + 1 - i),
  )
  await reader.createReviewRun(run, {
    kind: 'retry',
    sourceRunId: 'run-1',
    actor: null,
  })
  const oldest = await reader.getAuditPage({ before: page.nextBefore })
  assert.equal(oldest.nextBefore, null)
  assert.deepEqual(oldest.events, [
    {
      id: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      actor: audit.actor,
      action: {
        kind: 'settings',
        previous: defaults,
        settings: {
          ...defaults,
          checkName: 'Check 1',
          maxInlineComments: 1,
          failCheckSeverity: 'minor',
        },
      },
    },
  ])
  const latest = (await reader.getAuditPage({})).events[0]
  assert.equal(latest?.actor, null)
  assert.deepEqual(latest?.action, {
    kind: 'retry',
    sourceRunId: 'run-1',
    runId: 'run-2',
    repoFullName: 'org/repo',
    prNumber: 8,
  })
})

it('keeps reviews enabled for legacy settings and reads old audit snapshots', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  const legacy = {
    defaultModel: 'old-model',
    checkName: 'Legacy review',
    blockOnRequestChanges: true,
    reviewDrafts: true,
    reviewForks: false,
    reviewBots: false,
  }
  const timestamp = '2026-01-01T00:00:00.000Z'
  opened.sqlite
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('review_settings', ?, ?)",
    )
    .run(JSON.stringify(legacy), timestamp)
  opened.sqlite
    .prepare('INSERT INTO audit_events (created_at, action) VALUES (?, ?)')
    .run(
      timestamp,
      JSON.stringify({ kind: 'settings', previous: legacy, settings: legacy }),
    )

  const expected = {
    ...REVIEW_SETTINGS_DEFAULTS,
    ...legacy,
    reviewDocsOnly: true,
  }
  assert.deepEqual(await store.getSettings(defaults), expected)
  const disabled = {
    ...expected,
    reviewDocsOnly: false,
    minInlineSeverity: 'major',
    requestChangesSeverity: 'minor',
    failCheckSeverity: 'blocker',
    maxInlineComments: 0,
  } as const
  await store.saveSettings(disabled, defaults, audit)
  assert.deepEqual(await store.getSettings(defaults), disabled)
  assert.deepEqual(
    (await store.getAuditPage({})).events.map((event) => event.action),
    [
      { kind: 'settings', previous: expected, settings: disabled },
      { kind: 'settings', previous: expected, settings: expected },
    ],
  )
})
