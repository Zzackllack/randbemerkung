import type { PullRequestEvent } from '@randbemerkung/core'
import { z } from 'zod'

const repositoryOwnerSchema = z.object({
  login: z.string().min(1),
  type: z.string().min(1),
})

const pullRequestPayloadSchema = z.object({
  action: z.string().min(1),
  installation: z.object({
    id: z.number().int().positive(),
  }),
  repository: z.object({
    id: z.number().int().positive(),
    full_name: z.string().min(1),
    private: z.boolean(),
    owner: repositoryOwnerSchema,
  }),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    draft: z.boolean().default(false),
    user: z.object({
      login: z.string().min(1),
      type: z.string().min(1),
    }),
    head: z.object({
      sha: z.string().min(1),
      ref: z.string().min(1),
      repo: z
        .object({
          id: z.number().int().positive(),
        })
        .nullable(),
    }),
    base: z.object({
      sha: z.string().min(1),
      ref: z.string().min(1),
    }),
    html_url: z.string().min(1),
  }),
})

export function normalizePullRequestWebhook(
  deliveryId: string,
  payload: unknown,
): PullRequestEvent {
  const parsed = pullRequestPayloadSchema.parse(payload)
  return {
    deliveryId,
    action: parsed.action,
    installationId: parsed.installation.id,
    account: {
      login: parsed.repository.owner.login,
      type: parsed.repository.owner.type,
    },
    repository: {
      id: parsed.repository.id,
      fullName: parsed.repository.full_name,
      private: parsed.repository.private,
    },
    pullRequest: {
      number: parsed.pull_request.number,
      title: parsed.pull_request.title,
      draft: parsed.pull_request.draft,
      authorLogin: parsed.pull_request.user.login,
      authorType: parsed.pull_request.user.type,
      headSha: parsed.pull_request.head.sha,
      headRef: parsed.pull_request.head.ref,
      baseSha: parsed.pull_request.base.sha,
      baseRef: parsed.pull_request.base.ref,
      fork: parsed.pull_request.head.repo?.id !== parsed.repository.id,
      htmlUrl: parsed.pull_request.html_url,
    },
  }
}

const installationPayloadSchema = z.object({
  action: z.string().min(1),
  installation: z.object({
    id: z.number().int().positive(),
    account: z.object({
      login: z.string().min(1),
      type: z.string().min(1),
    }),
  }),
})

export interface InstallationWebhookEvent {
  action: string
  installationId: number
  accountLogin: string
  accountType: string
}

export function normalizeInstallationWebhook(
  payload: unknown,
): InstallationWebhookEvent {
  const parsed = installationPayloadSchema.parse(payload)
  return {
    action: parsed.action,
    installationId: parsed.installation.id,
    accountLogin: parsed.installation.account.login,
    accountType: parsed.installation.account.type,
  }
}
