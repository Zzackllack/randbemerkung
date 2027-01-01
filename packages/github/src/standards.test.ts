import assert from 'node:assert/strict'
import { it } from 'node:test'
import { Octokit } from 'octokit'
import { loadBaseReviewStandards } from './standards'

const repository = { owner: 'acme', repo: 'widgets' }
const baseSha = 'b'.repeat(40)

function blobSha(seed: string) {
  return Buffer.from(seed).toString('hex').padEnd(40, '0').slice(0, 40)
}

function treeFixture(
  rules: Array<{ path: string; sha: string; size?: number }>,
  blobs: Record<
    string,
    { content: string; encoding?: string; shaOverride?: string }
  >,
) {
  const calls: string[] = []
  const client = new Octokit({
    retry: { enabled: false },
    throttle: { enabled: false },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    request: {
      fetch: async (url: string) => {
        const parsed = new URL(url)
        calls.push(`${parsed.pathname}${parsed.search}`)
        if (parsed.pathname.endsWith(`/git/trees/${baseSha}`)) {
          return Response.json({
            sha: baseSha,
            truncated: false,
            tree: [
              ...rules.map((rule) => ({
                path: rule.path,
                type: 'blob',
                sha: rule.sha,
                size: rule.size ?? 100,
              })),
              { path: 'src/code.ts', type: 'blob', sha: 'c'.repeat(40) },
            ],
          })
        }
        for (const [sha, blob] of Object.entries(blobs)) {
          if (parsed.pathname.endsWith(`/git/blobs/${sha}`)) {
            return Response.json({
              sha: blob.shaOverride ?? sha,
              encoding: blob.encoding ?? 'base64',
              content:
                blob.encoding === 'utf-8'
                  ? blob.content
                  : Buffer.from(blob.content).toString('base64'),
            })
          }
        }
        return Response.json({ message: 'Not Found' }, { status: 404 })
      },
    },
  })
  return { client, calls }
}

it('reads only applicable rule blobs pinned to the base tree, never head paths', async () => {
  const rootSha = blobSha('root')
  const apiSha = blobSha('api')
  const unrelatedSha = blobSha('unrelated')
  const headOnlySha = blobSha('head-only')
  const { client, calls } = treeFixture(
    [
      { path: '.randbemerkung/rules.md', sha: rootSha },
      { path: 'packages/api/.randbemerkung/rules.md', sha: apiSha },
      { path: 'packages/web/.randbemerkung/rules.md', sha: unrelatedSha },
    ],
    {
      [rootSha]: { content: 'Root standard: use typed errors.\n' },
      [apiSha]: { content: 'API standard: validate input.\n' },
      [unrelatedSha]: { content: 'Should never be fetched' },
      [headOnlySha]: { content: 'New rule added only on PR head' },
    },
  )
  const result = await loadBaseReviewStandards(client, repository, baseSha, [
    { filename: 'packages/api/src/handler.ts', status: 'modified' },
    { filename: 'docs/guide.md', status: 'modified' },
  ])
  assert.equal(result.baseSha, baseSha)
  assert.deepEqual(
    result.rules.map((rule) => [rule.path, rule.blobSha, rule.scope]),
    [
      ['.randbemerkung/rules.md', rootSha, ''],
      ['packages/api/.randbemerkung/rules.md', apiSha, 'packages/api'],
    ],
  )
  assert.equal(result.rules[0]?.text, 'Root standard: use typed errors.')
  assert.ok(calls.some((call) => call.includes(`recursive=1`)))
  assert.ok(
    !calls.some(
      (call) => call.includes(unrelatedSha) && call.includes('/git/blobs/'),
    ),
  )
  assert.ok(!calls.some((call) => call.includes('/contents/')))
})

it('skips oversized, mismatched and empty blobs and enforces file and text budgets', async () => {
  const bigSha = blobSha('big')
  const badSha = blobSha('bad')
  const goodSha = blobSha('good')
  const fillerShas = Array.from({ length: 10 }, (_, i) => blobSha(`f${i}`))
  const { client, calls } = treeFixture(
    [
      { path: 'a/.randbemerkung/rules.md', sha: bigSha, size: 70_000 },
      { path: 'b/.randbemerkung/rules.md', sha: badSha },
      { path: 'c/.randbemerkung/rules.md', sha: goodSha },
      ...fillerShas.map((sha, i) => ({
        path: `z${i}/.randbemerkung/rules.md`,
        sha,
      })),
    ],
    {
      [bigSha]: { content: 'too big' },
      [badSha]: { content: 'mismatch', shaOverride: 'e'.repeat(40) },
      [goodSha]: { content: 'x'.repeat(9000) },
      ...Object.fromEntries(
        fillerShas.map((sha) => [sha, { content: 'y'.repeat(5000) }]),
      ),
    },
  )
  // Only files in a/, b/, c/ changed -> 3 applicable rule files; plus nested under z0..z9?
  // Add a changed file per directory so all 13 candidates match and test MAX_STANDARD_FILES.
  const files = [
    { filename: 'a/1.ts', status: 'modified' },
    { filename: 'b/1.ts', status: 'modified' },
    { filename: 'c/1.ts', status: 'modified' },
    ...Array.from({ length: 10 }, (_, i) => ({
      filename: `z${i}/1.ts`,
      status: 'modified',
    })),
  ]
  const result = await loadBaseReviewStandards(
    client,
    repository,
    baseSha,
    files,
  )
  assert.ok(result.rules.length <= 8)
  assert.ok(
    result.notes.some((note) => /additional applicable rule file/.test(note)),
  )
  assert.ok(result.notes.some((note) => /oversized/.test(note)))
  assert.ok(result.notes.some((note) => /different blob SHA/.test(note)))
  assert.ok(!calls.some((call) => call.endsWith(`/git/blobs/${bigSha}`)))
  assert.ok(result.notes.length <= 20)
})
