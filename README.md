# Randbemerkung

A self-hosted AI pull request reviewer: a GitHub App receives PR events, queues
a review, runs an agent with a real workspace in `agent-container`, posts inline
review comments with an approve / request-changes verdict, and publishes a
blocking check run.

> **Status** — The demo and the reviewer pipeline work locally with test
> doubles. The [runner bridge](docs/agent-runner.md) is bundled for a dedicated
> Sysbox workspace. A live model run, real GitHub App review and blocking
> merge check still need verification.

Idea and requirements: [Configs issue #172](https://github.com/Zzackllack/Configs/issues/172).
Progress against the issue checklist: [TODO.md](TODO.md).

## Stack

| Layer        | Choice                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend     | TanStack Start, TanStack Router, TanStack Query (+ SSR integration), TanStack Form, TanStack Table v9, TanStack Pacer, React 19, Tailwind v4 |
| Backend      | Node 24, TypeScript 7, Hono, Zod, Octokit (`@octokit/auth-app`, `@octokit/webhooks-methods`)                                                 |
| Persistence  | SQLite via `better-sqlite3`, Drizzle ORM + migrations                                                                                        |
| Agent bridge | `HttpAgentRunner` → agent-container bridge over NetBird; deterministic demo runner locally                                                   |
| Tooling      | pnpm workspace, Biome, `node:test` + `tsx`, tsdown, Nitro, Docker Compose                                                                    |

## Quick start (demo mode)

Requires Node 24 and pnpm 12.

```sh
pnpm install
cp .env.example .env
pnpm dev
```

Open <http://127.0.0.1:3000>. The reviewer starts in demo mode, seeds the
`demo-org` installation and two review runs, and exposes a **Simulate pull
request** button. The demo gateway and agent runner exercise the real
pipeline — settings, allowlist, findings anchoring, verdict and check — without
GitHub or model credentials.

Useful checks:

```sh
pnpm typecheck
pnpm test
pnpm check
pnpm verify
```

## Repository layout

```text
apps/
  reviewer/          Hono backend: webhook, dashboard API, queue, review pipeline
  runner/            Private HTTP bridge and isolated agent-container worker
  web/               TanStack Start dashboard (BFF server functions)
packages/
  core/              Domain types, API contracts, ports, trigger policy, diff anchoring
  db/                Drizzle schema, migrations, SqliteReviewStore
  github/            GitHub App gateway + webhook payload normalization
  agent/             Review prompt, HTTP runner client, stub runner
docs/
  architecture.md    Flow, data model, failure handling, security notes
  agent-runner.md    Runtime isolation, deployment and HTTP contract
  decisions.md       Choices made in this scaffold and open decisions from #172
compose.yaml         Backend stack (reviewer + SQLite volume)
compose.web.yaml     Frontend stack (separate deployment)
compose.runner.yaml  Dedicated Sysbox workspace (separate project)
```

## How it works

```mermaid
flowchart LR
  GH[GitHub App webhook] --> W[POST /webhooks/github]
  W --> V{signature valid?}
  V -->|no| R401[401]
  V -->|yes| P[Policy + allowlist + dedupe]
  P -->|skip| I[ignored]
  P -->|queue| Q[(SQLite review_runs)]
  Q --> WK[In-process FIFO worker]
  WK --> A[AgentRunner: agent-container bridge]
  A --> F[Parse ReviewResult]
  F --> D[Anchor findings against PR diff]
  D --> REV[Submit GitHub review: APPROVE / REQUEST_CHANGES / COMMENT]
  WK --> CHK[Open or reuse check run]
  REV --> CHK
  REV --> Q
  CHK --> Q
  SUB[apps/web TanStack Start] -->|server functions + bearer token| API[/api/* dashboard API/]
  API --> Q
```

Key behaviours:

- **GitHub App identity only.** Credentials are split into a cached
  repository-scoped review client (pull requests/checks write) and a per-run
  single-repository checkout token (contents read) that is revoked after the
  agent finishes. No personal `gh` login is used.
- **Allowlist by default.** New installations are stored as blocked; reviews
  only start after you approve them under **Installations**. Suspending or
  uninstalling the App aborts active reviews and clears cached credentials;
  lifting a suspension requires explicit reapproval.
- **Trigger policy.** `opened`, `synchronize`, `reopened` and `ready_for_review`
  are handled. Drafts, forks and bots are skipped by default and configurable in
  **Settings**.
- **Inline anchoring.** Findings are checked against the GitHub files API
  patches. Valid ones become inline comments; others are folded into the review
  body with their location and reason — nothing is dropped.
- **Fail closed.** Runner errors, timeouts, invalid JSON/schema or GitHub posting
  failures mark the run failed and attempt a failing check. Invalid agent
  output can never produce an approval. Error messages stored on runs, posted
  to checks or logged are sanitized rather than echoing upstream responses. A
  final check API failure can occur after GitHub has already accepted the
  review.
- **Real verdict + blocking check.** Verdict maps to `APPROVE`,
  `REQUEST_CHANGES` or `COMMENT`; the check conclusion is exported as
  `check_conclusion`. Setting _Block merge on request-changes verdicts_ to off
  downgrades to `COMMENT` + passing check.
- **Re-reviews** compare App-authored discussions with the current diff.
  Existing findings stay on their threads, resolved matches stay resolved
  and obsolete, unanswered threads can be retired after a complete review.
  [Matching limits and race handling](docs/architecture.md#re-reviews-and-force-pushes)
  are documented.
- **Check updates.** The worker opens a check before invoking the runner and
  concludes the same ID. Same-head retries reuse the recorded ID for that PR
  and configured name.
- **Restart recovery.** Runs left in `running` are reset to `queued` on startup
  and drained before new work.
- **Model catalog.** The UI discovers models from an OpenAI-compatible
  `/v1/models` endpoint (`MODEL_CATALOG_URL`, e.g. the existing
  `opencode-openai-bridge`), with env fallback. Use `MODEL_CATALOG_PREFIX=go-`
  to show its Go namespace.
- **[Model routing](docs/agent-runner.md#model-routing).** A private per-run
  relay supports the existing proxy, direct OpenCode Go or an OpenAI-compatible
  endpoint. Only an upstream 429 advances the configured fallback list.
  The dashboard preserves both requested and effective models.

## Production setup

1. **Create the GitHub App** with its own identity and avatar. Subscribe to
   `pull_request`, `installation` and `ping` events. Least-privilege
   permissions: Pull requests: read & write, Contents: read, Issues: write,
   Checks: read & write, Metadata: read. Webhook URL points at your public
   ingress (`/webhooks/github` on the reviewer backend).
2. **Generate a private key** and put the unencrypted RSA PEM in
   `GITHUB_APP_PRIVATE_KEY` (literal `\n` newlines are converted on load). Set
   `GITHUB_APP_ID`, `GITHUB_WEBHOOK_SECRET` and a strong `DASHBOARD_API_TOKEN`;
   the dashboard, webhook and agent runner secrets must all be distinct. The
   reviewer refuses to start in production mode if required values are missing
   or invalid.
3. **Deploy the dedicated Sysbox runner** following [docs/agent-runner.md](docs/agent-runner.md). Point
   `AGENT_RUNNER_URL` / `AGENT_RUNNER_TOKEN` at it over NetBird and keep the
   workspace isolated from personal credentials. Configure the runner's
   `RUNNER_MODEL_PROVIDER`, `RUNNER_MODEL_BASE_URL` and `RUNNER_MODEL_API_KEY`
   there. The dashboard catalog settings alone cannot enable inference.
4. **Deploy the backend** with `compose.yaml` (Coolify or Compose). Only
   `/webhooks/github` should be reachable from GitHub through your tunnel/relay;
   keep `/api/*` on NetBird/loopback. Set `REVIEWER_BIND_ADDRESS` to the
   NetBird IP if exposed that way.
5. **Deploy the frontend separately** with `compose.web.yaml` and a published
   image (`WEB_IMAGE`), pointing `REVIEWER_API_URL` at the reviewer backend and
   `REVIEWER_API_TOKEN` at its dashboard token. Put Authentik forward-auth in
   front of the web UI. The web app only calls the backend server-side, so the
   token never reaches the browser.
6. **Allow the installation** in the UI after installing the App, then open a PR.

Set `REVIEWER_MODE=production` for the real GitHub App gateway and HTTP agent
runner. In production the webhook endpoint rejects requests unless the
`X-Hub-Signature-256` signature verifies with `GITHUB_WEBHOOK_SECRET`.

## Environment reference

See [.env.example](.env.example). The important groups:

- Shared: `REVIEWER_MODE` (`demo` | `production`), `DASHBOARD_API_TOKEN`,
  `DATABASE_PATH`, `DEFAULT_MODEL`, `REVIEW_CHECK_NAME`,
  `MODEL_CATALOG_URL` / `MODEL_CATALOG_API_KEY`, `MODEL_CATALOG_PREFIX`,
  `AVAILABLE_MODELS`.
- Reviewer production: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (unencrypted
  RSA PEM), `GITHUB_WEBHOOK_SECRET`, `AGENT_RUNNER_URL`, `AGENT_RUNNER_TOKEN`
  (16–512 printable non-space ASCII characters), `AGENT_RUNNER_NAME`,
  `AGENT_TIMEOUT_MS`, `DASHBOARD_API_TOKEN` (≥16 chars). The three secrets must
  be distinct.
- [Sysbox runner settings](docs/agent-runner.md#deployment) belong in its own
  secret store. Never pass the complete reviewer env to the runner.
- Web: `REVIEWER_API_URL`, `REVIEWER_API_TOKEN`, `PORT`.

## Status and open decisions

Implemented scaffold scope:

- Webhook signature verification, trigger policy, installation allowlist,
  head-SHA dedupe, SQLite persistence, restart recovery.
- Agent runner port with container bridge client and structured-result
  validation; GitHub review + check posting with fail-closed error path.
- Diff anchoring with tests; verdict/check mapping; configurable settings,
  check name, model default.
- Dashboard: overview, runs table with sorting/filtering/URL state, run detail
  with polling and retry, installations allowlist, settings form.
- Both compose stacks and Dockerfiles; demo mode with seeded runs.

Still open (from #172): public ingress choice (tunnel vs relay), live Sysbox
and model-routing verification, whether the agent may push fixes
(currently review-only), slash commands, Authentik SSO wiring, evaluation of
review quality on real PRs, and whether to persist a durable job queue when
scaling beyond one worker. Post-v1 roadmap: native OpenCode provider
integration instead of the mandatory OpenAI-compatible relay, configurable web
search/internet egress via a loopback-safe proxy, trusted/hardened run
modes and allowlists, conversational review replies on GitHub threads, scoped
review memory with an audit UI, slimmer split runner/worker images
(`minimal`, `minimal-dev`, `dind-base`), and portable app-level web
authentication/SSO — tracked in
[TODO.md](TODO.md#post-v1-roadmap-agreed-direction-not-started).

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
