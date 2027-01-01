import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  REVIEW_SETTINGS_DEFAULTS as defaults,
  type FindingSeverity,
  type ReviewResult,
  reviewResultSchema,
  reviewSettingsSchema,
} from './review'
import { decideReview } from './review-policy'

function review(severity: FindingSeverity): ReviewResult {
  return {
    verdict: 'approve',
    summary: 'Agent recommendation.',
    findings: [
      { path: 'a.ts', line: 1, side: 'RIGHT', severity, body: 'Example' },
    ],
  }
}

it('applies each severity threshold inclusively, regardless of inline settings', () => {
  const levels = ['nit', 'minor', 'major', 'blocker'] as const
  for (const [rank, severity] of levels.entries()) {
    for (const [requestAt, requestChangesSeverity] of levels.entries()) {
      for (const [failAt, failCheckSeverity] of levels.entries()) {
        const decision = decideReview(review(severity), {
          ...defaults,
          requestChangesSeverity,
          failCheckSeverity,
          minInlineSeverity: 'blocker',
          maxInlineComments: 0,
        })
        assert.equal(
          decision.event,
          rank >= requestAt
            ? 'REQUEST_CHANGES'
            : rank >= failAt
              ? 'COMMENT'
              : 'APPROVE',
        )
        assert.equal(
          decision.conclusion,
          rank >= failAt ? 'failure' : 'success',
        )
        assert.equal(
          decision.verdict === 'approve',
          rank < Math.min(requestAt, failAt),
        )
      }
    }
  }
})

it('preserves explicit objections and never turns a comment into an approval', () => {
  const clean = { summary: 'No inline issues.', findings: [] }
  const objection = decideReview(
    { ...clean, verdict: 'request_changes' },
    defaults,
  )
  assert.equal(objection.event, 'REQUEST_CHANGES')
  assert.equal(objection.conclusion, 'failure')
  const note = decideReview({ ...clean, verdict: 'comment' }, defaults)
  assert.equal(note.event, 'COMMENT')
  assert.equal(note.conclusion, 'success')
  const approval = decideReview(
    { ...clean, verdict: 'approve' },
    {
      ...defaults,
      failCheckSeverity: 'nit',
      requestChangesSeverity: 'nit',
    },
  )
  assert.equal(approval.event, 'APPROVE')
})

it('keeps blocking findings advisory without granting approval when enforcement is off', () => {
  for (const verdict of ['approve', 'comment', 'request_changes'] as const) {
    const decision = decideReview(
      { ...review('blocker'), verdict },
      {
        ...defaults,
        blockOnRequestChanges: false,
      },
    )
    assert.equal(decision.verdict, 'request_changes')
    assert.equal(decision.event, 'COMMENT')
    assert.equal(decision.conclusion, 'success')
  }
})

it('withholds approval on protected paths while keeping review and findings active', () => {
  const matches = [
    { path: '.github/workflows/ci.yml', pattern: '.github/workflows/**' },
  ]
  const decision = decideReview(review('nit'), defaults, matches)
  assert.equal(decision.verdict, 'comment')
  assert.equal(decision.event, 'COMMENT')
  assert.equal(decision.conclusion, 'action_required')
  assert.match(decision.summary, /Human approval required/)
  assert.match(decision.summary, /\.github\/workflows\/ci\.yml/)
  assert.match(decision.summary, /matched `\.github\/workflows\/\*\*`/)

  // Explicit agent comments also never become approvals and keep action_required.
  const comment = decideReview(
    { ...review('nit'), verdict: 'comment' },
    defaults,
    matches,
  )
  assert.equal(comment.event, 'COMMENT')
  assert.equal(comment.conclusion, 'action_required')
})

it('enforces protected paths in advisory mode and preserves stronger finding outcomes', () => {
  const matches = [{ path: 'CODEOWNERS', pattern: '**/CODEOWNERS' }]
  const advisory = decideReview(
    review('blocker'),
    { ...defaults, blockOnRequestChanges: false },
    matches,
  )
  assert.equal(advisory.verdict, 'request_changes')
  assert.equal(advisory.event, 'COMMENT')
  assert.equal(advisory.conclusion, 'action_required')

  const blocking = decideReview(review('blocker'), defaults, matches)
  assert.equal(blocking.verdict, 'request_changes')
  assert.equal(blocking.event, 'REQUEST_CHANGES')
  assert.equal(blocking.conclusion, 'failure')

  const failOnly = decideReview(
    review('minor'),
    {
      ...defaults,
      requestChangesSeverity: 'blocker',
      failCheckSeverity: 'minor',
    },
    matches,
  )
  assert.equal(failOnly.event, 'COMMENT')
  assert.equal(failOnly.conclusion, 'failure')
})

it('ignores protected matches when protected paths are disabled or absent', () => {
  const matches = [{ path: 'CODEOWNERS', pattern: '**/CODEOWNERS' }]
  const disabled = decideReview(
    review('nit'),
    { ...defaults, protectedPaths: [] },
    matches,
  )
  assert.equal(disabled.event, 'APPROVE')
  assert.equal(disabled.conclusion, 'success')
  const untouched = decideReview(review('nit'), defaults, [])
  assert.equal(untouched.event, 'APPROVE')
})

it('rejects missing severities and malformed severity settings', () => {
  const input = review('blocker')
  assert.equal(
    reviewResultSchema.safeParse({
      ...input,
      findings: [{ ...input.findings[0], severity: undefined }],
    }).success,
    false,
  )
  for (const patch of [
    { minInlineSeverity: 'low' },
    { requestChangesSeverity: 'off' },
    { failCheckSeverity: '' },
    { protectedPaths: undefined },
    { protectedPaths: ['!src/**'] },
    ...[-1, 51, 1.5, '5', null].map((maxInlineComments) => ({
      maxInlineComments,
    })),
  ]) {
    assert.equal(
      reviewSettingsSchema.safeParse({ ...defaults, ...patch }).success,
      false,
    )
  }
})
