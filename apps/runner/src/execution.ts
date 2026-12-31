import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentRunInput, ReviewResult } from '@randbemerkung/core'
import type { ExecuteReview } from './app'
import { checkout } from './checkout'
import { type Command, runCommand } from './command'

export interface Job {
  input: Pick<AgentRunInput, 'runId' | 'model' | 'instructions'>
  workspace: string
  command: Command
  signal: AbortSignal
  onModel?: (model: string) => void
}

export type Worker = (job: Job) => Promise<ReviewResult>

export function createExecutor(
  worker: Worker,
  root = '/workspace/.randbemerkung/runs',
  command: Command = runCommand,
): ExecuteReview {
  return async (input, signal, onModel) => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const workspace = await mkdtemp(join(root, 'review-'))
    try {
      await checkout(input, workspace, signal, command)
      signal.throwIfAborted()
      // A type-only projection would still pass the checkout credential at runtime.
      const { runId, model, instructions } = input
      return await worker({
        input: { runId, model, instructions },
        workspace,
        signal,
        command,
        onModel,
      })
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
