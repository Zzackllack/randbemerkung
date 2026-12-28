import type { Logger } from './logger'

/**
 * In-process FIFO worker. One review runs at a time so a single instance does
 * not stampede the agent runtime. Swap for a durable queue when scaling out.
 */
export class RunQueue {
  private readonly pending: string[] = []
  private readonly known = new Set<string>()
  private draining = false
  private readonly idleWaiters: Array<() => void> = []

  constructor(
    private readonly processRun: (runId: string) => Promise<unknown>,
    private readonly logger: Logger,
  ) {}

  enqueue(runId: string): void {
    if (this.known.has(runId)) return
    this.known.add(runId)
    this.pending.push(runId)
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.pending.length > 0) {
        const runId = this.pending.shift()
        if (!runId) break
        this.known.delete(runId)
        try {
          await this.processRun(runId)
        } catch (error) {
          this.logger.error('queue_job_failed', {
            runId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    } finally {
      this.draining = false
      if (this.pending.length > 0) {
        void this.drain()
      } else {
        for (const resolve of this.idleWaiters.splice(0)) resolve()
      }
    }
  }

  whenIdle(): Promise<void> {
    if (!this.draining && this.pending.length === 0) return Promise.resolve()
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }
}
