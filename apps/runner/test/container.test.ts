import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readdir } from 'node:fs/promises'
import { it } from 'node:test'
import { serve } from '@hono/node-server'
import { HttpAgentRunner } from '@randbemerkung/agent'
import { createRunnerApp } from '../src/app'
import { createExecutor } from '../src/execution'
import { config, offlineWorker } from '../src/fixtures'
import { makeRepository } from './repository'

it('runs a disposable process fixture via the real bridge, Git and Docker CLI', async (t) => {
  const docker = process.env.FIXTURE_DOCKER ?? '/usr/bin/docker'
  const image = process.env.FIXTURE_IMAGE
  assert.ok(image && /^randbemerkung-worker-fixture:[a-z0-9-]+$/.test(image))
  const { request, command, runs } = await makeRepository(t)
  const workers: string[] = []
  const execute = createExecutor(
    offlineWorker(image),
    runs,
    async (file, args, options) => {
      if (file === '/usr/bin/docker' && args[0] === 'create') {
        const name = args[args.indexOf('--name') + 1]
        assert.ok(name)
        workers.push(name)
      }
      return command(file === '/usr/bin/docker' ? docker : file, args, options)
    },
  )
  const app = createRunnerApp(config, execute, new AbortController().signal)
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const url = `http://127.0.0.1:${addr.port}`
  const client = new HttpAgentRunner({ url, token: config.token })
  assert.deepEqual(await client.run(request), {
    verdict: 'comment',
    summary: 'Fixture checkout and isolation passed.',
    findings: [],
  })
  assert.deepEqual(await readdir(runs), [])

  await assert.rejects(
    client.run({
      ...request,
      instructions: `${request.instructions} simulate-failure`,
    }),
    /HTTP 502/,
  )
  assert.deepEqual(await readdir(runs), [])

  const response = await fetch(`${url}/v1/review-runs`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...request,
      timeoutMs: 2000,
      instructions: `${request.instructions} simulate-timeout`,
    }),
  })
  assert.equal(response.status, 504)
  assert.deepEqual(await readdir(runs), [])
  assert.equal(workers.length, 3)
  for (const name of workers) {
    const containers = execFileSync(
      docker,
      ['ps', '--all', '--quiet', '--filter', `name=${name}`],
      { encoding: 'utf8' },
    )
    assert.equal(containers.trim(), '')
  }
})
