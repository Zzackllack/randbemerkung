import assert from 'node:assert/strict'
import { it } from 'node:test'
import { fitRequirementContextBudget } from './requirements'
import {
  countRuleMatches,
  standardMatchesFile,
  standardScopeForPath,
  storedStandardsSchema,
} from './standards'

it('derives safe scope directories for root and nested rule files', () => {
  assert.equal(standardScopeForPath('.randbemerkung/rules.md'), '')
  assert.equal(
    standardScopeForPath('packages/api/.randbemerkung/rules.md'),
    'packages/api',
  )
  for (const bad of [
    '.randbemerkung/other.md',
    'README.md',
    '/.randbemerkung/rules.md',
    '../.randbemerkung/rules.md',
    'a/../.randbemerkung/rules.md',
    'packages\\api\\.randbemerkung\\rules.md',
  ]) {
    assert.equal(standardScopeForPath(bad), null, bad)
  }
})

it('matches changed files and rename endpoints within directory scopes only', () => {
  assert.equal(
    standardMatchesFile('', { filename: 'anything/at/all.ts' }),
    true,
  )
  assert.equal(
    standardMatchesFile('packages/api', {
      filename: 'packages/api/src/a.ts',
    }),
    true,
  )
  // Sibling directory sharing a prefix string must not match.
  assert.equal(
    standardMatchesFile('packages/api', {
      filename: 'packages/api-client/src/a.ts',
    }),
    false,
  )
  // Moving a file out of a scoped directory still applies that directory's policy.
  assert.equal(
    standardMatchesFile('packages/api', {
      filename: 'docs/a.md',
      previousFilename: 'packages/api/a.ts',
    }),
    true,
  )
  const counts = countRuleMatches(
    [
      '.randbemerkung/rules.md',
      'packages/api/.randbemerkung/rules.md',
      'unused/.randbemerkung/rules.md',
    ],
    [
      { filename: 'packages/api/a.ts', status: 'modified' },
      { filename: 'src/b.ts', status: 'modified' },
    ],
  )
  assert.deepEqual(Object.fromEntries(counts), {
    '.randbemerkung/rules.md': 2,
    'packages/api/.randbemerkung/rules.md': 1,
  })
})

it('bounds combined requirement text budget without losing provenance labels', () => {
  const fitted = fitRequirementContextBudget(
    {
      sources: [
        {
          kind: 'pr_body',
          label: 'PR description',
          title: 'PR',
          text: 'a'.repeat(6000),
          truncated: false,
        },
        {
          kind: 'issue',
          label: 'issue #2',
          number: 2,
          title: 'two',
          text: 'b'.repeat(6000),
          truncated: false,
        },
        {
          kind: 'issue',
          label: 'issue #3',
          number: 3,
          title: 'three',
          text: 'c'.repeat(100),
          truncated: false,
        },
      ],
      unavailable: [{ label: 'issue #1', reason: 'not found (HTTP 404)' }],
    },
    10_000,
  )
  assert.equal(fitted.sources.length, 2)
  assert.equal(fitted.sources[1]?.text.length, 4000)
  assert.equal(fitted.sources[1]?.truncated, true)
  assert.deepEqual(fitted.unavailable, [
    { label: 'issue #1', reason: 'not found (HTTP 404)' },
    { label: 'issue #3', reason: 'omitted to fit prompt size budget' },
  ])
})

it('validates stored standards metadata shape', () => {
  assert.equal(
    storedStandardsSchema.safeParse({
      baseSha: 'a'.repeat(40),
      rules: [
        {
          path: '.randbemerkung/rules.md',
          blobSha: 'b'.repeat(40),
          scope: '',
          matchedFiles: 3,
          truncated: false,
        },
      ],
      notes: [],
    }).success,
    true,
  )
})
