import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { GitHubPullRequestFile } from './ports'
import {
  DEFAULT_PROTECTED_PATHS,
  findProtectedMatches,
  MAX_PROTECTED_MATCHES,
  protectedPathsSchema,
} from './protected-paths'

function file(
  filename: string,
  extra: Partial<GitHubPullRequestFile> = {},
): GitHubPullRequestFile {
  return { filename, status: 'modified', ...extra }
}

it('protects ownership, workflow and review-policy files by default', () => {
  const paths = [
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'packages/api/CODEOWNERS',
    '.github/workflows/deploy.yml',
    '.github/actions/setup/action.yml',
    '.github/rulesets/main.json',
    '.github/settings.yml',
    '.randbemerkung.yml',
    '.randbemerkung.yaml',
    '.randbemerkung.json',
  ]
  for (const path of paths) {
    const matches = findProtectedMatches([file(path)], DEFAULT_PROTECTED_PATHS)
    assert.ok(matches.length > 0, `expected ${path} to be protected`)
    assert.equal(matches[0]?.path, path)
  }
  assert.deepEqual(
    findProtectedMatches(
      [file('src/index.ts'), file('README.md')],
      DEFAULT_PROTECTED_PATHS,
    ),
    [],
  )
})

it('matches dotfiles, both rename endpoints and treats file names literally', () => {
  const patterns = ['infra/**', '*.secret']
  assert.equal(findProtectedMatches([file('infra/.token')], patterns).length, 1)
  assert.equal(findProtectedMatches([file('.secret')], patterns).length, 1)

  const movedOut = findProtectedMatches(
    [
      file('docs/runbook.md', {
        status: 'renamed',
        previousFilename: 'infra/main.tf',
      }),
    ],
    patterns,
  )
  assert.deepEqual(movedOut, [{ path: 'infra/main.tf', pattern: 'infra/**' }])

  const movedIn = findProtectedMatches(
    [
      file('infra/new.tf', {
        status: 'renamed',
        previousFilename: 'docs/new.tf',
      }),
    ],
    patterns,
  )
  assert.deepEqual(movedIn, [{ path: 'infra/new.tf', pattern: 'infra/**' }])

  // Metacharacters in an attacker-chosen file name never act as a glob.
  assert.deepEqual(
    findProtectedMatches([file('infra/[ab].tf')], ['infra/a.tf']),
    [],
  )
  assert.deepEqual(findProtectedMatches([file('infra/a.tf')], ['infra/a.tf']), [
    { path: 'infra/a.tf', pattern: 'infra/a.tf' },
  ])
})

it('deduplicates and bounds stored match evidence', () => {
  const files = Array.from({ length: 250 }, (_, index) =>
    file(`infra/${index}.tf`),
  )
  const matches = findProtectedMatches(files, [
    'infra/**',
    'infra/*.tf',
    'infra/**',
  ])
  assert.equal(matches.length, MAX_PROTECTED_MATCHES)
  assert.equal(
    new Set(matches.map((m) => `${m.path}:${m.pattern}`)).size,
    MAX_PROTECTED_MATCHES,
  )
  assert.deepEqual(findProtectedMatches(files, []), [])
})

it('rejects negated, escaping and oversized patterns', () => {
  for (const invalid of [
    '',
    '  ',
    '!src/**',
    '/abs/path',
    '../outside',
    'src/../escape',
    'src\\win',
    'src/\nnewline',
    'x'.repeat(201),
  ]) {
    assert.equal(
      protectedPathsSchema.safeParse([invalid]).success,
      false,
      invalid,
    )
  }
  assert.equal(
    protectedPathsSchema.safeParse(Array.from({ length: 101 }, () => 'a'))
      .success,
    false,
  )
  assert.equal(
    protectedPathsSchema.safeParse(['**/CODEOWNERS', 'packages/{api,web}/**'])
      .success,
    true,
  )
})
