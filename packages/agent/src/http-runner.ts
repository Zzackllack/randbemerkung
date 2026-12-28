import {
  type AgentRunInput,
  type AgentRunner,
  agentRunInputSchema,
  modelIdSchema,
  type ReviewResult,
  readBoundedText,
  reviewResultSchema,
} from '@randbemerkung/core'

export interface HttpAgentRunnerOptions {
  /** Base URL of the agent-runner bridge inside the agent runtime network. */
  url: string
  token: string
  name?: string
}

/**
 * Talks to a small bridge running next to the agent (for example inside
 * agent-container). The bridge owns checkout, execution, and reading the
 * structured result back. The API is intentionally synchronous per request.
 */
export class HttpAgentRunner implements AgentRunner {
  readonly name: string
  private readonly options: HttpAgentRunnerOptions
  private readonly endpoint: string

  constructor(options: HttpAgentRunnerOptions) {
    this.options = options
    this.name = options.name ?? 'agent-container'
    this.endpoint = `${options.url.replace(/\/+$/, '')}/v1/review-runs`
  }

  async run(
    input: AgentRunInput,
    onModel?: (model: string) => void,
  ): Promise<ReviewResult> {
    if (!agentRunInputSchema.safeParse(input).success) {
      throw new Error('Invalid agent runner request')
    }
    let response: Response
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${this.options.token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(input.timeoutMs),
      })
    } catch {
      throw new Error('Agent runner request failed or timed out')
    }

    if (!response.ok) {
      // Bridge/proxy bodies are untrusted and may echo the authenticated request.
      // These errors can end up in the dashboard and in a public GitHub check.
      await response.body?.cancel().catch(() => {})
      throw new Error(`Agent runner returned HTTP ${response.status}`)
    }
    try {
      // Cover the largest valid result even with escaped Unicode.
      const text = await readBoundedText(response, 3 * 1024 * 1024)
      const result = reviewResultSchema.parse(JSON.parse(text))
      const header = response.headers.get('x-review-model')
      const model = header === null ? null : modelIdSchema.parse(header)
      const encoded = JSON.stringify([result, model])
      if (
        encoded.includes(input.installationToken) ||
        encoded.includes(this.options.token)
      ) {
        throw new Error('Unexpected credential in agent output')
      }
      if (model) onModel?.(model)
      return result
    } catch {
      throw new Error('Agent runner returned an invalid or incomplete review')
    }
  }
}
