import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  boundRequirementText,
  extractLinkedIssueNumbers,
  ISSUE_BODY_LIMIT,
  MAX_LINKED_ISSUES,
  PR_BODY_LIMIT,
} from './requirements'
import { reviewResultSchema } from './review'

it('extracts closing keywords and same-repo URLs in order without duplicates', () => {
  const body = [
    'Resolves: #9 and Fixes #12.',
    'See https://github.com/acme/widgets/issues/34 (also ACME/WIDGETS/issues/12).',
    'Other repo: https://github.com/acme/other/issues/55 or acme/other#66.',
    'Closed #9 again, self PR #42, invalid #0 and #99999999999999.',
  ].join('\n')
  assert.deepEqual(
    extractLinkedIssueNumbers(body, 'acme/widgets', 42),
    [9, 12, 34],
  )
  assert.deepEqual(extractLinkedIssueNumbers(null, 'acme/widgets'), [])
})

it('caps linked issue references and bounds untrusted text', () => {
  const body = Array.from({ length: 20 }, (_, i) => `Fixes #${i + 1}`).join(' ')
  assert.deepEqual(
    extractLinkedIssueNumbers(body, 'acme/widgets'),
    [1, 2, 3, 4, 5, 6, 7, 8].slice(0, MAX_LINKED_ISSUES),
  )

  const bounded = boundRequirementText('hello\u0000 world\r\nend', 100)
  assert.deepEqual(bounded, { text: 'hello world\nend', truncated: false })
  const cut = boundRequirementText(
    'x'.repeat(PR_BODY_LIMIT + 50),
    PR_BODY_LIMIT,
  )
  assert.equal(cut.truncated, true)
  assert.equal(cut.text.length, PR_BODY_LIMIT)
  assert.ok(PR_BODY_LIMIT + MAX_LINKED_ISSUES * ISSUE_BODY_LIMIT < 60_000)
})

it('validates requirement items while keeping requirements optional', () => {
  const legacy = { verdict: 'approve', summary: 'OK', findings: [] }
  assert.deepEqual(reviewResultSchema.parse(legacy), legacy)

  const parsed = reviewResultSchema.parse({
    ...legacy,
    requirements: [
      {
        requirement: 'Reject expired sessions',
        source: 'issue #12',
        status: 'missing',
        evidence: 'src/session.ts:12 never checks exp',
      },
    ],
  })
  assert.equal(parsed.requirements?.[0]?.status, 'missing')

  for (const bad of [
    { status: 'approved' },
    { status: 'verified', evidence: '' },
    { requirement: 'x'.repeat(501) },
  ]) {
    assert.equal(
      reviewResultSchema.safeParse({
        ...legacy,
        requirements: [
          {
            requirement: 'R',
            source: 'PR description',
            status: 'verified',
            evidence: 'test',
            ...bad,
          },
        ],
      }).success,
      false,
    )
  }
  assert.equal(
    reviewResultSchema.safeParse({
      ...legacy,
      requirements: Array.from({ length: 51 }, (_, i) => ({
        requirement: `r${i}`,
        source: 'PR description',
        status: 'verified',
        evidence: 'e',
      })),
    }).success,
    false,
  )
})
