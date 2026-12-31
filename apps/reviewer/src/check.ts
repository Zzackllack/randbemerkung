import type {
  CheckConclusion,
  GitHubGateway,
  ReviewRun,
  ReviewStore,
} from '@randbemerkung/core'

export class ReviewCheck {
  private id: number | null
  readonly name: string

  constructor(
    private readonly github: GitHubGateway,
    private readonly store: ReviewStore,
    private readonly run: ReviewRun,
    checkName: string,
  ) {
    // Restart recovery must finish the name/ID pair that was already started.
    this.id = run.checkName ? run.checkRunId : null
    this.name = run.checkName ?? checkName
  }

  private async target() {
    this.id ??= await this.store.findCheckRunId({
      ...this.run,
      checkName: this.name,
    })
    return {
      installationId: this.run.installationId,
      repoFullName: this.run.repoFullName,
      headSha: this.run.headSha,
      name: this.name,
      checkRunId: this.id,
      externalId: this.run.id,
    }
  }

  async start() {
    const target = await this.target()
    const check = await this.github.writeCheckRun({
      ...target,
      status: 'in_progress',
      title: `${this.name}: reviewing`,
      summary: 'Review in progress.',
    })
    this.id = check.id
    const saved = await this.store.updateReviewRun(this.run.id, {
      checkRunId: check.id,
      checkName: this.name,
      checkConclusion: null,
    })
    if (!saved) throw new Error('Could not persist the in-progress check')
    return { reused: target.checkRunId !== null }
  }

  async finish(conclusion: CheckConclusion, title: string, summary: string) {
    const check = await this.github.writeCheckRun({
      ...(await this.target()),
      status: 'completed',
      conclusion,
      title,
      summary,
    })
    this.id = check.id
    return {
      checkName: this.name,
      checkRunId: check.id,
      checkConclusion: conclusion,
    }
  }
}
