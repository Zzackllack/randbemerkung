import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import type {
  AgentRunInput,
  AgentRunner,
  CheckRunInput,
  GitHubGateway,
  GitHubPullRequestFile,
  ReviewResult,
  SubmitReviewInput,
} from '@randbemerkung/core'
import { createReviewStore, openDatabase } from '@randbemerkung/db'
import type { DemoConfig } from './config'
import { type Logger, silentLogger } from './logger'
import type { ModelCatalog } from './models'
import { ReviewService } from './service'

const demoConfig: DemoConfig = {
  mode: 'demo',
  host: '127.0.0.1',
  port: 8790,
  databasePath: ':memory:',
  dashboardApiToken: undefined,
  agentTimeoutMs: 5000,
  defaultModel: 'demo-model',
  checkName: 'Randbemerkung',
  availableModels: [],
  demoDelayMs: 0,
}

const demoFiles: GitHubPullRequestFile[] = [
  {
    filename: 'src/session.ts',
    status: 'modified',
    patch: [
      '@@ -10,4 +10,5 @@',
      ' const line = 10',
      '+added right 11',
      ' const line = 12',
      ' const line = 13',
    ].join('\n'),
  },
]

class FakeGitHubGateway implements GitHubGateway {
  readonly name = 'fake-github'
  readonly reviews: SubmitReviewInput[] = []
  readonly checks: CheckRunInput[] = []
  files: GitHubPullRequestFile[] = demoFiles

  async verifyWebhook(): Promise<boolean> {
    return true
  }

  async getInstallationToken() {
    return {
      token: 'installation-token',
      expiresAt: '2026-01-01T01:00:00.000Z',
    }
  }

  async listPullRequestFiles() {
    return this.files
  }

  async submitReview(input: SubmitReviewInput) {
    this.reviews.push(input)
    return {
      id: 700 + this.reviews.length,
      htmlUrl: `https://github.com/${input.repoFullName}/pull/${input.pullRequestNumber}#pullrequestreview-70${this.reviews.length}`,
      event: input.event,
    }
  }

  async writeCheckRun(input: CheckRunInput) {
    this.checks.push(input)
    return { id: input.checkRunId ?? 900 + this.checks.length }
  }
}

class FakeRunner implements AgentRunner {
  readonly name = 'fake-agent'
  readonly inputs: AgentRunInput[] = []
  calls = 0

  constructor(
    private readonly behaviour: (
      input: AgentRunInput,
    ) => Promise<ReviewResult> | ReviewResult,
  ) {}

  async run(input: AgentRunInput): Promise<ReviewResult> {
    this.inputs.push(input)
    this.calls += 1
    return this.behaviour(input)
  }
}

const requestChangesResult: ReviewResult = {
  verdict: 'request_changes',
  summary: 'Two issues should be fixed before merging.',
  findings: [
    {
      path: 'src/session.ts',
      line: 11,
      side: 'RIGHT',
      severity: 'major',
      title: 'Added line',
      body: 'Looks wrong on the added line.',
    },
    {
      path: 'src/session.ts',
      line: 12,
      startLine: 10,
      side: 'RIGHT',
      severity: 'minor',
      body: 'Multi-line context finding.',
    },
    {
      path: 'src/session.ts',
      line: 99,
      side: 'RIGHT',
      severity: 'nit',
      body: 'Line is not part of the diff.',
    },
    {
      path: 'docs/missing.md',
      line: 1,
      side: 'RIGHT',
      severity: 'nit',
      body: 'File is not part of the diff.',
    },
  ],
}

function makeEvent(
  overrides: Partial<
    Parameters<ReviewService['handlePullRequestEvent']>[0]
  > = {},
): Parameters<ReviewService['handlePullRequestEvent']>[0] {
  return {
    deliveryId: 'delivery-1',
    action: 'opened',
    installationId: 42,
    account: { login: 'acme', type: 'Organization' },
    repository: { id: 100, fullName: 'acme/widgets', private: false },
    pullRequest: {
      number: 7,
      title: 'Harden session checks',
      draft: false,
      authorLogin: 'dev',
      authorType: 'User',
      headSha: 'head-sha-1',
      headRef: 'feature/session',
      baseSha: 'base-sha-1',
      baseRef: 'main',
      fork: false,
      htmlUrl: 'https://github.com/acme/widgets/pull/7',
    },
    ...overrides,
  }
}

