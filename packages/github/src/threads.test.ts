import assert from 'node:assert/strict'
import { it } from 'node:test'
import { validate } from '@octokit/graphql-schema'
import type { ReviewHead, ReviewThread } from '@randbemerkung/core'
import { Octokit } from 'octokit'
import { reviewQueries } from './queries'
import { applyThreadChange, getReviewState, getReviewThreads } from './threads'

const target: ReviewHead = {
  installationId: 42,
  repoFullName: 'acme/widgets',
  prNumber: 7,
  headSha: 'head',
}
const repository = { owner: 'acme', repo: 'widgets' }
const pr = {
  headRefOid: target.headSha,
  closed: false,
  number: 7,
  repository: { nameWithOwner: target.repoFullName },
}
const root = {
  id: 'comment-1',
  body: 'Body',
  state: 'SUBMITTED',
  viewerDidAuthor: true,
  viewerCanUpdate: true,
  isMinimized: false,
  replyTo: null,
}
const thread = {
  id: 'thread-1',
  path: 'x.ts',
  diffSide: 'RIGHT',
  line: 15,
  originalLine: 8,
  isOutdated: false,
  isResolved: false,
  viewerCanResolve: true,
  comments: { totalCount: 1, nodes: [root] },
  pullRequest: pr,
}
const owned: ReviewThread = {
  id: thread.id,
  commentId: root.id,
  body: root.body,
  path: thread.path,
  side: 'RIGHT',
  line: 15,
  originalLine: 8,
  outdated: false,
  resolved: false,
  hasReplies: false,
  canResolve: true,
  canUpdate: true,
}

function page(
  nodes: unknown[],
  totalCount = nodes.length,
  endCursor: string | null = null,
) {
  return {
    repository: {
      pullRequest: {
        ...pr,
        reviewThreads: {
          nodes,
          totalCount,
          pageInfo: { hasNextPage: endCursor !== null, endCursor },
        },
      },
    },
  }
}

function fixture(...pages: unknown[]) {
  const calls: { query: string; variables: Record<string, unknown> }[] = []
  const client = new Octokit({
    retry: { enabled: false },
    throttle: { enabled: false },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    request: {
      fetch: async (_url: string, options: RequestInit) => {
        calls.push(JSON.parse(String(options.body)))
        assert.ok(pages.length, 'unexpected GraphQL call')
        return Response.json({ data: pages.shift() })
      },
    },
  })
  return { client, calls }
}

it('validates every thread operation against the published GitHub GraphQL schema', () => {
  for (const operation of Object.values(reviewQueries)) {
    assert.deepEqual(
      validate(operation).map((error) => error.message),
      [],
    )
  }
})

it('normalizes current PR state and treats a missing head repository as a fork', async () => {
  const { client } = fixture({
    repository: {
      databaseId: 123,
      pullRequest: {
        ...pr,
        baseRefOid: 'base-sha',
        isDraft: false,
        isCrossRepository: false,
        changedFiles: 21,
        headRepository: null,
        author: { __typename: 'Bot' },
      },
    },
  })
  assert.deepEqual(await getReviewState(client, repository, 7), {
    repositoryId: 123,
    headSha: target.headSha,
    baseSha: 'base-sha',
    closed: false,
    draft: false,
    fork: true,
    changedFiles: 21,
    authorType: 'Bot',
  })
})

it('paginates the full inventory, filtering other authors, pending comments and replies', async () => {
  function foreign(id: string, changes: Record<string, unknown>) {
    return {
      ...thread,
      id,
      comments: { totalCount: 1, nodes: [{ ...root, ...changes }] },
    }
  }
  const { client, calls } = fixture(
    page(
      [
        foreign('foreign', { viewerDidAuthor: false }),
        foreign('pending', { state: 'PENDING' }),
        foreign('reply', { replyTo: { id: 'another' } }),
      ],
      5,
      'next',
    ),
    page(
      [
        thread,
        {
          ...foreign('hidden', { isMinimized: true }),
          comments: { totalCount: 2, nodes: [{ ...root, isMinimized: true }] },
        },
      ],
      5,
    ),
  )
  const threads = await getReviewThreads(client, repository, target)
  assert.deepEqual(threads, [
    owned,
    { ...owned, id: 'hidden', resolved: true, hasReplies: true },
  ])
  assert.deepEqual(
    calls.map((call) => call.variables.cursor),
    [null, 'next'],
  )
  assert.deepEqual(calls[1]?.variables, {
    ...repository,
    number: 7,
    cursor: 'next',
  })
})

