import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildReviewInstructions } from './prompt'

describe('buildReviewInstructions', () => {
  it('includes repository context and the result contract', () => {
    const prompt = buildReviewInstructions({
      repository: 'acme/widgets',
      pullRequestNumber: 42,
      title: 'Fix session expiry',
      author: 'dev',
      baseSha: 'base',
      headSha: 'head',
    })
    assert.match(prompt, /acme\/widgets/)
    assert.match(prompt, /#42/)
    assert.match(prompt, /"verdict"/)
    assert.match(prompt, /"findings"/)
  })
})