async function allowInstallation(
  service: ReviewService,
  id = 42,
): Promise<void> {
  await service.handleInstallationEvent({
    action: 'created',
    installationId: id,
    accountLogin: 'acme',
    accountType: 'Organization',
  })
  await service.setInstallationAllowed(id, true)
}

function createTestContext(
  t: TestContext,
  behaviour: (input: AgentRunInput) => Promise<ReviewResult> | ReviewResult,
  configOverrides: Partial<DemoConfig> = {},
) {
  const opened = openDatabase(':memory:')
  t.after(() => opened.close())
  const store = createReviewStore(
    opened.db,
    () => new Date('2026-01-01T00:00:00.000Z'),
  )
  const github = new FakeGitHubGateway()
  const runner = new FakeRunner(behaviour)
  const logger: Logger = silentLogger
  let idCounter = 0
  const modelCatalog: ModelCatalog = {
    async getCatalog() {
      return {
        models: [{ id: 'demo-model', label: 'demo-model' }],
        source: 'configured' as const,
      }
    },
  }
  const service = new ReviewService({
    store,
    github,
    runner,
    modelCatalog,
    config: { ...demoConfig, ...configOverrides },
    logger,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    newId: () => `run-${++idCounter}`,
  })
  return { service, store, github, runner }
}

describe('ReviewService ingestion', () => {
  it('gates reviews behind the installation allowlist and skips duplicate heads', async (t) => {
    const { service, github } = createTestContext(t, () => requestChangesResult)

    const blocked = await service.handlePullRequestEvent(makeEvent())
    assert.deepEqual(blocked, {
      status: 'ignored',
      reason: 'installation_not_allowed',
    })

    await allowInstallation(service)
    const installations = await service.listInstallations()
    assert.equal(installations[0]?.allowed, true)

    const queued = await service.handlePullRequestEvent(makeEvent())
    assert.equal(queued.status, 'queued')
    if (queued.status !== 'queued') return
    assert.equal(queued.runId, 'run-1')

    const duplicate = await service.handlePullRequestEvent(makeEvent())
    assert.deepEqual(duplicate, {
      status: 'ignored',
      reason: 'duplicate_head',
    })

    const nextHead = await service.handlePullRequestEvent(
      makeEvent({
        deliveryId: 'delivery-2',
        action: 'synchronize',
        pullRequest: {
          ...makeEvent().pullRequest,
          headSha: 'head-sha-2',
        },
      }),
    )
    assert.equal(nextHead.status, 'queued')
    assert.equal(github.reviews.length, 0)
  })

  it('applies draft, fork and bot policies and their opt-ins', async (t) => {
    const { service } = createTestContext(t, () => requestChangesResult)
    await allowInstallation(service)

    assert.deepEqual(
      await service.handlePullRequestEvent(
        makeEvent({
          pullRequest: { ...makeEvent().pullRequest, draft: true },
        }),
      ),
      { status: 'ignored', reason: 'draft_pr' },
    )
    assert.deepEqual(
      await service.handlePullRequestEvent(
        makeEvent({
          pullRequest: { ...makeEvent().pullRequest, fork: true },
        }),
      ),
      { status: 'ignored', reason: 'fork_pr' },
    )
    assert.deepEqual(
      await service.handlePullRequestEvent(
        makeEvent({
          pullRequest: { ...makeEvent().pullRequest, authorType: 'Bot' },
        }),
      ),
      { status: 'ignored', reason: 'bot_author' },
    )

    await service.updateSettings({
      ...(await service.getSettings()),
      reviewDrafts: true,
      reviewForks: true,
      reviewBots: true,
    })
    const accepted = await service.handlePullRequestEvent(
      makeEvent({
        pullRequest: {
          ...makeEvent().pullRequest,
          draft: true,
          fork: true,
          authorType: 'Bot',
        },
      }),
    )
    assert.equal(accepted.status, 'queued')
  })

  it('records installations without auto-approving them', async (t) => {
    const { service } = createTestContext(t, () => requestChangesResult)
    await service.handleInstallationEvent({
      action: 'created',
      installationId: 77,
      accountLogin: 'new-org',
      accountType: 'Organization',
    })
    const installations = await service.listInstallations()
    assert.equal(installations.length, 1)
    assert.equal(installations[0]?.id, 77)
    assert.equal(installations[0]?.allowed, false)
  })
})

