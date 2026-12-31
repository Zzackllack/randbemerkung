import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { it } from 'node:test'
import { makeRepository } from '../test/repository'
import { createExecutor } from './execution'
import { offlineWorker, result, transcript } from './fixtures'
import { workerGitEnv } from './worker'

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
      await assert.rejects(read('repo/.git/FETCH_HEAD'), { code: 'ENOENT' })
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

it('allows local Git inspection with transports disabled in the worker', async (t) => {
  const { request, command, runs } = await makeRepository(t)
  const execute = createExecutor(
    async ({ workspace, signal }) => {
      const cwd = join(workspace, 'repo')
      const git = (args: string[], env = workerGitEnv) =>
        command('/usr/bin/git', args, {
          cwd,
          signal,
          env: { PATH: '/usr/bin:/bin', ...env },
        })
      assert.equal(await git(['status', '--porcelain']), '')
      assert.equal(await git(['remote']), '')
      assert.equal(
        (await git(['rev-parse', 'HEAD'])).trim(),
        request.pullRequest.headSha,
      )

      // Verify the same local endpoint works when the file transport is enabled.
      const probe = ['ls-remote', cwd, 'HEAD']
      const refs = await git(probe, {
        ...workerGitEnv,
        GIT_ALLOW_PROTOCOL: 'file',
      })
      assert.equal(refs.trim(), `${request.pullRequest.headSha}\tHEAD`)
      await assert.rejects(git(probe), /Runner subprocess failed/)
      return result
    },
    runs,
    command,
  )
  await execute(request, AbortSignal.timeout(10000))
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
