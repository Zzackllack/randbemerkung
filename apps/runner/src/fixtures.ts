import type { AgentRunInput, ReviewResult } from '@randbemerkung/core'

import type { Worker } from './execution'
import { runWorker } from './worker'

export function offlineWorker(image: string): Worker {
  return (job) =>
    runWorker(job, image, {
      network: 'none',
      token: 'test-temporary-token',
      baseUrl: 'http://127.0.0.1:1234/v1',
    })
}

export const input: AgentRunInput = {
  runId: '4fa24947-346b-468f-a88a-477d7f0e4109',
  model: 'review/test-model',
  repository: {
    fullName: 'acme/widgets',
    cloneUrl: 'https://github.com/acme/widgets.git',
  },
  pullRequest: {
    number: 7,
    title: 'Harden session expiry',
    author: 'dev',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
  },
  installationToken: 'test-installation-token',
  instructions: 'Review the complete diff.',
  timeoutMs: 5000,
}
export const config = { token: 'test-runner-bearer-token', maxTimeoutMs: 5000 }
export const result: ReviewResult = {
  verdict: 'request_changes',
  summary: 'Reject expired sessions.',
  findings: [
    {
      path: 'session.ts',
      line: 12,
      side: 'RIGHT',
      severity: 'major',
      body: 'The expiry check is missing.',
    },
  ],
}

export function event(
  type: string,
  fields: Record<string, unknown> = {},
  messageID = 'final',
) {
  return JSON.stringify({
    type,
    sessionID: 'test',
    part: { messageID, ...fields },
  })
}

export function transcript(payload: unknown = result) {
  return [
    event('step_start'),
    event('text', { text: JSON.stringify(payload) }),
    event('step_finish', { reason: 'stop' }),
  ].join('\n')
}
