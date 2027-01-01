import type {
  AgentRunInput,
  AgentRunner,
  CheckoutTarget,
  CheckRunInput,
  GitHubGateway,
  GitHubPullRequestFile,
  ReviewHead,
  ReviewResult,
  ReviewThread,
  SubmitReviewInput,
  SubmittedReview,
} from '@randbemerkung/core'

export const DEMO_INSTALLATION_ID = 1
export const DEMO_REPOSITORY_ID = 1001
export const DEMO_ACCOUNT = 'demo-org'
export const DEMO_REPOSITORY = `${DEMO_ACCOUNT}/notes-app`

export const DEMO_FILES: Array<{
  filename: string
  status: string
  patch: string
}> = [
  {
    filename: 'src/session.ts',
    status: 'modified',
    patch: [
      '@@ -8,7 +8,11 @@ export async function readSession(token: string) {',
      '   const payload = decode(token)',
      '+  if (!payload) {',
      "+    throw new Error('invalid session')",
      '+  }',
      '+  const user = await loadUser(payload.sub)',
      "   if (!user) throw new Error('unknown user')",
      '   return { user, expiresAt: payload.exp }',
      ' }',
    ].join('\n'),
  },
  {
    filename: 'src/api/handler.ts',
    status: 'modified',
    patch: [
      '@@ -18,7 +18,11 @@ export async function handle(request: Request) {',
      '   const body = await request.json()',
      '+  if (!isValid(body)) {',
      "+    return new Response('bad request', { status: 400 })",
      '+  }',
      '   const session = await readSession(body.token)',
      '+  await audit(session.user.id, body)',
      '   return Response.json({ ok: true })',
      ' }',
    ].join('\n'),
  },
  {
    filename: 'README.md',
    status: 'modified',
    patch: [
      '@@ -38,4 +38,6 @@ ## Environment',
      ' | `PORT` | HTTP port |',
      '+| `SESSION_SECRET` | Signs session cookies |',
      '+| `AUDIT_LOG` | Enables audit logging |',
      ' ',
      ' Restart the service after changes.',
    ].join('\n'),
  },
]

export const DEMO_TITLES = [
  'Harden session expiry checks',
  'Add audit logging to session changes',
  'Validate request payloads at the edge',
  'Document the new SESSION_SECRET variable',
] as const

export class DemoGitHubGateway implements GitHubGateway {
  readonly name = 'demo-github'
  private reviewCounter = 5000
  private checkCounter = 9000

  async verifyWebhook(): Promise<boolean> {
    return false
  }

  withCheckoutToken<T>(
    _target: CheckoutTarget,
    run: (token: string) => Promise<T>,
  ): Promise<T> {
    return run('demo-installation-token')
  }

  async getPullRequestState(target: ReviewHead & { baseSha: string }) {
    return {
      repositoryId: DEMO_REPOSITORY_ID,
      headSha: target.headSha,
      baseSha: target.baseSha,
      closed: false,
      draft: false,
      fork: false,
      authorType: 'User',
      changedFiles: DEMO_FILES.length,
    }
  }

  async listReviewThreads(): Promise<ReviewThread[]> {
    return []
  }

  async applyThreadChange(): Promise<boolean> {
    return false
  }

  async listPullRequestFiles(): Promise<GitHubPullRequestFile[]> {
    return DEMO_FILES.map((file) => ({ ...file }))
  }

  async getPullRequestRequirementsContext() {
    return {
      sources: [
        {
          kind: 'pr_body' as const,
          label: 'PR description',
          title: 'Pull request description',
          text: 'Reject malformed session tokens. Return 400 for invalid request bodies. Document SESSION_SECRET.',
          truncated: false,
        },
      ],
      unavailable: [],
    }
  }

  async getReviewStandards(
    target: Parameters<NonNullable<GitHubGateway['getReviewStandards']>>[0],
  ) {
    return {
      baseSha: target.baseSha,
      rules: [
        {
          path: '.randbemerkung/rules.md',
          blobSha: '1234567890abcdef1234567890abcdef12345678',
          scope: '',
          matchedFiles: DEMO_FILES.length,
          truncated: false,
          text: 'Validate session tokens before loading user records. Return clear HTTP errors for invalid requests.',
        },
      ],
      notes: [],
    }
  }

