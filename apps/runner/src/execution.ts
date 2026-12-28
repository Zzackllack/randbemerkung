import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExecuteReview } from './app'
import { checkout } from './checkout'
import { type Command, runCommand } from './command'
import { runWorker } from './worker'

export function createExecutor(
  image: string,
  root = '/workspace/.randbemerkung/runs',
  command: Command = runCommand,
): ExecuteReview {
  return async (input, signal) => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const workspace = await mkdtemp(join(root, 'review-'))
    try {
      await checkout(input, workspace, signal, command)
      signal.throwIfAborted()
      return await runWorker(input, workspace, image, signal, command)
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
