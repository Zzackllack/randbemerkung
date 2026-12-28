import type { RunnerConfig } from './config'
import { withNetwork } from './docker'
import type { Worker } from './execution'
import { createRelay, listenOnGateway } from './relay'
import { runWorker } from './worker'

export function createModelWorker(
  config: Pick<RunnerConfig, 'image' | 'route'>,
  fetchImpl: typeof fetch = fetch,
): Worker {
  return async (job) => {
    const { input, signal, onModel } = job
    const relay = createRelay(
      config.route,
      input.model,
      input.runId,
      signal,
      fetchImpl,
    )
    return withNetwork(job, async (network, gateway) => {
      const listener = await listenOnGateway(relay, gateway)
      try {
        const result = await runWorker(
          { ...job, signal: relay.signal },
          config.image,
          { network, baseUrl: listener.baseUrl, token: relay.token },
        )
        const model = relay.effectiveModel()
        const json = JSON.stringify([result, model])
        if (json.includes(relay.token) || json.includes(config.route.apiKey)) {
          throw new Error('Unexpected credential in review')
        }
        onModel?.(model)
        return result
      } catch (error) {
        // Preserve the model failure if the relay stopped the attached CLI.
        relay.signal.throwIfAborted()
        throw error
      } finally {
        listener.close()
      }
    })
  }
}
