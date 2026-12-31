const threadFields = `
  id path diffSide line originalLine isOutdated isResolved viewerCanResolve
  comments(first: 1) {
    totalCount
    nodes {
      id body state viewerDidAuthor viewerCanUpdate isMinimized replyTo { id }
    }
  }`

export const reviewQueries = {
  state: `query ReviewState($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      databaseId
      pullRequest(number: $number) {
        headRefOid baseRefOid closed isDraft isCrossRepository changedFiles
        author { __typename }
        headRepository { id }
      }
    }
  }`,
  threads: `query ReviewThreads($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        headRefOid closed
        reviewThreads(first: 50, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          totalCount
          nodes { ${threadFields} }
        }
      }
    }
  }`,
  thread: `query ReviewThread($id: ID!) {
    node(id: $id) {
      ... on PullRequestReviewThread {
        ${threadFields}
        pullRequest { headRefOid closed number repository { nameWithOwner } }
      }
    }
  }`,
  update: `mutation EditFinding($id: ID!, $body: String!) {
    updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
      pullRequestReviewComment { id body }
    }
  }`,
  resolve: `mutation ResolveFinding($id: ID!) {
    resolveReviewThread(input: { threadId: $id }) {
      thread { id isResolved }
    }
  }`,
}
