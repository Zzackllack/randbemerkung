import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { CheckRunInput } from '@randbemerkung/core'
import { Octokit } from 'octokit'
import { publishCheck } from './checks'

const repository = { owner: 'acme', repo: 'widgets' }
const check: CheckRunInput = {
  installationId: 42,
  repoFullName: 'acme/widgets',
  headSha: '1'.repeat(40),
  name: 'Custom review',
  checkRunId: null,
  title: 'Reviewing',
  summary: 'Working',
  externalId: 'run-1',
  status: 'in_progress',
}

function fixture(firstStatus = 200) {
  const calls: {
    path: string
    method: string
    body: Record<string, unknown>
  }[] = []
  const client = new Octokit({
    retry: { enabled: false },
    throttle: { enabled: false },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    request: {
      fetch: async (url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body))
        calls.push({
          path: new URL(url).pathname,
          method: options.method ?? '',
          body,
        })
        if (calls.length === 1 && firstStatus >= 400)
          return Response.json({ message: 'refused' }, { status: firstStatus })
        return Response.json({ id: 57, head_sha: check.headSha, ...body })
      },
    },
  })
  return { client, calls }
}

it('creates an in-progress check then updates its ID without sending a head on PATCH', async () => {
  const { client, calls } = fixture()
  const started = await publishCheck(client, repository, check)
  const completed = await publishCheck(client, repository, {
    ...check,
    status: 'completed',
    conclusion: 'success',
    checkRunId: started.id,
  })
  assert.equal(completed.id, started.id)
  assert.deepEqual(
    calls.map((call) => [call.path, call.method]),
    [
      ['/repos/acme/widgets/check-runs', 'POST'],
      ['/repos/acme/widgets/check-runs/57', 'PATCH'],
    ],
  )
  assert.equal(calls[0]?.body.head_sha, check.headSha)
  assert.equal(calls[0]?.body.status, 'in_progress')
  assert.equal(calls[0]?.body.conclusion, undefined)
  assert.equal(calls[1]?.body.head_sha, undefined)
  assert.equal(calls[1]?.body.conclusion, 'success')
  assert.equal(calls[1]?.body.name, check.name)
  assert.equal(calls[1]?.body.external_id, check.externalId)
})

it('publishes action_required conclusions for human-gated checks', async () => {
  const { client, calls } = fixture()
  const result = await publishCheck(client, repository, {
    ...check,
    status: 'completed',
    conclusion: 'action_required',
    title: 'Human approval required',
  })
  assert.equal(result.id, 57)
  assert.equal(calls[0]?.body.status, 'completed')
  assert.equal(calls[0]?.body.conclusion, 'action_required')
})

it('only replaces checks that GitHub reports missing', async () => {
  const { client, calls } = fixture(404)
  const replacement = await publishCheck(client, repository, {
    ...check,
    checkRunId: 22,
  })
  assert.equal(replacement.id, 57)
  assert.deepEqual(
    calls.map((call) => call.method),
    ['PATCH', 'POST'],
  )
  for (const status of [403, 422, 503]) {
    const blocked = fixture(status)
    await assert.rejects(
      publishCheck(blocked.client, repository, { ...check, checkRunId: 22 }),
    )
    assert.equal(blocked.calls.length, 1)
  }
})

it('refuses to accept an update confirmed for a different commit', async () => {
  await assert.rejects(
    publishCheck(fixture().client, repository, {
      ...check,
      checkRunId: 57,
      headSha: 'other',
    }),
    /did not confirm/,
  )
})
