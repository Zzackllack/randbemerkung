import { access } from 'node:fs/promises'
import { serve } from '@hono/node-server'
import { createRunnerApp } from './app'
import { loadRunnerConfig } from './config'
import { createExecutor } from './execution'
import { createModelWorker } from './model-worker'

async function main() {
  const config = loadRunnerConfig(process.env)
  if (process.getuid?.() !== 1000)
    throw new Error('Expected the dedicated agent user')
  await Promise.all(
    [
      '/usr/local/bin/workspace-entrypoint',
      '/var/run/docker.sock',
      '/opt/opencode/opencode',
    ].map((file) => access(file)),
  )

  const shutdown = new AbortController()
  const app = createRunnerApp(
    config,
    createExecutor(createModelWorker(config)),
    shutdown.signal,
  )
  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    () => console.info('Review runner listening'),
  )
  const stop = () => {
    shutdown.abort()
    server.close()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error &&
    error.message.startsWith('Invalid runner configuration')
      ? error.message
      : 'Review runner requires a dedicated agent-container with internal Docker'
  console.error(message)
  process.exitCode = 1
})
