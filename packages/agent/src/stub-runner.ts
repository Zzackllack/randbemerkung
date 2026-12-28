import type {
  AgentRunInput,
  AgentRunner,
  ReviewResult,
} from '@randbemerkung/core'

export type StubResultFactory = (
  input: AgentRunInput,
) => ReviewResult | Promise<ReviewResult>

/**
 * Local and demo runner. Production uses HttpAgentRunner against the
 * agent-container bridge.
 */
export class StubAgentRunner implements AgentRunner {
  readonly name: string

  constructor(
    private readonly resultFactory: StubResultFactory = defaultResult,
    name = 'stub',
  ) {
    this.name = name
  }

  async run(input: AgentRunInput): Promise<ReviewResult> {
    return this.resultFactory(input)
  }
}

function defaultResult(): ReviewResult {
  return {
    verdict: 'approve',
    summary:
      'No blocking issues found in this stub review. Configure a real agent runner for detailed feedback.',
    findings: [],
  }
}
