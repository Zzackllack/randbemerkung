import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { it } from 'node:test'
import { makeRepository } from '../test/repository'
import { createExecutor } from './execution'
import { offlineWorker, result, transcript } from './fixtures'

it('authenticates with git, checks out the exact head and diffs from the merge base', async (t) => {
  const { request, command, remote, runs } = await makeRepository(t)
  const execute = createExecutor(
    offlineWorker('agent-container:test'),
    runs,
    async (file, args, options) => {
      if (file === '/usr/bin/git') return command(file, args, options)
      assert.equal(file, '/usr/bin/docker')
      if (args[0] !== 'start') return ''
      const [folder] = await readdir(runs)
      assert.ok(folder)
      const read = (file: string) => readFile(join(runs, folder, file), 'utf8')
      assert.equal(await read('repo/session.ts'), 'new code\n')
      assert.equal(
        (await read('repo/.git/HEAD')).trim(),
        request.pullRequest.headSha,
      )
      assert.doesNotMatch(
        await read('repo/.git/config'),
        /credential|remote|token/i,
      )
      assert.ok(
        !(await read('repo/.git/FETCH_HEAD')).includes(
          request.installationToken,
        ),
      )
      const diff = await read('change.patch')
      assert.match(diff, /\+new code/)
      assert.doesNotMatch(diff, /base-only/)
      return transcript()
    },
  )
  assert.deepEqual(await execute(request, AbortSignal.timeout(10000)), result)
  assert.ok(remote.authenticated() >= 2)
  assert.deepEqual(await readdir(runs), [])
})

it('removes a refused checkout without contacting the worker', async (t) => {
  const { request, command, remote, runs } = await makeRepository(t)
  let worker = false
  const execute = createExecutor(
    offlineWorker('agent-container:test'),
    runs,
    async (file, args, options) => {
      if (file !== '/usr/bin/git') {
        worker = true
        return ''
      }
      return command(file, args, options)
    },
  )
  await assert.rejects(
    execute(
      { ...request, installationToken: 'wrong-token' },
      AbortSignal.timeout(10000),
    ),
    /Runner subprocess failed/,
  )
  assert.equal(remote.authenticated(), 0)
  assert.equal(worker, false)
  assert.deepEqual(await readdir(runs), [])
})
