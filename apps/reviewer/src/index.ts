import { serve } from '@hono/node-server'
import { HttpAgentRunner } from '@randbemerkung/agent'
import type { GitHubGateway } from '@randbemerkung/core'
import { createReviewStore, openDatabase } from '@randbemerkung/db'
import { GitHubAppGateway } from '@randbemerkung/github'
import { createApp } from './app'
import { type AppConfig, ConfigError, loadConfig } from './config'
import { DEMO_TITLES, DemoAgentRunner, DemoGitHubGateway } from './demo'
import { createLogger } from './logger'
import { createModelCatalog } from './models'
import { RunQueue } from './queue'
import { ReviewService } from './service'

async function main(): Promise<void> {
  let config: AppConfig
  try {
    config = loadConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Configuration error: ${error.message}`)
      process.exit(1)
    }
    throw error
  }

  const logger = createLogger('reviewer')
  const opened = openDatabase(config.databasePath, config.migrationsDir)
  const store = createReviewStore(opened.db)

  const github: GitHubGateway =
    config.mode === 'production'
      ? new GitHubAppGateway(config.github)
      : new DemoGitHubGateway()

  const runner =
    config.mode === 'production'
      ? new HttpAgentRunner({
          url: config.agent.url,
          token: config.agent.token,
          name: config.agent.name,
        })
      : new DemoAgentRunner(config.demoDelayMs)

  const modelCatalog = createModelCatalog({
    defaultModel: config.defaultModel,
    availableModels: config.availableModels,
    catalogUrl: config.modelCatalogUrl,
    catalogPrefix: config.modelCatalogPrefix,
    catalogApiKey: config.modelCatalogApiKey,
    logger,
  })

  const service = new ReviewService({
    store,
    github,
    runner,
    modelCatalog,
    config,
    logger,
  })
  const queue = new RunQueue((runId) => service.processRun(runId), logger)
  const app = createApp({ config, service, queue, github, logger })

  const recovered = await store.recoverRunningRuns()
  if (recovered > 0) {
    logger.warn('recovered_interrupted_runs', { count: recovered })
  }

  if (config.mode === 'demo') {
    await service.ensureDemoInstallation()
    if ((await store.countRuns()) === 0) {
      for (const title of [DEMO_TITLES[0], DEMO_TITLES[1]]) {
        const outcome = await service.simulateDemoPullRequest({ title })
        if (outcome.status === 'queued') queue.enqueue(outcome.runId)
      }
      logger.info('demo_runs_seeded', { count: 2 })
    }
  }

  for (const runId of await store.listRunIdsByStatus('queued')) {
    queue.enqueue(runId)
  }

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      logger.info('reviewer_listening', {
        host: config.host,
        port: info.port,
        mode: config.mode,
        runner: runner.name,
      })
    },
  )

  let shuttingDown = false
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info('reviewer_shutting_down', { signal })
    const force = setTimeout(() => {
      process.exit(0)
    }, 5000)
    force.unref()
    server.close(() => {
      opened.close()
      process.exit(0)
    })
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

main().catch((error) => {
  console.error(
    `Reviewer failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  )
  process.exit(1)
})