describe('ReviewService processing', () => {
  it('publishes anchored comments, folds unanchored findings into the body and fails the check', async (t) => {
    const { service, github, runner } = createTestContext(
      t,
      () => requestChangesResult,
    )
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    assert.equal(outcome.status, 'queued')
    if (outcome.status !== 'queued') return

    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'completed')
    assert.equal(run?.verdict, 'request_changes')
    assert.equal(run?.checkConclusion, 'failure')
    assert.equal(run?.reviewUrl?.includes('pullrequestreview'), true)

    assert.equal(github.reviews.length, 1)
    const review = github.reviews[0]
    assert.equal(review?.event, 'REQUEST_CHANGES')
    assert.equal(review?.comments.length, 2)
    assert.deepEqual(
      review?.comments.map((comment) => [
        comment.path,
        comment.line,
        comment.startLine,
      ]),
      [
        ['src/session.ts', 11, undefined],
        ['src/session.ts', 12, 10],
      ],
    )
    assert.match(review?.body ?? '', /Findings outside the diff/)
    assert.match(review?.body ?? '', /docs\/missing\.md/)
    assert.match(review?.body ?? '', /Line is not part of the diff/)

    assert.equal(github.checks.length, 2)
    assert.equal(github.checks[0]?.name, 'Randbemerkung')
    assert.equal(github.checks[0]?.status, 'in_progress')
    assert.equal(github.checks[0]?.checkRunId, null)
    assert.equal(github.checks[1]?.status, 'completed')
    assert.equal(github.checks[1]?.checkRunId, 901)
    assert.equal(run.checkRunId, 901)
    assert.equal(github.checks.at(-1)?.conclusion, 'failure')

    const detail = await service.getRun(outcome.runId)
    assert.equal(detail?.findings.length, 4)
    assert.deepEqual(
      detail?.findings.map((finding) => finding.anchored),
      [false, true, true, false],
    )

    const runnerInput = runner.inputs[0]
    assert.equal(runnerInput?.installationToken, 'installation-token')
    assert.equal(
      runnerInput?.repository.cloneUrl,
      'https://github.com/acme/widgets.git',
    )
    assert.match(runnerInput?.instructions ?? '', /acme\/widgets/)
    assert.equal(runnerInput?.model, 'demo-model')
  })

  it('fails closed when the agent runner throws', async (t) => {
    const { service, github } = createTestContext(t, () => {
      throw new Error('agent crashed')
    })
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')

    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'failed')
    assert.match(run?.error ?? '', /agent crashed/)
    assert.equal(github.reviews.length, 0)
    assert.equal(github.checks.length, 2)
    assert.equal(github.checks.at(-1)?.conclusion, 'failure')
    assert.match(github.checks.at(-1)?.summary ?? '', /fails closed/)
    assert.equal(run?.checkConclusion, 'failure')
  })

  it('fails closed when the agent result violates the schema', async (t) => {
    const { service, github } = createTestContext(
      t,
      () => ({ verdict: 'ship-it' }) as unknown as ReviewResult,
    )
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')

    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'failed')
    assert.match(run?.error ?? '', /Invalid review result/)
    assert.equal(github.reviews.length, 0)
    assert.equal(github.checks.at(-1)?.conclusion, 'failure')
  })

  it('downgrades request_changes to a non-blocking comment when configured', async (t) => {
    const { service, github } = createTestContext(t, () => ({
      verdict: 'request_changes',
      summary: 'One non-blocking suggestion.',
      findings: [],
    }))
    await allowInstallation(service)
    await service.updateSettings({
      ...(await service.getSettings()),
      blockOnRequestChanges: false,
    })
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')

    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'completed')
    assert.equal(github.reviews[0]?.event, 'COMMENT')
    assert.equal(github.checks.at(-1)?.conclusion, 'success')
    assert.match(github.checks.at(-1)?.title ?? '', /changes suggested/)
  })

  it('retries a failed run as a new queued run', async (t) => {
    let fail = true
    const { service, github } = createTestContext(t, () => {
      if (fail) throw new Error('temporary failure')
      return {
        verdict: 'approve',
        summary: 'Ready to merge.',
        findings: [],
      }
    })
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')
    await service.processRun(outcome.runId)

    fail = false
    const retry = await service.createRetry(outcome.runId)
    assert.ok(retry)
    assert.notEqual(retry.id, outcome.runId)
    assert.equal(retry.trigger, 'manual')
    assert.equal(retry.status, 'queued')

    const retried = await service.processRun(retry.id)
    assert.equal(retried?.status, 'completed')
    assert.equal(retried?.verdict, 'approve')

    const original = await service.getRun(outcome.runId)
    assert.equal(original?.status, 'failed')
    assert.equal(original?.checkRunId, retried?.checkRunId)
    assert.deepEqual(
      github.checks.map((check) => [
        check.status,
        check.checkRunId,
        check.conclusion,
      ]),
      [
        ['in_progress', null, undefined],
        ['completed', 901, 'failure'],
        ['in_progress', 901, undefined],
        ['completed', 901, 'success'],
      ],
    )
  })

  it('uses the original check when recovering, then creates a new one for a renamed check', async (t) => {
    const { service, store, github } = createTestContext(
      t,
      () => requestChangesResult,
    )
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')
    await store.updateReviewRun(outcome.runId, {
      status: 'running',
      checkRunId: 127,
      checkName: 'Original',
    })
    await store.recoverRunningRuns()
    await service.updateSettings({
      ...(await service.getSettings()),
      checkName: 'Renamed',
    })
    const recovered = await service.processRun(outcome.runId)
    assert.equal(recovered?.checkRunId, 127)
    assert.equal(recovered?.checkName, 'Original')
    const retry = await service.createRetry(outcome.runId)
    assert.ok(retry)
    const completed = await service.processRun(retry.id)
    assert.equal(completed?.checkName, 'Renamed')
    assert.notEqual(completed?.checkRunId, 127)
    assert.deepEqual(
      github.checks.map((check) => check.checkRunId),
      [127, 127, null, 903],
    )
  })

  it('does not run the agent if opening the check fails', async (t) => {
    const { service, github, runner } = createTestContext(
      t,
      () => requestChangesResult,
    )
    const write = github.writeCheckRun.bind(github)
    github.writeCheckRun = async (input) => {
      if (input.status === 'in_progress') throw new Error('no check permission')
      return write(input)
    }
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')
    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'failed')
    assert.equal(run?.checkConclusion, 'failure')
    assert.equal(runner.calls, 0)
    assert.equal(github.reviews.length, 0)
  })

  it('retains the posted review and fails the same check if finalization fails', async (t) => {
    const { service, github } = createTestContext(t, () => ({
      verdict: 'approve',
      summary: 'Reviewed.',
      findings: [],
    }))
    const write = github.writeCheckRun.bind(github)
    github.writeCheckRun = async (input) => {
      if (input.conclusion === 'success') throw new Error('completion rejected')
      return write(input)
    }
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')
    const run = await service.processRun(outcome.runId)
    assert.equal(run?.status, 'failed')
    assert.equal(run?.checkRunId, 901)
    assert.equal(run?.reviewId, 701)
    assert.equal(github.checks.at(-1)?.checkRunId, 901)
    assert.equal(github.checks.at(-1)?.conclusion, 'failure')
  })

  it('resets interrupted running jobs back to queued on recovery', async (t) => {
    const { service, store } = createTestContext(t, () => ({
      verdict: 'approve',
      summary: 'ok',
      findings: [],
    }))
    await allowInstallation(service)
    const outcome = await service.handlePullRequestEvent(makeEvent())
    if (outcome.status !== 'queued') throw new Error('expected queued')
    await store.updateReviewRun(outcome.runId, { status: 'running' })

    const recovered = await store.recoverRunningRuns()
    assert.equal(recovered, 1)
    assert.deepEqual(await store.listRunIdsByStatus('queued'), [outcome.runId])
  })
})
