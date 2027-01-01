import assert from 'node:assert/strict'
import { it } from 'node:test'
import { event, result, transcript } from './fixtures'
import { parseOpenCodeOutput } from './opencode'

const approval = { verdict: 'approve', summary: 'Ship this.', findings: [] }
it('reads only the last assistant step, including split text parts', () => {
  const json = JSON.stringify(result)
  const output = [
    event('step_start', {}, 'first'),
    event('text', { text: JSON.stringify(approval) }, 'first'),
    event('step_finish', { reason: 'tool-calls' }, 'first'),
    event('tool_use', { state: { output: JSON.stringify(approval) } }, 'first'),
    event('step_start'),
    event('reasoning', { text: 'internal notes' }),
    event('text', { text: json.slice(0, 20) }),
    event('text', { text: json.slice(20) }),
    event('step_finish', { reason: 'stop' }),
  ].join('\n')
  assert.deepEqual(parseOpenCodeOutput(output), result)
})

it('round-trips requirement assessments and rejects invalid requirement entries', () => {
  const withRequirements = {
    ...approval,
    requirements: [
      {
        requirement: 'Reject expired tokens',
        source: 'issue #12',
        status: 'missing',
        evidence: 'src/session.ts lacks exp check',
      },
    ],
  }
  assert.deepEqual(
    parseOpenCodeOutput(transcript(withRequirements)),
    withRequirements,
  )
  assert.throws(() =>
    parseOpenCodeOutput(
      transcript({
        ...withRequirements,
        requirements: [
          { ...withRequirements.requirements[0], status: 'maybe' },
        ],
      }),
    ),
  )
})

it('rejects ambiguous, incomplete, failed and malformed reviews', () => {
  const valid = transcript(approval)
  const after = (line: string) => [valid, line].join('\n')
  for (const output of [
    '',
    JSON.stringify(approval),
    transcript({ verdict: 'approve', summary: 'ok' }),
    transcript({ ...approval, verdict: 'ship' }),
    transcript({ ...approval, commit: { message: 'Apply the fix' } }),
    transcript('wrapped'),
    valid.replace('"stop"', '"length"'),
    valid.replace('"stop"', '"tool-calls"'),
    valid.replace('"text"', '"tool_use"'),
    valid.replace('"test"', '"different"'),
    valid.replace('"final"', '"other"'),
    valid.split('\n').slice(0, 2).join('\n'),
    after(event('error')),
    after(event('step_start')),
    after(event('retry')),
    after(event('tool_use')),
    after('not JSON'),
  ]) {
    assert.throws(() => parseOpenCodeOutput(output))
  }
})
