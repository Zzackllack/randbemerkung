import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { anchorFindings, collectPatchLines } from './diff'

const patch = [
  '@@ -10,6 +10,7 @@ export function session() {',
  ' const user = getUser()',
  '+if (!user) throw new Error("missing")',
  ' const token = mint(user)',
  '-return token',
  '+return { token, user }',
  ' }',
].join('\n')

describe('collectPatchLines', () => {
  it('collects context, added and removed lines on the correct side', () => {
    const lines = collectPatchLines(patch)
    assert.deepEqual(
      [...lines.right].sort((a, b) => a - b),
      [10, 11, 12, 13, 14],
    )
    assert.deepEqual(
      [...lines.left].sort((a, b) => a - b),
      [10, 11, 12, 13],
    )
  })

  it('handles multiple hunks and missing line counts', () => {
    const lines = collectPatchLines(
      [
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '@@ -20,2 +20,3 @@',
        ' ctx',
        '+added',
        ' ctx2',
      ].join('\n'),
    )
    assert.deepEqual([...lines.left], [1, 20, 21])
    assert.deepEqual([...lines.right], [1, 20, 21, 22])
  })
})

describe('anchorFindings', () => {
  const files = [
    { filename: 'src/session.ts', status: 'modified', patch },
    { filename: 'assets/logo.png', status: 'modified', patch: null },
    { filename: 'src/old.ts', status: 'removed', patch: '@@ -1 +0,0 @@\n-x' },
  ]

  it('anchors valid single-line and multi-line findings', () => {
    const results = anchorFindings(files, [
      {
        path: 'src/session.ts',
        line: 11,
        side: 'RIGHT',
        severity: 'major',
        body: 'Check this',
      },
      {
        path: 'src/session.ts',
        line: 14,
        startLine: 12,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Spans the block',
      },
      {
        path: 'src/session.ts',
        line: 12,
        side: 'LEFT',
        severity: 'nit',
        body: 'Old line gone',
      },
    ])
    assert.equal(
      results.every((result) => result.anchored),
      true,
    )
  })

  it('reports reasons for findings that cannot be anchored', () => {
    const results = anchorFindings(files, [
      {
        path: 'src/missing.ts',
        line: 1,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Missing',
      },
      {
        path: 'assets/logo.png',
        line: 1,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Binary',
      },
      {
        path: 'src/old.ts',
        line: 1,
        side: 'LEFT',
        severity: 'minor',
        body: 'Removed',
      },
      {
        path: 'src/session.ts',
        line: 99,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Off diff',
      },
      {
        path: 'src/session.ts',
        line: 12,
        startLine: 13,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Backwards range',
      },
    ])
    const reasons = results.map((result) =>
      result.anchored ? 'anchored' : result.reason,
    )
    assert.deepEqual(reasons, [
      'file_not_in_diff',
      'no_text_patch',
      'file_removed',
      'line_not_in_diff',
      'start_line_after_line',
    ])
  })

  it('retains the anchor text and rejects ranges spanning separate hunks', () => {
    const file = {
      filename: 'renamed.ts',
      previousFilename: 'old.ts',
      status: 'renamed',
      patch: '@@ -1 +1 @@\n before\n@@ -12 +12 @@\n+after',
    }
    const base = {
      path: file.filename,
      side: 'RIGHT' as const,
      line: 12,
      severity: 'major' as const,
      body: 'check',
    }
    const [valid, invalid] = anchorFindings(
      [file],
      [base, { ...base, startLine: 1 }],
    )
    assert.ok(valid?.anchored)
    assert.equal(valid.lineText, 'after')
    assert.equal(valid.previousFilename, 'old.ts')
    assert.ok(invalid && !invalid.anchored)
    assert.equal(invalid.reason, 'range_crosses_hunks')
  })

  it('drops a redundant startLine equal to line', () => {
    const [result] = anchorFindings(files, [
      {
        path: 'src/session.ts',
        line: 11,
        startLine: 11,
        side: 'RIGHT',
        severity: 'minor',
        body: 'Single line',
      },
    ])
    assert.ok(result?.anchored)
    assert.equal('startLine' in result.finding, false)
  })
})
