# Agent runner bridge contract

`HttpAgentRunner` in `packages/agent` calls a small HTTP bridge that runs inside
the existing `agent-container` (the Sysbox-capable workspace with OpenCode,
Codex, git, gh, Node, Java, Docker-in-Docker, etc.). The bridge is **not
implemented in this scaffold**; this document is the contract it must satisfy.
Keeping the bridge thin in TypeScript or whatever runs best in the container is
an open implementation decision.

Why a bridge instead of mounting the Docker socket into the reviewer:

- the reviewer stays a small, dependency-light service with no shell toolchain;
- agent execution stays inside the existing Sysbox workspace with its own
  filesystem and isolated volumes;
- only one HTTP endpoint is exposed over NetBird, authenticated by a shared
  bearer token.

## Endpoint

```http
POST {AGENT_RUNNER_URL}/v1/review-runs
Authorization: Bearer {AGENT_RUNNER_TOKEN}
Content-Type: application/json
Accept: application/json
```

Request body (also defined by `AgentRunInput` in
`packages/core/src/ports.ts`):

```json
{
  "runId": "uuid",
  "model": "go-kimi-k3",
  "repository": {
    "fullName": "acme/widgets",
    "cloneUrl": "https://github.com/acme/widgets.git"
  },
  "pullRequest": {
    "number": 42,
    "title": "Harden session expiry checks",
    "author": "dev",
    "baseSha": "40-char-sha",
    "headSha": "40-char-sha"
  },
  "installationToken": "ghs_...",
  "instructions": "You are reviewing pull request #42 ...",
  "timeoutMs": 600000
}
```

Success response: `200 OK` with the `ReviewResult` JSON directly:

```json
{
  "verdict": "request_changes",
  "summary": "Short collaborative summary.",
  "findings": [
    {
      "path": "src/session.ts",
      "line": 12,
      "startLine": 9,
      "side": "RIGHT",
      "severity": "major",
      "title": "Check token expiry before loading the user",
      "body": "Why this matters and how to fix it."
    }
  ]
}
```

The reviewer validates the response with `reviewResultSchema`; anything else
(non-2xx, timeout, invalid JSON, schema failure) becomes a failed run and a
failing check. The bridge should fail loudly rather than return an empty or
synthetic approval.

## Suggested bridge behaviour

1. Authenticate the bearer token with a constant-time comparison.
2. Create an isolated workspace per run, for example
   `/workspace/.randbemerkung/runs/<runId>` inside the container. Do not use
   the personal workspace or mount personal credentials.
3. Clone `repository.cloneUrl` into that workspace using
   `installationToken`, fetch both `baseSha` and `headSha`, check out
   `headSha`, and compute the diff against `baseSha`. Avoid putting the token
   in process argv or shell history; pass it via stdin/env or an ephemeral
   credential helper, and remove it when done.
4. Run OpenCode (or the chosen agent) in the workspace with the selected model
   and the provided `instructions` plus the repository instructions/config
   policy chosen for shared config (Codex/OpenCode auth, MCP, `AGENTS.md`).
   The agent must not push commits in the review-only scope.
5. Enforce the timeout server-side (abort the agent process), and return the
   final structured JSON extracted from the agent result. Log only metadata.
6. Clean up the workspace after the result is captured (or retain on explicit
   debug flag), and reject concurrent duplicate `runId`s.

The reviewer itself enforces `AGENT_TIMEOUT_MS` on the HTTP request, but the
bridge should abort runaway agent processes independently.

## Local development without the bridge

- `REVIEWER_MODE=demo` uses `DemoAgentRunner` and `DemoGitHubGateway`, so the
  entire pipeline works with `pnpm dev`.
- With `REVIEWER_MODE=production`, `HttpAgentRunner` is used. You can point
  `AGENT_RUNNER_URL` at a test double implementing this contract to verify
  GitHub App token minting and review posting without running the agent
  container.

## Shared configuration decision (from issue #172)

Not decided yet: whether the review bridge shares Codex/OpenCode auth, MCP
servers and `AGENTS.md` with the personal workspace, copies only instructions,
or keeps a separate config. Keep this behind the bridge implementation so the
reviewer service does not depend on that choice.
