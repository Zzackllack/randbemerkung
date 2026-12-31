import {
  diffSideSchema,
  type PullRequestState,
  type ReviewHead,
  type ReviewThread,
  type ThreadChange,
} from '@randbemerkung/core'
import type { Octokit } from 'octokit'
import { z } from 'zod'
import { reviewQueries } from './queries'

const node = z.object({ id: z.string().min(1) })
const head = z.object({ headRefOid: z.string().min(1), closed: z.boolean() })
const stateSchema = z.object({
  repository: z.object({
    databaseId: z.number().int().positive(),
    pullRequest: head.extend({
      baseRefOid: z.string().min(1),
      isDraft: z.boolean(),
      isCrossRepository: z.boolean(),
      changedFiles: z.number().int().nonnegative(),
      author: z.object({ __typename: z.string() }).nullable(),
      headRepository: node.nullable(),
    }),
  }),
})

const threadSchema = node.extend({
  path: z.string(),
  diffSide: diffSideSchema,
  line: z.number().int().nullable(),
  originalLine: z.number().int().nullable(),
  isOutdated: z.boolean(),
  isResolved: z.boolean(),
  viewerCanResolve: z.boolean(),
  comments: z.object({
    totalCount: z.number().int().nonnegative(),
    nodes: z
      .array(
        node.extend({
          body: z.string(),
          state: z.enum(['PENDING', 'SUBMITTED']),
          viewerDidAuthor: z.boolean(),
          viewerCanUpdate: z.boolean(),
          isMinimized: z.boolean(),
          replyTo: node.nullable(),
        }),
      )
      .max(1),
  }),
})
const threadPage = z.object({
  repository: z.object({
    pullRequest: head.extend({
      reviewThreads: z.object({
        nodes: z.array(threadSchema),
        totalCount: z.number().int().nonnegative(),
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: z.string().nullable(),
        }),
      }),
    }),
  }),
})

type Repository = { owner: string; repo: string }

export async function getReviewState(
  client: Octokit,
  repository: Repository,
  number: number,
): Promise<PullRequestState> {
  const response = await client.graphql<unknown>(reviewQueries.state, {
    ...repository,
    number,
  })
  const { databaseId, pullRequest: pr } = stateSchema.parse(response).repository
  return {
    repositoryId: databaseId,
    headSha: pr.headRefOid,
    baseSha: pr.baseRefOid,
    closed: pr.closed,
    draft: pr.isDraft,
    fork: pr.isCrossRepository || !pr.headRepository,
    authorType: pr.author?.__typename ?? 'Bot',
    changedFiles: pr.changedFiles,
  }
}

function ownedThread(
  thread: z.infer<typeof threadSchema>,
): ReviewThread | null {
  const root = thread.comments.nodes[0]
  if (!root && thread.comments.totalCount)
    throw new Error('Review thread root is missing')
  // An App reply to a human thread does not confer ownership. A copied
  // marker from a different author is never a reason to edit a discussion.
  if (!root?.viewerDidAuthor || root.replyTo || root.state !== 'SUBMITTED')
    return null
  return {
    id: thread.id,
    commentId: root.id,
    body: root.body,
    path: thread.path,
    side: thread.diffSide,
    line: thread.line,
    originalLine: thread.originalLine,
    outdated: thread.isOutdated,
    resolved: thread.isResolved || root.isMinimized,
    hasReplies: thread.comments.totalCount > 1,
    canUpdate: root.viewerCanUpdate,
    canResolve: thread.viewerCanResolve,
  }
}

function requireHead(pr: z.infer<typeof head>, target: ReviewHead) {
  if (pr.closed || pr.headRefOid !== target.headSha)
    throw new Error('Pull request changed during review')
}

export async function getReviewThreads(
  client: Octokit,
  repository: Repository,
  target: ReviewHead,
): Promise<ReviewThread[]> {
  const result: ReviewThread[] = []
  const seen = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | null = null
  let total: number | undefined
  for (;;) {
    const response: unknown = await client.graphql(reviewQueries.threads, {
      ...repository,
      number: target.prNumber,
      cursor,
    })
    const pr = threadPage.parse(response).repository.pullRequest
    requireHead(pr, target)
    const page = pr.reviewThreads
    total ??= page.totalCount
    if (total !== page.totalCount)
      throw new Error('Review thread count changed during pagination')
    for (const thread of page.nodes) {
      if (seen.has(thread.id))
        throw new Error('Duplicate thread in GitHub page')
      seen.add(thread.id)
      const owned = ownedThread(thread)
      if (owned) result.push(owned)
    }
    if (!page.pageInfo.hasNextPage) break
    cursor = page.pageInfo.endCursor
    if (
      !cursor ||
      cursors.has(cursor) ||
      !page.nodes.length ||
      seen.size >= total
    )
      throw new Error('Invalid review thread cursor')
    cursors.add(cursor)
  }
  if (seen.size !== total) throw new Error('Incomplete review thread inventory')
  return result
}

const refreshedThread = z.object({
  node: threadSchema
    .extend({
      pullRequest: head.extend({
        number: z.number().int(),
        repository: z.object({ nameWithOwner: z.string() }),
      }),
    })
    .nullable(),
})
const updated = z.object({
  updatePullRequestReviewComment: z.object({
    pullRequestReviewComment: node.extend({ body: z.string() }),
  }),
})
const resolved = z.object({
  resolveReviewThread: z.object({
    thread: node.extend({ isResolved: z.literal(true) }),
  }),
})

export async function applyThreadChange(
  client: Octokit,
  target: ReviewHead,
  change: ThreadChange,
): Promise<boolean> {
  // Refresh after the review was accepted. A human may have edited, replied
  // or resolved the thread while the agent or GitHub was working.
  const snapshot = change.thread
  const fresh = refreshedThread.parse(
    await client.graphql(reviewQueries.thread, { id: snapshot.id }),
  ).node
  if (!fresh) return false
  requireHead(fresh.pullRequest, target)
  if (
    fresh.pullRequest.number !== target.prNumber ||
    fresh.pullRequest.repository.nameWithOwner.toLowerCase() !==
      target.repoFullName.toLowerCase()
  ) {
    throw new Error('Review thread belongs to a different pull request')
  }
  const thread = ownedThread(fresh)
  if (
    !thread ||
    thread.hasReplies ||
    thread.resolved ||
    thread.id !== snapshot.id ||
    thread.commentId !== snapshot.commentId ||
    thread.body !== snapshot.body ||
    thread.path !== snapshot.path ||
    thread.side !== snapshot.side ||
    thread.line !== snapshot.line ||
    thread.outdated !== snapshot.outdated
  )
    return false

  if (change.kind === 'update') {
    if (!thread.canUpdate || thread.outdated) return false
    const response = await client.graphql(reviewQueries.update, {
      id: thread.commentId,
      body: change.body,
    })
    const comment =
      updated.parse(response).updatePullRequestReviewComment
        .pullRequestReviewComment
    if (comment.id !== thread.commentId || comment.body !== change.body)
      throw new Error('GitHub did not confirm the comment edit')
  } else {
    if (!thread.canResolve || !thread.outdated) return false
    const response = await client.graphql(reviewQueries.resolve, {
      id: thread.id,
    })
    if (resolved.parse(response).resolveReviewThread.thread.id !== thread.id)
      throw new Error('GitHub did not confirm thread resolution')
  }
  return true
}
