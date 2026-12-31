import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { type Command, runCommand } from './command'
import { createExecutor } from './execution'
import { config, input, offlineWorker, result, transcript } from './fixtures'

async function workspaceRoot(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'runner-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const image = 'agent-container:test'

it('separates checkout credentials from the per-run worker and cleans up', async (t) => {
  const root = await workspaceRoot(t)
  const calls: Parameters<Command>[] = []
  const workspaces = new Set<string>()
  const command: Command = async (file, args, options) => {
    calls.push([file, args, options])
    if (args[0] === 'start') {
      const [path] = await readdir(root)
      assert.ok(path)
      const workspace = join(root, path)
      assert.equal((await stat(workspace)).mode & 0o777, 0o700)
      workspaces.add(workspace)
      return transcript()
    }
    if (args[0] === 'rev-parse') return input.pullRequest.headSha
    return ''
  }
  const execute = createExecutor(offlineWorker(image), root, command)
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await execute(input, new AbortController().signal), result)
    assert.deepEqual(await readdir(root), [])
  }
  assert.equal(workspaces.size, 2)
  assert.equal(calls.filter(([, args]) => args.includes('fetch')).length, 2)
  for (const [file, args, options] of calls) {
    assert.ok(!JSON.stringify(args).includes(input.installationToken))
    assert.ok(!JSON.stringify(options).includes(config.token))
    assert.ok(!options.stdin?.includes(input.installationToken))
    assert.equal(
      options.env.GIT_INSTALLATION_TOKEN,
      args.includes('fetch') ? input.installationToken : undefined,
    )
    for (const name of [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'SSH_AUTH_SOCK',
      'AGENT_RUNNER_TOKEN',
      'GITHUB_APP_PRIVATE_KEY',
    ]) {
      assert.equal(options.env[name], undefined)
    }
    if (file === '/usr/bin/git') {
      assert.equal(options.env.GIT_TERMINAL_PROMPT, '0')
      assert.equal(options.env.GIT_ALLOW_PROTOCOL, 'https')
      assert.equal(options.env.GIT_CONFIG_GLOBAL, '/dev/null')
      if (args.includes('fetch')) {
        assert.ok(args.includes('http.followRedirects=false'))
        assert.deepEqual(args.slice(-3), [
          input.repository.cloneUrl,
          input.pullRequest.baseSha,
          input.pullRequest.headSha,
        ])
      }
      continue
    }
    assert.equal(file, '/usr/bin/docker')
    if (args[0] === 'create') {
      assert.ok(args.includes('--read-only'))
      assert.equal(args[args.indexOf('--network') + 1], 'none')
      assert.equal(options.env.REVIEW_MODEL_TOKEN, 'test-temporary-token')
      assert.ok(!JSON.stringify(args).includes('test-temporary-token'))
      assert.ok(args.includes('--security-opt=no-new-privileges'))
      assert.ok(args.includes('--cap-drop=ALL'))
      assert.ok(args.includes('OPENCODE_DISABLE_PROJECT_CONFIG=true'))
      assert.ok(!args.join(' ').includes('docker.sock'))
      assert.deepEqual(args.slice(-6), [
        image,
        'run',
        '--format',
        'json',
        '--model',
        'review/selected',
      ])
      const workspace = [...workspaces].find((path) =>
        args.includes(`type=bind,src=${path}/repo,dst=/workspace/repo`),
      )
      assert.ok(workspace)
      assert.deepEqual(
        args.flatMap((arg, i) => (arg === '--mount' ? [args[i + 1]] : [])),
        [
          `type=bind,src=${workspace}/repo,dst=/workspace/repo`,
          `type=bind,src=${workspace}/repo/.git,dst=/workspace/repo/.git,readonly`,
          `type=bind,src=${workspace}/change.patch,dst=/workspace/change.patch,readonly`,
        ],
      )
      assert.ok(args.includes('GIT_ALLOW_PROTOCOL='))
      assert.ok(args.includes('GIT_OPTIONAL_LOCKS=0'))
    } else if (args[0] === 'start') {
      assert.match(options.stdin ?? '', /Review the complete diff/)
      assert.match(options.stdin ?? '', /change\.patch/)
    } else {
      assert.deepEqual(args.slice(0, 3), ['rm', '--force', '--volumes'])
    }
  }
})

