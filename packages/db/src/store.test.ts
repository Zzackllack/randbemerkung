import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { CreateReviewRunInput } from '@randbemerkung/core'
import { openDatabase } from './database'
import { createReviewStore } from './store'

const run: CreateReviewRunInput = {
  id: 'first',
  installationId: 42,
  repoFullName: 'acme/widgets',
  prNumber: 7,
  prTitle: 'Change session handling',
  prAuthor: 'dev',
  headSha: 'head',
  baseSha: 'base',
  trigger: 'opened',
  model: 'test',
}

it('reuses the latest recorded check only in the same installation, PR, head and name', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  await store.createReviewRun(run)
  const target = { ...run, checkName: 'Review' }
  await store.updateReviewRun(run.id, { checkRunId: 98 })
  assert.equal(
    await store.findCheckRunId(target),
    null,
    'legacy checks have no verified name',
  )
  await store.updateReviewRun(run.id, { checkName: 'Review', status: 'failed' })
  assert.equal(await store.findCheckRunId(target), 98)
  for (const [index, other] of [
    { installationId: 43 },
    { repoFullName: 'other/widgets' },
    { prNumber: 8 },
    { headSha: 'another' },
    { checkName: 'Another name' },
  ].entries()) {
    const input = { ...target, ...other, id: `other-${index}` }
    await store.createReviewRun(input)
    await store.updateReviewRun(input.id, {
      checkName: input.checkName,
      checkRunId: 200 + index,
    })
    assert.equal(await store.findCheckRunId(input), 200 + index)
    assert.equal(await store.findCheckRunId(target), 98)
  }
  await store.createReviewRun({ ...run, id: 'retry' })
  assert.equal(await store.findCheckRunId(target), 98)
  await store.updateReviewRun('retry', { checkName: 'Review', checkRunId: 215 })
  assert.equal(await store.findCheckRunId(target), 215)
  assert.equal((await store.findLatestRunForPullRequest(run))?.id, 'retry')
  assert.equal(
    (await store.findLatestRunForPullRequest({ ...run, installationId: 43 }))
      ?.id,
    'other-0',
  )
})

it('keeps models on rename, clears them on transfer and rejects stale writes', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  for (const id of [42, 43]) {
    await store.upsertInstallation({
      id,
      accountLogin: 'acme',
      accountType: 'Organization',
    })
    await store.setInstallationAllowed(id, true)
  }
  const repo = {
    id: 100,
    installationId: 42,
    fullName: 'acme/widgets',
    private: true,
  }
  const choice = { installationId: 42, repositoryId: 100, model: 'go-special' }
  assert.equal((await store.saveRepository(repo)).model, null)
  assert.deepEqual(await store.setRepositoryModel(choice, { actor: null }), {
    ...choice,
    fullName: repo.fullName,
  })
  const renamed = await store.saveRepository({
    ...repo,
    fullName: 'acme/tools',
  })
  assert.deepEqual(renamed, { ...choice, fullName: 'acme/tools' })

  // A new repo can reuse the old name without inheriting the old policy.
  const replacement = await store.saveRepository({ ...repo, id: 101 })
  assert.equal(replacement.model, null)
  assert.deepEqual(await store.listRepositoryModels(), [renamed, replacement])
  const transferred = await store.saveRepository({
    ...repo,
    installationId: 43,
    fullName: 'other/tools',
  })
  assert.equal(transferred.model, null)
  assert.equal(await store.setRepositoryModel(choice, { actor: null }), null)
  assert.deepEqual(await store.listRepositoryModels(), [
    replacement,
    transferred,
  ])
})

it('persists protected match evidence and action_required conclusions', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  const created = await store.createReviewRun(run)
  assert.deepEqual(created.protectedMatches, [])

  const matches = [
    { path: 'CODEOWNERS', pattern: '**/CODEOWNERS' },
    { path: 'infra/.token', pattern: 'infra/**' },
  ]
  const updated = await store.updateReviewRun(run.id, {
    protectedMatches: matches,
    checkConclusion: 'action_required',
  })
  assert.deepEqual(updated?.protectedMatches, matches)
  assert.equal(updated?.checkConclusion, 'action_required')
  assert.deepEqual(
    (await store.getReviewRunDetail(run.id))?.protectedMatches,
    matches,
  )

  // Rows written before the migration have NULL protected_matches.
  opened.sqlite
    .prepare('UPDATE review_runs SET protected_matches = NULL WHERE id = ?')
    .run(run.id)
  assert.deepEqual((await store.getReviewRun(run.id))?.protectedMatches, [])
})

it('persists requirement verification items and reads legacy NULL as empty', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  assert.deepEqual((await store.createReviewRun(run)).requirements, [])
  const requirements = [
    {
      requirement: 'Reject expired sessions',
      source: 'PR description',
      status: 'verified' as const,
      evidence: 'src/session.ts:12 checks exp; covered by session.test.ts',
    },
  ]
  const updated = await store.updateReviewRun(run.id, { requirements })
  assert.deepEqual(updated?.requirements, requirements)
  assert.deepEqual(
    (await store.getReviewRunDetail(run.id))?.requirements,
    requirements,
  )
  opened.sqlite
    .prepare('UPDATE review_runs SET requirements = NULL WHERE id = ?')
    .run(run.id)
  assert.deepEqual((await store.getReviewRun(run.id))?.requirements, [])
})

it('persists applied review standards metadata and defaults legacy NULL', async (t) => {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(opened.db)
  const created = await store.createReviewRun(run)
  assert.deepEqual(created.standards, {
    baseSha: null,
    rules: [],
    notes: [],
  })
  const standards = {
    baseSha: 'b'.repeat(40),
    rules: [
      {
        path: '.randbemerkung/rules.md',
        blobSha: 'c'.repeat(40),
        scope: '',
        matchedFiles: 2,
        truncated: false,
      },
    ],
    notes: [],
  }
  const updated = await store.updateReviewRun(run.id, { standards })
  assert.deepEqual(updated?.standards, standards)
  opened.sqlite
    .prepare('UPDATE review_runs SET review_standards = NULL WHERE id = ?')
    .run(run.id)
  assert.deepEqual((await store.getReviewRun(run.id))?.standards.rules, [])
})
