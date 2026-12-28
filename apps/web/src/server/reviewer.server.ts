import {
  installationEnvelopeSchema,
  installationListSchema,
  type ModelCatalogDto,
  modelCatalogSchema,
  type OverviewDto,
  overviewSchema,
  type ReviewRunDetailDto,
  type ReviewRunSummaryDto,
  type ReviewSettings,
  retryRunEnvelopeSchema,
  reviewRunDetailSchema,
  reviewRunListSchema,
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

async function reviewerRequest(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const { baseUrl, token } = reviewerConnection()
  const headers: Record<string, string> = {
    accept: 'application/json',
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

export async function fetchOverview(): Promise<OverviewDto> {
  return overviewSchema.parse(await reviewerRequest('/api/overview'))
}

export async function fetchRuns(): Promise<ReviewRunSummaryDto[]> {
  return reviewRunListSchema.parse(await reviewerRequest('/api/runs?limit=100'))
    .runs
}

export async function fetchRun(id: string): Promise<ReviewRunDetailDto> {
  return reviewRunDetailSchema.parse(
    await reviewerRequest(`/api/runs/${encodeURIComponent(id)}`),
  )
}

export async function retryReviewRun(id: string): Promise<ReviewRunSummaryDto> {
  return retryRunEnvelopeSchema.parse(
    await reviewerRequest(`/api/runs/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),
  ).run
}

export async function fetchInstallations() {
  return installationListSchema.parse(
    await reviewerRequest('/api/installations'),
  ).installations
}

export async function updateInstallationAllowed(id: number, allowed: boolean) {
  return installationEnvelopeSchema.parse(
    await reviewerRequest(`/api/installations/${id}`, {
      method: 'PATCH',
      body: { allowed },
    }),
  ).installation
}

export async function fetchSettings(): Promise<ReviewSettings> {
  return settingsEnvelopeSchema.parse(await reviewerRequest('/api/settings'))
    .settings
}

export async function updateSettings(
  settings: ReviewSettings,
): Promise<ReviewSettings> {
  return settingsEnvelopeSchema.parse(
    await reviewerRequest('/api/settings', {
      method: 'PUT',
      body: settings,
    }),
  ).settings
}

export async function fetchModels(): Promise<ModelCatalogDto> {
  return modelCatalogSchema.parse(await reviewerRequest('/api/models'))
}

export async function simulatePullRequest(): Promise<SimulatePrEnvelope> {
  return simulatePrEnvelopeSchema.parse(
    await reviewerRequest('/api/demo/simulate', {
      method: 'POST',
    }),
  )
}