  async submitReview(input: SubmitReviewInput): Promise<SubmittedReview> {
    this.reviewCounter += 1
    return {
      id: this.reviewCounter,
      htmlUrl: `https://github.com/${input.repoFullName}/pull/${input.pullRequestNumber}#pullrequestreview-${this.reviewCounter}`,
      event: input.event,
    }
  }

  async writeCheckRun(input: CheckRunInput) {
    return { id: input.checkRunId ?? ++this.checkCounter }
  }
}

export class DemoAgentRunner implements AgentRunner {
  readonly name = 'demo-agent'

  constructor(private readonly delayMs = 550) {}

  async run(input: AgentRunInput): Promise<ReviewResult> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs))
    }
    return demoReviewResult(input)
  }
}

function demoRequirements(status: 'verified' | 'partial') {
  return [
    {
      requirement: 'Reject malformed session tokens',
      source: 'PR description',
      status: 'verified' as const,
      evidence:
        '`src/session.ts` rejects empty decoded payloads before `loadUser` runs.',
    },
    {
      requirement: 'Document SESSION_SECRET rotation behavior',
      source: 'PR description',
      status,
      evidence:
        status === 'verified'
          ? '`README.md` documents the new `SESSION_SECRET` environment variable.'
          : '`README.md` lists `SESSION_SECRET` but does not explain that rotating it signs out active sessions.',
    },
  ]
}

function demoReviewResult(input: AgentRunInput): ReviewResult {
  const title = input.pullRequest.title.toLowerCase()
  const variant =
    title.includes('audit') || title.includes('document')
      ? 'approve'
      : title.includes('session') || title.includes('validate')
        ? 'request_changes'
        : ['approve', 'request_changes', 'comment'][hash(input.runId) % 3]

  if (variant === 'approve') {
    return {
      verdict: 'approve',
      summary:
        'The change is focused and the updated flow is easy to follow. One small documentation note is inline; nothing blocks merging.',
      findings: [
        {
          path: 'README.md',
          line: 39,
          side: 'RIGHT',
          severity: 'nit',
          title: 'Explain what rotation does',
          body: 'Mention that rotating `SESSION_SECRET` signs out active sessions. That makes the operational impact obvious to whoever runs this next.',
        },
      ],
      requirements: demoRequirements('partial'),
    }
  }

  if (variant === 'comment') {
    return {
      verdict: 'comment',
      summary:
        'I have one question about the request validation path before calling this ready to merge.',
      findings: [
        {
          path: 'src/api/handler.ts',
          line: 20,
          side: 'RIGHT',
          severity: 'minor',
          title: 'Is the error shape stable for clients?',
          body: 'Returning a plain-text 400 works for browsers, but the dashboard client expects JSON. Confirm which callers consume this response and align the shape.',
        },
      ],
      requirements: demoRequirements('verified'),
    }
  }

  return {
    verdict: 'request_changes',
    summary:
      'The direction is right, but session expiry and request validation need another pass before this should merge.',
    findings: [
      {
        path: 'src/session.ts',
        line: 12,
        startLine: 9,
        side: 'RIGHT',
        severity: 'major',
        title: 'Check token expiry before loading the user',
        body: '`readSession` now rejects malformed tokens, but an expired token still reaches `loadUser`. Check `payload.exp` first and throw a typed expired-session error so callers can return 401 and refresh cleanly.',
      },
      {
        path: 'src/api/handler.ts',
        line: 22,
        side: 'RIGHT',
        severity: 'minor',
        title: 'Return a JSON error body',
        body: 'The new 400 response is plain text. The dashboard client parses JSON errors, so return a small `{ error: "invalid_request" }` payload or reuse the existing error helper.',
      },
      {
        path: 'README.md',
        line: 40,
        side: 'RIGHT',
        severity: 'nit',
        title: 'Document `AUDIT_LOG` values',
        body: 'List the accepted values for `AUDIT_LOG` so operators do not have to read the source to enable it.',
      },
    ],
    requirements: demoRequirements('partial'),
  }
}

function hash(value: string): number {
  let result = 0
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) >>> 0
  }
  return result
}
