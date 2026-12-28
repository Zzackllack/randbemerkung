import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { it } from 'node:test'
import { z } from 'zod'
import { createRunnerApp } from '../src/app'
import { createExecutor } from '../src/execution'
import { config } from '../src/fixtures'
import { createModelWorker } from '../src/model-worker'
import { makeRepository } from './repository'

// The opt-in test only uses the reviewed worker image and a local provider
// double. No provider credential or external model request is needed.
const image =
  'ghcr.io/zzackllack/agent-container@sha256:2fd41af1cc97ed0c805a2461866d2a202299a697826ab2617d80dda965003f1d'
const route = {
  provider: 'bridge' as const,
  baseUrl: 'http://bridge.invalid/v1',
  apiKey: 'synthetic-model-credential',
  allowed: ['go-first', 'go-second'],
  fallbacks: ['go-second'],
}

const result = {
  verdict: 'comment',
  summary: 'Fixture review after a tool call.',
  findings: [],
}
const completion = z.object({
  model: z.string(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z
    .array(
      z.object({
        function: z.object({ name: z.string(), parameters: z.unknown() }),
      }),
    )
    .optional(),
  stream: z.boolean().optional(),
})

function reply(model: string, text: string, stream: boolean, shell?: string) {
  const common = {
    model,
    created: Math.floor(Date.now() / 1000),
    id: 'chatcmpl-fixture',
  }
  const delta = shell
    ? {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: {
              name: shell,
              arguments: JSON.stringify({
                command: 'git rev-parse HEAD && cat /workspace/change.patch',
                description: 'Read the fixture head and patch',
              }),
            },
          },
        ],
      }
    : { role: 'assistant', content: text }
  const finish_reason = shell ? 'tool_calls' : 'stop'
  if (!stream)
    return Response.json({
      ...common,
      object: 'chat.completion',
      choices: [{ index: 0, message: delta, finish_reason }],
    })
  const chunks = [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason },
  ].map(
    (choice) =>
      `data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [choice] })}\n\n`,
  )
  return new Response(`${chunks.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

it('uses the pinned OpenCode CLI, an internal Docker network and a tool-aware model double', {
  timeout: 80_000,
}, async (t) => {
  const { request, command, runs } = await makeRepository(t)
  let asked = false
  let inspected = false
  const models: string[] = []
  const provider: typeof fetch = async (url, options) => {
    assert.equal(String(url), 'http://bridge.invalid/v1/chat/completions')
    const body = completion.parse(JSON.parse(String(options?.body)))
    const headers = new Headers(options?.headers)
    assert.equal(headers.get('authorization'), `Bearer ${route.apiKey}`)
    assert.equal(headers.get('x-opencode-session'), request.runId)
    assert.doesNotMatch(
      JSON.stringify(body),
      /synthetic-model-credential|test-installation-token|test-runner-bearer-token/,
    )
    models.push(body.model)
    if (body.model === 'go-first')
      return new Response('rate limited', { status: 429 })
    const shell = body.tools?.find((tool) => tool.function.name === 'shell')
    if (!body.tools?.length) return reply(body.model, 'Fixture', !!body.stream)
    assert.ok(shell)
    if (!asked) {
      asked = true
      return reply(body.model, '', !!body.stream, shell.function.name)
    }
    const tool = body.messages.find((message) => message.role === 'tool')
    assert.ok(tool)
    const output = JSON.stringify(tool.content)
    assert.ok(output.includes(request.pullRequest.headSha))
    assert.ok(output.includes('+new code'))
    inspected = true
    return reply(body.model, JSON.stringify(result), !!body.stream)
  }
  let network: string | undefined
  let effective: string | undefined
  const execute = createExecutor(
    createModelWorker({ image, route }, provider),
    runs,
    async (file, args, options) => {
      if (args[0] === 'network' && args[1] === 'create') {
        assert.ok(args.includes('--internal'))
        network = args.at(-1)
      }
      if (args[0] === 'create') {
        assert.equal(args[args.indexOf('--network') + 1], network)
        assert.ok(!JSON.stringify(options.env).includes(route.apiKey))
      }
      return command(file, args, options)
    },
  )
  const review = await execute(
    { ...request, model: 'go-first' },
    AbortSignal.timeout(60_000),
    (id) => {
      effective = id
    },
  )
  assert.deepEqual(review, result)
  assert.equal(asked, true)
  assert.equal(inspected, true)
  assert.equal(models[0], 'go-first')
  assert.equal(models.at(-1), 'go-second')
  assert.equal(effective, 'go-second')
  assert.deepEqual(await readdir(runs), [])
  assert.ok(network)
  assert.equal(
    execFileSync(
      '/usr/bin/docker',
      ['network', 'ls', '--quiet', '--filter', `name=${network}`],
      { encoding: 'utf8' },
    ).trim(),
    '',
  )
})

it('stops the actual worker and returns HTTP 429 when the route is exhausted', {
  timeout: 45_000,
}, async (t) => {
  const { request, command, runs } = await makeRepository(t)
  const attempted = new Set<string>()
  const worker = createModelWorker({ image, route }, async (_url, options) => {
    attempted.add(completion.parse(JSON.parse(String(options?.body))).model)
    return new Response('untrusted upstream details', { status: 429 })
  })
  let name: string | undefined
  let network: string | undefined
  const execute = createExecutor(worker, runs, (file, args, options) => {
    if (args[0] === 'create') {
      name = args[args.indexOf('--name') + 1]
      network = args[args.indexOf('--network') + 1]
    }
    return command(file, args, options)
  })
  const app = createRunnerApp(
    { ...config, maxTimeoutMs: 30_000 },
    execute,
    new AbortController().signal,
  )
  const response = await app.request('/v1/review-runs', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ...request, model: 'go-first', timeoutMs: 30_000 }),
  })
  assert.equal(response.status, 429)
  assert.deepEqual(await response.json(), { error: 'rate_limited' })
  assert.deepEqual([...attempted], ['go-first', 'go-second'])
  assert.deepEqual(await readdir(runs), [])
  assert.ok(network && name)
  for (const [kind, id] of [
    ['network', network],
    ['container', name],
  ] as const) {
    const ids = execFileSync(
      '/usr/bin/docker',
      [
        kind,
        'ls',
        ...(kind === 'container' ? ['--all'] : []),
        '--quiet',
        '--filter',
        `name=${id}`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(ids.trim(), '')
  }
})
