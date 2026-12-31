import type {
  AuditActor,
  GitHubGateway,
  Installation,
  InstallationState,
  ReviewStore,
} from '@randbemerkung/core'
import type { InstallationWebhookEvent } from '@randbemerkung/github'
import type { Logger } from './logger'

export function canReview(installation: Installation | null): boolean {
  return installation?.state === 'active' && installation.allowed
}

function nextState(action: string): InstallationState | undefined {
  switch (action) {
    case 'deleted':
      return 'deleted'
    case 'suspend':
      return 'suspended'
    case 'unsuspend':
      return 'active'
    default:
      return undefined
  }
}

export class InstallationAccess {
  private readonly active = new Map<AbortController, number>()

  constructor(
    private readonly store: ReviewStore,
    private readonly github: GitHubGateway,
    private readonly logger: Logger,
  ) {}

  begin(installationId: number) {
    const controller = new AbortController()
    this.active.set(controller, installationId)
    return {
      signal: controller.signal,
      finish: () => this.active.delete(controller),
    }
  }

  private cancel(id: number) {
    this.github.discardInstallation?.(id)
    for (const [controller, installation] of this.active) {
      if (installation === id) controller.abort()
    }
  }

  async setAllowed(id: number, allowed: boolean, actor?: AuditActor) {
    const installation = await this.store.setInstallationAllowed(id, allowed, {
      actor: actor ?? null,
    })
    if (installation) {
      if (!canReview(installation)) this.cancel(id)
      if (allowed && installation.state !== 'active') return installation
      this.logger.info('installation_allowlist_updated', {
        installationId: id,
        accountLogin: installation.accountLogin,
        allowed: installation.allowed,
        state: installation.state,
        ...(actor ? { actor } : {}),
      })
    }
    return installation
  }

  async handle(event: InstallationWebhookEvent) {
    const state = nextState(event.action)
    if (
      !state &&
      event.action !== 'created' &&
      event.action !== 'new_permissions_accepted'
    )
      return
    const installation = await this.store.upsertInstallation({
      id: event.installationId,
      accountLogin: event.accountLogin,
      accountType: event.accountType,
      state,
    })
    if (!canReview(installation)) this.cancel(installation.id)
    this.logger.info('installation_recorded', {
      installationId: event.installationId,
      accountLogin: event.accountLogin,
      action: event.action,
      state: installation.state,
      allowed: installation.allowed,
    })
  }
}
