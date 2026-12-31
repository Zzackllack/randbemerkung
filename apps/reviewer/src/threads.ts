import { createHash } from 'node:crypto'
import {
  type AnchoredFinding,
  formatFindingBody,
  type InlineReviewComment,
  type ReviewFinding,
  type ReviewThread,
  type ThreadChange,
} from '@randbemerkung/core'

const marker = /\n\n<!-- review-finding:v1:([a-f0-9]{32}):([a-f0-9]{32}) -->$/

function fingerprint(text: string): string {
  return createHash('sha256')
    .update(text.trim().replace(/\s+/g, ' '))
    .digest('hex')
    .slice(0, 32)
}

function describe(entry: AnchoredFinding) {
  const { finding, lineText, previousFilename } = entry
  // Keep the topic independent of severity, prose edits and shifted line
  // numbers. A second digest of the code distinguishes repeated occurrences.
  const topic = fingerprint((finding.title ?? finding.body).toLowerCase())
  const code = fingerprint(lineText)
  const comment: InlineReviewComment = {
    path: finding.path,
    side: finding.side,
    line: finding.line,
    ...(finding.startLine ? { startLine: finding.startLine } : {}),
    body: `${formatFindingBody(finding)}\n\n<!-- review-finding:v1:${topic}:${code} -->`,
  }
  return { topic, code, comment, previousFilename, finding }
}

function tagged(thread: ReviewThread) {
  const match = marker.exec(thread.body)
  if (!match) return []
  return [{ thread, topic: match[1], code: match[2] }]
}

export interface ThreadPlan {
  comments: InlineReviewComment[]
  changes: ThreadChange[]
  suppressed: number
  overflow: ReviewFinding[]
}

/** Plan first. Apply mutations only after GitHub has accepted the new review. */
export function planReviewThreads(
  findings: AnchoredFinding[],
  ownedThreads: ReviewThread[],
  allowResolution: boolean,
  maxInlineComments = 50,
): ThreadPlan {
  const prior = ownedThreads.flatMap(tagged)
  const current = [
    ...new Map(
      findings
        .map(describe)
        .map((value) => [JSON.stringify(value.comment), value]),
    ).values(),
  ]
  const comments: InlineReviewComment[] = []
  const overflow: ReviewFinding[] = []
  const changes: ThreadChange[] = []
  const retained = new Set<string>()

  for (const { comment, previousFilename, topic, code, finding } of current) {
    const candidates = prior.filter(
      (old) =>
        old.topic === topic &&
        old.thread.side === comment.side &&
        (old.thread.path === comment.path ||
          old.thread.path === previousFilename),
    )
    // Prefer GitHub's live line mapping. A body edit cannot move an anchor.
    const live = candidates.find(
      ({ thread }) => !thread.outdated && thread.line === comment.line,
    )
    if (live) {
      const { thread } = live
      if (
        !thread.resolved &&
        !thread.hasReplies &&
        thread.canUpdate &&
        thread.body !== comment.body &&
        !retained.has(thread.id)
      ) {
        changes.push({ kind: 'update', thread, body: comment.body })
      }
      retained.add(thread.id)
      continue
    }

    // Only carry a resolution across a move when the same code and topic
    // identify a unique occurrence. Never suppress all similar lines in a file.
    const moved = candidates.filter(
      (old) => old.thread.outdated && old.code === code,
    )
    if (moved.length) {
      const unique =
        current.filter(
          (other) =>
            other.topic === topic &&
            other.code === code &&
            other.comment.path === comment.path &&
            other.comment.side === comment.side,
        ).length === 1
      if (unique) {
        const open = moved.find((old) => !old.thread.resolved)
        if (
          !open ||
          open.thread.hasReplies ||
          !open.thread.canResolve ||
          !allowResolution
        )
          continue
        // Re-anchor an obsolete finding in the new review. Its old discussion
        // is retired only after the replacement has been accepted.
      } else {
        for (const old of moved) retained.add(old.thread.id)
      }
    }
    // Only new threads count against the limit. Keep the old discussion
    // open when a replacement is relegated to the review body.
    if (comments.length >= maxInlineComments) {
      overflow.push(finding)
      for (const old of moved) retained.add(old.thread.id)
    } else {
      comments.push(comment)
    }
  }

  if (allowResolution) {
    for (const { thread } of prior) {
      if (
        thread.outdated &&
        !thread.resolved &&
        !thread.hasReplies &&
        thread.canResolve &&
        !retained.has(thread.id)
      ) {
        changes.push({ kind: 'resolve', thread })
      }
    }
  }
  return {
    comments,
    changes,
    overflow,
    suppressed: findings.length - comments.length - overflow.length,
  }
}
