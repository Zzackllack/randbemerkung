import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  normalizeInstallationWebhook,
  normalizePullRequestWebhook,
} from './webhook'

const basePayload = {
  action: 'opened',
  installation: { id: 7 },
  repository: {
    id: 100,
    full_name: 'acme/widgets',
    private: false,
    owner: { login: 'acme', type: 'Organization' },
  },
  pull_request: {
    number: 12,
    title: 'Add session checks',
    draft: false,
    user: { login: 'dev', type: 'User' },
    head: { sha: 'head', ref: 'feature', repo: { id: 100 } },
    base: { sha: 'base', ref: 'main' },
    html_url: 'https://github.com/acme/widgets/pull/12',
  },
}

describe('normalizePullRequestWebhook', () => {
  it('normalizes a same-repository pull request', () => {
    const event = normalizePullRequestWebhook('delivery-1', basePayload)
    assert.equal(event.deliveryId, 'delivery-1')
    assert.equal(event.installationId, 7)
    assert.equal(event.account.login, 'acme')
    assert.equal(event.pullRequest.fork, false)
    assert.equal(event.pullRequest.headSha, 'head')
  })

  it('marks pull requests from another repository or deleted fork as forks', () => {
    const forkPayload = {
      ...basePayload,
      pull_request: {
        ...basePayload.pull_request,
        head: { ...basePayload.pull_request.head, repo: { id: 999 } },
      },
    }
    assert.equal(
      normalizePullRequestWebhook('d2', forkPayload).pullRequest.fork,
      true,
    )

    const deletedForkPayload = {
      ...basePayload,
      pull_request: {
        ...basePayload.pull_request,
        head: { ...basePayload.pull_request.head, repo: null },
      },
    }
    assert.equal(
      normalizePullRequestWebhook('d3', deletedForkPayload).pullRequest.fork,
      true,
    )
  })

  it('rejects payloads without an installation', () => {
    const broken = { ...basePayload, installation: undefined }
    assert.throws(() => normalizePullRequestWebhook('d4', broken))
  })
})

describe('normalizeInstallationWebhook', () => {
  it('extracts account details', () => {
    assert.deepEqual(
      normalizeInstallationWebhook({
        action: 'created',
        installation: {
          id: 7,
          account: { login: 'acme', type: 'Organization' },
        },
      }),
      {
        action: 'created',
        installationId: 7,
        accountLogin: 'acme',
        accountType: 'Organization',
      },
    )
  })
})
