import {
  type AgentRunInput,
  type AgentRunner,
  type ReviewResult,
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

  async run(input: AgentRunInput): Promise<ReviewResult> {
    let response: Response
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(input.timeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`Agent runner request failed: ${reason}`)
    }

    const text = await response.text()
    if (!response.ok) {
      throw new Error(
        `Agent runner returned ${response.status}: ${text.slice(0, 500)}`,
      )
    }

    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      throw new Error('Agent runner returned invalid JSON')
    }
    return reviewResultSchema.parse(payload)
  }
}
