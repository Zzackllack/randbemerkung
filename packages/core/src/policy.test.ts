import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluatePullRequestPolicy } from './events'

const defaults = {
  reviewDrafts: false,
  reviewForks: false,
  reviewBots: false,
}

describe('evaluatePullRequestPolicy', () => {
  it('accepts reviewable actions', () => {
    for (const action of [
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
    ]) {
      assert.deepEqual(
        evaluatePullRequestPolicy({
          action,
          draft: false,
          fork: false,
          authorType: 'User',
          settings: defaults,
        }),
        { accepted: true, action },
      )
    }
  })

  it('ignores unrelated actions without error', () => {
    assert.deepEqual(
      evaluatePullRequestPolicy({
        action: 'closed',
        draft: false,
        fork: false,
        authorType: 'User',
        settings: defaults,
      }),
      { accepted: false, reason: 'action_closed' },
    )
  })

  it('skips drafts, forks and bots by default', () => {
    const base = {
      action: 'opened',
      draft: false,
      fork: false,
      authorType: 'User',
      settings: defaults,
    }
    assert.equal(
      evaluatePullRequestPolicy({ ...base, draft: true }).accepted,
      false,
    )
    assert.equal(
      evaluatePullRequestPolicy({ ...base, fork: true }).accepted,
      false,
    )
    assert.equal(
      evaluatePullRequestPolicy({ ...base, authorType: 'Bot' }).accepted,
      false,
    )
  })

  it('honours opt-in settings', () => {
    const settings = {
      reviewDrafts: true,
      reviewForks: true,
      reviewBots: true,
    }
    assert.equal(
      evaluatePullRequestPolicy({
        action: 'opened',
        draft: true,
        fork: true,
        authorType: 'Bot',
        settings,
      }).accepted,
      true,
    )
  })
})
