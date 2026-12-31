import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { AnchoredFinding, ReviewThread } from '@randbemerkung/core'
import { planReviewThreads } from './threads'

const entry: AnchoredFinding = {
  finding: {
    path: 'session.ts',
    line: 9,
    side: 'RIGHT',
    title: 'Check expiry',
    severity: 'major',
    body: 'The expiry is ignored.',
  },
  anchored: true,
  lineText: 'return session.user',
}

function prior(fields: Partial<ReviewThread> = {}): ReviewThread {
  const comment = planReviewThreads([entry], [], true).comments[0]
  assert.ok(comment)
  return {
    ...comment,
    id: 'thread-1',
    commentId: 'comment-1',
    originalLine: comment.line,
    outdated: false,
    resolved: false,
    hasReplies: false,
    canUpdate: true,
    canResolve: true,
    ...fields,
  }
}

it('keeps moved findings on their existing live discussion, updating only changed wording', () => {
  const existing = prior({ line: 16 })
  const moved = { ...entry, finding: { ...entry.finding, line: 16 } }
  const same = planReviewThreads([moved], [existing], true)
  assert.deepEqual(same, {
    comments: [],
    changes: [],
    overflow: [],
    suppressed: 1,
  })
  const changed = {
    ...moved,
    finding: { ...moved.finding, body: 'Return only if still valid.' },
  }
  const revised = planReviewThreads([changed], [existing], true)
  assert.equal(revised.comments.length, 0)
  const update = revised.changes[0]
  assert.ok(update?.kind === 'update')
  assert.equal(update.thread.commentId, existing.commentId)
  assert.match(update.body, /Return only if still valid/)
  for (const flags of [
    { resolved: true },
    { hasReplies: true },
    { canUpdate: false },
  ]) {
    const plan = planReviewThreads([changed], [{ ...existing, ...flags }], true)
    assert.deepEqual(plan, {
      comments: [],
      changes: [],
      overflow: [],
      suppressed: 1,
    })
  }
})

it('re-anchors outdated findings after a rename, preserving resolved and replied-to threads', () => {
  const old = prior({ outdated: true, line: null })
  const next = {
    ...entry,
    previousFilename: 'session.ts',
    finding: { ...entry.finding, path: 'api/session.ts', line: 30 },
  }
  const plan = planReviewThreads([next], [old], true)
  assert.equal(plan.comments[0]?.path, 'api/session.ts')
  assert.equal(plan.comments[0]?.line, 30)
  assert.deepEqual(plan.changes, [{ kind: 'resolve', thread: old }])
  for (const flags of [
    { resolved: true },
    { hasReplies: true },
    { canResolve: false },
  ]) {
    const guarded = planReviewThreads([next], [{ ...old, ...flags }], true)
    assert.deepEqual(guarded, {
      comments: [],
      changes: [],
      overflow: [],
      suppressed: 1,
    })
  }
})

it('retires only outdated, unanswered and tagged findings after a complete review', () => {
  const outdated = prior({ outdated: true, line: null })
  assert.deepEqual(planReviewThreads([], [outdated], true).changes, [
    { kind: 'resolve', thread: outdated },
  ])
  assert.deepEqual(planReviewThreads([], [outdated], false).changes, [])
  const guarded = [
    prior(),
    prior({ outdated: true, body: 'unrelated discussion' }),
    prior({ outdated: true, hasReplies: true }),
    prior({ outdated: true, resolved: true }),
    prior({ outdated: true, canResolve: false }),
  ]
  assert.deepEqual(planReviewThreads([], guarded, true).changes, [])
})

it('deduplicates repeated findings without hiding another occurrence or a different issue', () => {
  const otherLine = { ...entry, finding: { ...entry.finding, line: 14 } }
  const otherIssue = {
    ...entry,
    finding: { ...entry.finding, title: 'Authenticate the caller' },
  }
  const otherSide = {
    ...entry,
    finding: { ...entry.finding, side: 'LEFT' as const },
  }
  const plan = planReviewThreads(
    [entry, entry, otherLine, otherIssue, otherSide],
    [prior({ resolved: true })],
    true,
  )
  assert.equal(plan.comments.length, 3)
  assert.equal(plan.suppressed, 2)
  assert.equal(plan.changes.length, 0)
  const repeated = planReviewThreads(
    [entry, entry],
    [prior({ resolved: true, outdated: true, line: null })],
    true,
  )
  assert.equal(repeated.comments.length, 0)
  const ambiguous = planReviewThreads(
    [entry, otherLine],
    [prior({ resolved: true, outdated: true, line: null })],
    true,
  )
  assert.equal(ambiguous.comments.length, 2)
  const newCode = planReviewThreads(
    [{ ...entry, lineText: 'return other.user' }],
    [prior({ resolved: true, outdated: true, line: null })],
    true,
  )
  assert.equal(newCode.comments.length, 1)
})

it('counts only new threads and keeps a moved discussion open if the cap prevents replacement', () => {
  const live = prior()
  const next = {
    ...entry,
    finding: { ...entry.finding, line: 11, title: 'Other issue' },
  }
  const limited = planReviewThreads([entry, next], [live], true, 1)
  assert.equal(limited.comments[0]?.line, 11)
  assert.equal(limited.suppressed, 1)
  assert.deepEqual(limited.overflow, [])

  const moved = prior({ outdated: true, line: null })
  const bodyOnly = planReviewThreads([entry, entry], [moved], true, 0)
  assert.deepEqual(bodyOnly.overflow, [entry.finding])
  assert.deepEqual(bodyOnly.comments, [])
  assert.deepEqual(bodyOnly.changes, [])
})
