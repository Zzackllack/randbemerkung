import {
  AUDIT_ACTOR_EMAIL_HEADER,
  AUDIT_ACTOR_ID_HEADER,
  AUDIT_ACTOR_ROLE_HEADER,
  type AuditActor,
  type AuditPage,
  type AuditQuery,
  auditPageSchema,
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
  readBoundedText,
  repositoryModelEnvelopeSchema,
  repositoryModelListSchema,
  retryRunEnvelopeSchema,
  reviewRunDetailSchema,
  reviewRunListSchema,
  type SetRepositoryModelInput,
  type SimulatePrEnvelope,
  serviceUrlSchema,
  settingsEnvelopeSchema,
  setupStatusSchema,
  simulatePrEnvelopeSchema,
  type UpdateSettingsInput,
} from '@randbemerkung/core'
import type { SetupCheck } from '@/lib/setup'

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

interface ReviewerRequestOptions {
  method?: string
  body?: unknown
  actor?: AuditActor
}

function sendReviewerRequest(
  path: string,
  options: ReviewerRequestOptions,
  { baseUrl, token }: ReturnType<typeof reviewerConnection>,
  timeoutMs: number,
) {
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...actorHeaders(options.actor),
  }
  if (token) headers.authorization = `Bearer ${token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'

  return fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    redirect: 'error',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
}

async function reviewerRequest(
  path: string,
  options: ReviewerRequestOptions = {},
): Promise<unknown> {
  let response: Response
  try {
    response = await sendReviewerRequest(
      path,
      options,
      reviewerConnection(),
      20_000,
    )
  } catch {
    throw new ReviewerApiError('Reviewer backend is unreachable', 503)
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

// Setup must work before the reviewer does. Only return known diagnostics,
// never a configured URL, raw backend error, or arbitrary response fields.
export async function fetchSetupStatus(actor: AuditActor): Promise<SetupCheck> {
  const connection = reviewerConnection()
  if (!connection.token?.trim()) return { state: 'missing-token' }
  if (!serviceUrlSchema.safeParse(connection.baseUrl).success)
    return { state: 'invalid-url' }

  const response = await sendReviewerRequest(
    '/api/setup',
    { actor },
    connection,
    4_000,
  ).catch(() => null)
  if (!response) return { state: 'unreachable' }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403)
      return { state: 'rejected' }
    if (response.status === 503) return { state: 'unavailable' }
    return { state: 'unexpected' }
  }
  try {
    const body = await readBoundedText(response, 4096)
    const status = setupStatusSchema.parse(JSON.parse(body))
    return { state: 'connected', status }
  } catch {
    return { state: 'unexpected' }
  }
}

export async function fetchOverview(actor?: AuditActor): Promise<OverviewDto> {
  return overviewSchema.parse(await reviewerRequest('/api/overview', { actor }))
}

export async function fetchAuditPage(
  query: AuditQuery = {},
  actor?: AuditActor,
): Promise<AuditPage> {
  const search = query.before === undefined ? '' : `?before=${query.before}`
  return auditPageSchema.parse(
    await reviewerRequest(`/api/audit${search}`, { actor }),
  )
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
  settings: UpdateSettingsInput,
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