it('hands only the prompt, model and run ID to the worker after checkout', async (t) => {
  const root = await workspaceRoot(t)
  const execute = createExecutor(
    async (job) => {
      assert.deepEqual(job.input, {
        runId: input.runId,
        model: input.model,
        instructions: input.instructions,
      })
      assert.ok(!JSON.stringify(job).includes(input.installationToken))
      return result
    },
    root,
    async (_file, args) =>
      args[0] === 'rev-parse' ? input.pullRequest.headSha : '',
  )
  assert.deepEqual(await execute(input, new AbortController().signal), result)
})

it('removes partial checkouts and kills the container even after cancellation', async (t) => {
  const root = await workspaceRoot(t)
  for (const failure of [
    'fetch',
    'rev-parse',
    'create',
    'start',
    'abort',
    'parse',
    'rm',
  ]) {
    const controller = new AbortController()
    const actions: string[] = []
    const command: Command = async (_file, args, { signal }) => {
      const action = args.includes('fetch') ? 'fetch' : args[0]
      assert.ok(action)
      actions.push(action)
      if (action === 'rm') assert.equal(signal.aborted, false)
      if (action === 'rev-parse')
        return failure === 'rev-parse' ? 'wrong' : input.pullRequest.headSha
      if (action === failure) throw new Error('test failure')
      if (action === 'start') {
        if (failure === 'abort') {
          controller.abort()
          signal.throwIfAborted()
        }
        return failure === 'parse' ? 'invalid' : transcript()
      }
      return ''
    }
    await assert.rejects(
      createExecutor(
        offlineWorker(image),
        root,
        command,
      )(input, controller.signal),
    )
    if (failure === 'fetch' || failure === 'rev-parse')
      assert.ok(!actions.includes('create'))
    else assert.equal(actions.at(-1), 'rm')
    assert.deepEqual(await readdir(root), [])
  }
})

it('runs a bounded process with explicit env, pipes stdin and never echoes diagnostics', async () => {
  const opts = {
    cwd: '/',
    signal: AbortSignal.timeout(3000),
    env: { SAFE: 'ok' },
  }
  const echo =
    'process.stdin.pipe(process.stdout); process.stderr.write("hidden")'
  assert.equal(
    await runCommand(process.execPath, ['-e', echo], {
      ...opts,
      stdin: 'test input',
    }),
    'test input',
  )
  // Node on macOS can add __CF_USER_TEXT_ENCODING during startup. Inspect
  // the environment passed to the child before a JS runtime can alter it.
  const env = await runCommand('/usr/bin/env', [], opts)
  assert.equal(env, 'SAFE=ok\n')
  for (const [cmd, args] of [
    ['/missing/runner-binary', []],
    [process.execPath, ['-e', 'console.error("secret"); process.exit(1)']],
    [process.execPath, ['-e', 'console.log("x".repeat(100))']],
  ] as const) {
    await assert.rejects(
      runCommand(cmd, [...args], { ...opts, maxOutputBytes: 10 }),
      { message: 'Runner subprocess failed' },
    )
  }
})

it('terminates the whole child process group at the deadline', {
  timeout: 3000,
}, async () => {
  const script = `require('node:child_process').spawn(process.execPath, ['-e','setTimeout(()=>{},10000)'],{stdio:'inherit'});setTimeout(()=>{},10000)`
  // An orphaned grandchild holding the pipe open would delay close by 10s.
  await assert.rejects(
    runCommand(process.execPath, ['-e', script], {
      cwd: '/',
      env: {},
      signal: AbortSignal.timeout(200),
    }),
    /Runner subprocess failed/,
  )
})
