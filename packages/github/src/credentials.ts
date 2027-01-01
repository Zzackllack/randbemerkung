import { createAppAuth } from '@octokit/auth-app'
import { type CheckoutTarget, ReviewFailure } from '@randbemerkung/core'
import { Octokit } from 'octokit'
import { z } from 'zod'
import { splitRepository } from './repository'

export interface AppIdentity {
  appId: number | string
  privateKey: string
}

const reviewPermissions = { pull_requests: 'write', checks: 'write' } as const
const checkoutPermissions = { contents: 'read' } as const
const refreshMargin = 2 * 60 * 1000

const tokenSchema = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/)
const installationGrant = z.object({
  token: tokenSchema,
  expires_at: z.iso.datetime(),
  permissions: z.record(z.string(), z.string()),
  repository_selection: z.literal('selected').optional(),
  repositories: z
    .array(
      z.object({
        id: z.number().int().positive(),
        full_name: z.string().min(1),
      }),
    )
    .length(1),
})

interface CachedClient {
  installationId: number
  fullName: string
  expiresAt: number
  client: Octokit
}

// One active review at a time. Cache only the API client for its repository.
// Checkout grants must never enter the publishing cache or be reused on retry.
export class AppCredentials {
  private readonly auth: ReturnType<typeof createAppAuth>
  private cached?: CachedClient

  constructor(
    identity: AppIdentity,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.auth = createAppAuth({
      appId: identity.appId,
      privateKey: identity.privateKey,
    })
  }

  private octokit(token: string) {
    return new Octokit({
      auth: token,
      // Never replay a POST with an ambiguous outcome or log a request body.
      retry: { enabled: false },
      throttle: { enabled: false },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      request: {
        fetch: (url: string, init: RequestInit) =>
          this.fetchImpl(url, {
            ...init,
            redirect: 'error',
            signal: AbortSignal.timeout(30_000),
          }),
      },
    })
  }

  private async issue(
    installationId: number,
    fullName: string,
    target?: CheckoutTarget,
  ) {
    const { repo } = splitRepository(fullName)
    const permissions = target ? checkoutPermissions : reviewPermissions
    const jwt = await this.auth({ type: 'app' })
    const app = this.octokit(jwt.token)
    const { data } = await app.rest.apps.createInstallationAccessToken({
      installation_id: installationId,
      ...(target
        ? { repository_ids: [target.repositoryId] }
        : { repositories: [repo] }),
      permissions,
    })
    // Inspect the actual grant. Octokit's installation auth cache can
    // reconstruct repository names and permissions from request options.
    const parsed = installationGrant.safeParse(data)
    if (!parsed.success) {
      const issued = tokenSchema.safeParse(data?.token)
      if (issued.success) await this.revoke(issued.data)
      throw new ReviewFailure('scope')
    }
    const grant = parsed.data
    const repository = grant.repositories[0]
    const expiresAt = Date.parse(grant.expires_at)
    const expected: Record<string, string> = {
      ...permissions,
      metadata: 'read',
    }
    if (
      !repository ||
      repository.full_name.toLowerCase() !== fullName.toLowerCase() ||
      (target && repository.id !== target.repositoryId) ||
      expiresAt <= Date.now() + refreshMargin ||
      Object.entries(permissions).some(
        ([key, value]) => grant.permissions[key] !== value,
      ) ||
      Object.entries(grant.permissions).some(
        ([key, value]) => expected[key] !== value,
      )
    ) {
      await this.revoke(grant.token)
      throw new ReviewFailure('scope')
    }
    return { token: grant.token, expiresAt }
  }

  discard(installationId: number) {
    if (this.cached?.installationId === installationId) this.cached = undefined
  }

  async client(installationId: number, fullName: string) {
    const cached = this.cached
    if (
      cached?.installationId === installationId &&
      cached.fullName === fullName &&
      cached.expiresAt > Date.now() + refreshMargin
    )
      return cached.client
    const { token, expiresAt } = await this.issue(installationId, fullName)
    const client = this.octokit(token)
    this.cached = { installationId, fullName, client, expiresAt }
    return client
  }

  /** Single-repository contents:read API client that revokes its token after use. */
  async withCheckoutClient<T>(
    target: CheckoutTarget,
    run: (client: Octokit) => Promise<T>,
  ): Promise<T> {
    return this.withCheckoutToken(target, (token) => run(this.octokit(token)))
  }

  async withCheckoutToken<T>(
    target: CheckoutTarget,
    run: (token: string) => Promise<T>,
  ): Promise<T> {
    const { token } = await this.issue(
      target.installationId,
      target.repoFullName,
      target,
    )
    let value: T
    try {
      value = await run(token)
    } catch (error) {
      // Preserve the runner failure (especially an exhausted 429 route).
      await this.revoke(token).catch(() => {})
      throw error
    }
    await this.revoke(token)
    return value
  }

  private async revoke(token: string) {
    try {
      await this.octokit(token).rest.apps.revokeInstallationAccessToken()
    } catch (error) {
      // The worker deadline can reach the one-hour token lifetime.
      if (error instanceof Error && 'status' in error && error.status === 401)
        return
      throw new ReviewFailure('revoke')
    }
  }
}
