import {
  AUDIT_ACTOR_EMAIL_HEADER,
  AUDIT_ACTOR_ID_HEADER,
  AUDIT_ACTOR_ROLE_HEADER,
  type AuditActor,
  installationEnvelopeSchema,
  installationListSchema,
  type ModelCatalogDto,
  modelCatalogSchema,
  type OverviewDto,
  overviewSchema,
  type RepositoryModel,
  type ReviewRunDetailDto,
  type ReviewRunSummaryDto,
  type ReviewSettings,
  repositoryModelEnvelopeSchema,
  repositoryModelListSchema,
  retryRunEnvelopeSchema,
  reviewRunDetailSchema,
  reviewRunListSchema,
  type SetRepositoryModelInput,
  type SimulatePrEnvelope,
  settingsEnvelopeSchema,
  simulatePrEnvelopeSchema,
} from '@randbemerkung/core'

export class ReviewerApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ReviewerApiError'
  }
}

function reviewerConnection(): { baseUrl: string; token: string | undefined } {
  const baseUrl = (
    process.env.REVIEWER_API_URL ?? 'http://127.0.0.1:8790'
  ).replace(/\/+$/, '')
  const token =
    process.env.REVIEWER_API_TOKEN ??
    process.env.DASHBOARD_API_TOKEN ??
    undefined
  return { baseUrl, token }
}

function actorHeaders(actor: AuditActor | undefined): Record<string, string> {
  if (!actor) return {}
  return {
    [AUDIT_ACTOR_ID_HEADER]: actor.id,
    [AUDIT_ACTOR_EMAIL_HEADER]: actor.email,
    [AUDIT_ACTOR_ROLE_HEADER]: actor.role,
  }
}

async function reviewerRequest(
  path: string,
  options: { method?: string; body?: unknown; actor?: AuditActor } = {},
): Promise<unknown> {
  const { baseUrl, token } = reviewerConnection()
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...actorHeaders(options.actor),
  }
  if (token) headers.authorization = `Bearer ${token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'

  let response: Response
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new ReviewerApiError(
      `Reviewer backend is unreachable at ${baseUrl} (${reason})`,
      503,
    )
  }

  const text = await response.text()
  let payload: unknown = null
  if (text.trim() !== '') {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : `Reviewer backend returned HTTP ${response.status}`
    throw new ReviewerApiError(message, response.status)
  }

  return payload
}

export async function fetchOverview(actor?: AuditActor): Promise<OverviewDto> {
  return overviewSchema.parse(await reviewerRequest('/api/overview', { actor }))
}

export async function fetchRuns(
  actor?: AuditActor,
): Promise<ReviewRunSummaryDto[]> {
  return reviewRunListSchema.parse(
    await reviewerRequest('/api/runs?limit=100', { actor }),
  ).runs
}

export async function fetchRun(
  id: string,
  actor?: AuditActor,
): Promise<ReviewRunDetailDto> {
  return reviewRunDetailSchema.parse(
    await reviewerRequest(`/api/runs/${encodeURIComponent(id)}`, { actor }),
  )
}

export async function retryReviewRun(
  id: string,
  actor?: AuditActor,
): Promise<ReviewRunSummaryDto> {
  return retryRunEnvelopeSchema.parse(
    await reviewerRequest(`/api/runs/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      actor,
    }),
  ).run
}

export async function fetchInstallations(actor?: AuditActor) {
  return installationListSchema.parse(
    await reviewerRequest('/api/installations', { actor }),
  ).installations
}

export async function updateInstallationAllowed(
  id: number,
  allowed: boolean,
  actor?: AuditActor,
) {
  return installationEnvelopeSchema.parse(
    await reviewerRequest(`/api/installations/${id}`, {
      method: 'PATCH',
      body: { allowed },
      actor,
    }),
  ).installation
}

export async function fetchSettings(
  actor?: AuditActor,
): Promise<ReviewSettings> {
  return settingsEnvelopeSchema.parse(
    await reviewerRequest('/api/settings', { actor }),
  ).settings
}

export async function updateSettings(
  settings: ReviewSettings,
  actor?: AuditActor,
): Promise<ReviewSettings> {
  return settingsEnvelopeSchema.parse(
    await reviewerRequest('/api/settings', {
      method: 'PUT',
      body: settings,
      actor,
    }),
  ).settings
}

export async function fetchModels(
  actor?: AuditActor,
): Promise<ModelCatalogDto> {
  return modelCatalogSchema.parse(
    await reviewerRequest('/api/models', { actor }),
  )
}

export async function fetchRepositoryModels(
  actor?: AuditActor,
): Promise<RepositoryModel[]> {
  return repositoryModelListSchema.parse(
    await reviewerRequest('/api/repository-models', { actor }),
  ).repositories
}

export async function updateRepositoryModel(
  input: SetRepositoryModelInput,
  actor?: AuditActor,
): Promise<RepositoryModel> {
  return repositoryModelEnvelopeSchema.parse(
    await reviewerRequest('/api/repository-models', {
      method: 'PUT',
      body: input,
      actor,
    }),
  ).repository
}

export async function simulatePullRequest(
  actor?: AuditActor,
): Promise<SimulatePrEnvelope> {
  return simulatePrEnvelopeSchema.parse(
    await reviewerRequest('/api/demo/simulate', {
      method: 'POST',
      actor,
    }),
  )
}