it('rejects partial, stale or shifting pagination before decisions are made', async () => {
  for (const responses of [
    [page([thread], 2)],
    [page([thread], 2, 'next'), page([thread], 2)],
    [page([thread], 2, 'next'), page([{ ...thread, id: 'other' }], 3)],
    [page([thread], 3, 'same'), page([{ ...thread, id: 'other' }], 3, 'same')],
    [page([{ ...thread, comments: { totalCount: 1, nodes: [] } }])],
    [
      page([thread], 2, 'next'),
      {
        repository: {
          pullRequest: {
            ...pr,
            headRefOid: 'new',
            reviewThreads: page([]).repository.pullRequest.reviewThreads,
          },
        },
      },
    ],
    [{ repository: { pullRequest: null } }],
  ]) {
    await assert.rejects(
      getReviewThreads(fixture(...responses).client, repository, target),
    )
  }
})

it('refreshes before mutations and uses the root ID for edits and thread ID for resolution', async () => {
  const edit = fixture(
    { node: thread },
    {
      updatePullRequestReviewComment: {
        pullRequestReviewComment: { id: root.id, body: 'Revised' },
      },
    },
  )
  assert.equal(
    await applyThreadChange(edit.client, target, {
      kind: 'update',
      thread: owned,
      body: 'Revised',
    }),
    true,
  )
  assert.deepEqual(
    edit.calls.map((call) => call.variables),
    [{ id: thread.id }, { id: root.id, body: 'Revised' }],
  )
  const resolve = fixture(
    { node: { ...thread, isOutdated: true } },
    { resolveReviewThread: { thread: { id: thread.id, isResolved: true } } },
  )
  assert.equal(
    await applyThreadChange(resolve.client, target, {
      kind: 'resolve',
      thread: { ...owned, outdated: true },
    }),
    true,
  )
  assert.deepEqual(resolve.calls[1]?.variables, { id: thread.id })
})

it('leaves changed, protected, deleted and human discussions alone', async () => {
  for (const node of [
    null,
    { ...thread, isResolved: true },
    { ...thread, line: 16 },
    { ...thread, comments: { ...thread.comments, totalCount: 2 } },
    ...[
      { viewerDidAuthor: false },
      { viewerCanUpdate: false },
      { isMinimized: true },
      { body: 'edited externally' },
    ].map((fields) => ({
      ...thread,
      comments: { totalCount: 1, nodes: [{ ...root, ...fields }] },
    })),
  ]) {
    const { client, calls } = fixture({ node })
    assert.equal(
      await applyThreadChange(client, target, {
        kind: 'update',
        thread: owned,
        body: 'New body',
      }),
      false,
    )
    assert.equal(calls.length, 1)
  }
  const changed = fixture({
    node: { ...thread, pullRequest: { ...pr, headRefOid: 'newer' } },
  })
  await assert.rejects(
    applyThreadChange(changed.client, target, {
      kind: 'update',
      thread: owned,
      body: 'New body',
    }),
    /changed during review/,
  )
  assert.equal(changed.calls.length, 1)
  const wrong = fixture({
    node: { ...thread, pullRequest: { ...pr, number: 123 } },
  })
  await assert.rejects(
    applyThreadChange(wrong.client, target, {
      kind: 'update',
      thread: owned,
      body: 'New body',
    }),
    /different pull request/,
  )
  assert.equal(wrong.calls.length, 1)
})
