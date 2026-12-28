import { createAppAuth } from '@octokit/auth-app'
import { verify } from '@octokit/webhooks-methods'
import type {
  CheckRunInput,
  GitHubGateway,
  GitHubPullRequestFile,
  GitHubToken,
  ReviewHead,
  SubmitReviewInput,
  SubmittedReview,
  ThreadChange,
} from '@randbemerkung/core'
import { Octokit } from 'octokit'
import { publishCheck } from './checks'
import { applyThreadChange, getReviewState, getReviewThreads } from './threads'

const MAX_FILE_PAGES = 30
const TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 1000
const MAX_REVIEW_BODY = 60_000

export interface GitHubAppGatewayOptions {
  appId: string | number
  privateKey: string
  webhookSecret: string
}

interface CachedToken {
  token: string
  expiresAtMs: number
}

export class GitHubAppGateway implements GitHubGateway {
  readonly name = 'github-app'
  private readonly auth: ReturnType<typeof createAppAuth>
  private readonly tokens = new Map<number, CachedToken>()

  constructor(private readonly options: GitHubAppGatewayOptions) {
    this.auth = createAppAuth({
      appId: options.appId,
      privateKey: options.privateKey,
    })
  }

  async verifyWebhook(payload: string, signature: string): Promise<boolean> {
    if (!signature) return false
    try {
      return await verify(this.options.webhookSecret, payload, signature)
    } catch {
      return false
    }
  }

  async getInstallationToken(installationId: number): Promise<GitHubToken> {
    const cached = this.tokens.get(installationId)
    if (cached && cached.expiresAtMs - Date.now() > TOKEN_REFRESH_MARGIN_MS) {
      return {
        token: cached.token,
        expiresAt: new Date(cached.expiresAtMs).toISOString(),
      }
    }

    const auth = await this.auth({
      type: 'installation',
      installationId,
    })
    if (auth.type !== 'token') {
      throw new Error(`Unexpected GitHub App auth result: ${auth.type}`)
    }
    const expiresAtMs = Date.parse(auth.expiresAt)
    this.tokens.set(installationId, { token: auth.token, expiresAtMs })
    return { token: auth.token, expiresAt: auth.expiresAt }
  }

  private async client(installationId: number): Promise<Octokit> {
    const { token } = await this.getInstallationToken(installationId)
    // A retried POST can publish a second review or check if the response was lost.
    return new Octokit({ auth: token, retry: { enabled: false } })
  }

  async getPullRequestState(target: ReviewHead) {
    return getReviewState(
      await this.client(target.installationId),
      splitRepository(target.repoFullName),
      target.prNumber,
    )
  }

  async listReviewThreads(target: ReviewHead) {
    return getReviewThreads(
      await this.client(target.installationId),
      splitRepository(target.repoFullName),
      target,
    )
  }

  async applyThreadChange(target: ReviewHead, change: ThreadChange) {
    return applyThreadChange(
      await this.client(target.installationId),
      target,
      change,
    )
  }

  async listPullRequestFiles(
    installationId: number,
    repoFullName: string,
    pullRequestNumber: number,
  ): Promise<GitHubPullRequestFile[]> {
    const { owner, repo } = splitRepository(repoFullName)
    const client = await this.client(installationId)
    const files: GitHubPullRequestFile[] = []

    for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
      const { data } = await client.rest.pulls.listFiles({
        owner,
        repo,
        pull_number: pullRequestNumber,
        per_page: 100,
        page,
      })
      for (const file of data) {
        files.push({
          filename: file.filename,
          previousFilename: file.previous_filename,
          status: file.status,
          patch: file.patch ?? null,
          additions: file.additions,
          deletions: file.deletions,
        })
      }
      if (data.length < 100) break
    }

    return files
  }

  async submitReview(input: SubmitReviewInput): Promise<SubmittedReview> {
    const { owner, repo } = splitRepository(input.repoFullName)
    const client = await this.client(input.installationId)
    const { data } = await client.rest.pulls.createReview({
      owner,
      repo,
      pull_number: input.pullRequestNumber,
      commit_id: input.headSha,
      body: input.body.slice(0, MAX_REVIEW_BODY),
      event: input.event,
      comments: input.comments.map((comment) => ({
        path: comment.path,
        line: comment.line,
        side: comment.side,
        ...(comment.startLine !== undefined
          ? { start_line: comment.startLine, start_side: comment.side }
          : {}),
        body: comment.body,
      })),
    })
    return {
      id: Number(data.id),
      htmlUrl: data.html_url ?? null,
      event: input.event,
    }
  }

  async writeCheckRun(input: CheckRunInput) {
    return publishCheck(
      await this.client(input.installationId),
      splitRepository(input.repoFullName),
      input,
    )
  }
}

function splitRepository(repoFullName: string): {
  owner: string
  repo: string
} {
  const [owner, repo, ...rest] = repoFullName.split('/')
  if (!owner || !repo || rest.length > 0) {
    throw new Error(`Invalid repository name: ${repoFullName}`)
  }
  return { owner, repo }
}
