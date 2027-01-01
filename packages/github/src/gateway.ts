import { verify } from '@octokit/webhooks-methods'
import type {
  CheckoutTarget,
  CheckRunInput,
  GitHubGateway,
  GitHubPullRequestFile,
  ReviewHead,
  ReviewStandardsContext,
  SubmitReviewInput,
  SubmittedReview,
  ThreadChange,
} from '@randbemerkung/core'
import { publishCheck } from './checks'
import { AppCredentials, type AppIdentity } from './credentials'
import { splitRepository } from './repository'
import { getRequirementsContext } from './requirements'
import { loadBaseReviewStandards } from './standards'
import { applyThreadChange, getReviewState, getReviewThreads } from './threads'

const MAX_FILE_PAGES = 30
const MAX_REVIEW_BODY = 60_000

export interface GitHubAppGatewayOptions extends AppIdentity {
  webhookSecret: string
}

export class GitHubAppGateway implements GitHubGateway {
  readonly name = 'github-app'
  private readonly credentials: AppCredentials
  private readonly webhookSecret: string

  constructor(
    options: GitHubAppGatewayOptions,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.credentials = new AppCredentials(options, fetchImpl)
    this.webhookSecret = options.webhookSecret
  }

  async verifyWebhook(payload: string, signature: string): Promise<boolean> {
    if (!signature) return false
    try {
      return await verify(this.webhookSecret, payload, signature)
    } catch {
      return false
    }
  }

  discardInstallation(installationId: number) {
    this.credentials.discard(installationId)
  }

  withCheckoutToken<T>(
    target: CheckoutTarget,
    run: (token: string) => Promise<T>,
  ) {
    return this.credentials.withCheckoutToken(target, run)
  }

  async getPullRequestState(target: ReviewHead) {
    return getReviewState(
      await this.credentials.client(target.installationId, target.repoFullName),
      splitRepository(target.repoFullName),
      target.prNumber,
    )
  }

  async listReviewThreads(target: ReviewHead) {
    return getReviewThreads(
      await this.credentials.client(target.installationId, target.repoFullName),
      splitRepository(target.repoFullName),
      target,
    )
  }

  async applyThreadChange(target: ReviewHead, change: ThreadChange) {
    return applyThreadChange(
      await this.credentials.client(target.installationId, target.repoFullName),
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
    const client = await this.credentials.client(installationId, repoFullName)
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
    const client = await this.credentials.client(
      input.installationId,
      input.repoFullName,
    )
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
      await this.credentials.client(input.installationId, input.repoFullName),
      splitRepository(input.repoFullName),
      input,
    )
  }

  async getPullRequestRequirementsContext(target: ReviewHead) {
    return getRequirementsContext(
      await this.credentials.client(target.installationId, target.repoFullName),
      splitRepository(target.repoFullName),
      target.prNumber,
    )
  }

  async getReviewStandards(
    target: ReviewHead & { baseSha: string; repositoryId: number },
    files: readonly GitHubPullRequestFile[],
  ): Promise<ReviewStandardsContext> {
    const repository = splitRepository(target.repoFullName)
    return this.credentials.withCheckoutClient(
      {
        installationId: target.installationId,
        repoFullName: target.repoFullName,
        repositoryId: target.repositoryId,
      },
      (client) =>
        loadBaseReviewStandards(client, repository, target.baseSha, files),
    )
  }
}
