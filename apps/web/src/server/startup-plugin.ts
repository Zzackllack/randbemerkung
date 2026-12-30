import { definePlugin } from 'nitro'

/**
 * Nitro runtime plugin: validate web auth config, open the auth SQLite
 * database and apply migrations before the server handles requests.
 */
export default definePlugin(async () => {
  try {
    const { getWebAuth } = await import('./auth')
    const webAuth = getWebAuth()
    console.log(
      JSON.stringify({
        event: 'web_auth_ready',
        databasePath: webAuth.config.databasePath,
        oidcProviders: webAuth.config.oidcProviders.map((p) => p.providerId),
        github: Boolean(webAuth.config.github),
        localAdminEnabled: webAuth.config.localAdminEnabled,
      }),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error'
    console.error(`Web auth startup failed: ${message}`)
    process.exit(1)
  }
})
