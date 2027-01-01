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
See the [issue checklist](TODO.md) and [competitor research roadmap](TODO.md#competitor-research-and-feature-roadmap).

## Stack

| Layer        | Choice                                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend     | TanStack Start, TanStack Router, TanStack Query (+ SSR integration), TanStack Form, TanStack Table v9, TanStack Pacer, React 19, Tailwind v4, Better Auth 1.7 |
| Backend      | Node 24, TypeScript 7, Hono, Zod, Octokit (`@octokit/auth-app`, `@octokit/webhooks-methods`)                                                                  |
| Persistence  | SQLite via `better-sqlite3`, Drizzle ORM + migrations (separate reviewer and web-auth databases)                                                              |
| Agent bridge | `HttpAgentRunner` → agent-container bridge over NetBird; deterministic demo runner locally                                                                    |
| Tooling      | pnpm workspace, Biome, `node:test` + `tsx`, tsdown, Nitro, Docker Compose                                                                                     |

## Quick start (demo mode)

Requires Node 24 and pnpm 12.

```sh
pnpm install
cp .env.example .env
pnpm --filter @randbemerkung/web auth:create-admin --email admin@example.test
pnpm dev
```

The admin CLI prompts for a hidden password (or accepts `--password-stdin`; no
plaintext password env). Open <http://127.0.0.1:3000> and sign in at `/login`
with the admin email and password. Auth is always on, including demo mode; the
web auth DB is `apps/web/data/auth.db` locally (`./data/auth.db` relative to
`apps/web`). The reviewer starts in demo mode,
seeds the `demo-org` installation and two review runs, and exposes a
**Simulate pull request** button after admin sign-in. The demo gateway and
agent runner exercise the real pipeline — settings, allowlist, findings
anchoring, verdict and check — without GitHub or model credentials.

Useful checks:

```sh
pnpm typecheck
pnpm test
pnpm check
pnpm verify
# Built-server integration smoke (included in verify after build):
pnpm --filter @randbemerkung/web build && pnpm --filter @randbemerkung/web test:built
# Docker image build + CLI/migrations/login/restart smoke (needs Docker):
pnpm --filter @randbemerkung/web smoke:docker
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
  architecture.html  Visual architecture map (containers, trust zones, one review run)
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
- **[Review-only access](docs/agent-runner.md#review-only-policy).** The
  reviewer suggests fixes in findings and never pushes commits. Tests can
  write build output in a disposable checkout. Git metadata and the prepared
  diff are mounted read-only.
- **Allowlist by default.** New installations are stored as blocked; reviews
  only start after you approve them under **Installations**. Suspending or
  uninstalling the App aborts active reviews and clears cached credentials;
  lifting a suspension requires explicit reapproval.
- **Trigger policy.** `opened`, `synchronize`, `reopened` and `ready_for_review`
  are handled. Drafts, forks and bots are skipped by default and configurable in
  **Settings**.
- **Documentation reviews** are on by default. In **Settings → Verdict and
  triggers**, turn off **Review documentation-only pull requests** to skip
  automatic reviews for [eligible Markdown changes](docs/architecture.md#documentation-only-pull-requests).
  Skipped runs get a neutral check and no verdict. In **Reviews → Skipped**,
  admins can open a run and select **Retry review** for a full review.
- **Inline comments.** By default, all severities are eligible for inline
  comments, up to 50 new threads. Admins can raise the minimum severity or
  lower the limit. Overflow and findings outside the diff go in the review
  body. The dashboard keeps every finding.
- **Fail closed.** Runner errors, timeouts, invalid JSON/schema or GitHub posting
  failures mark the run failed and attempt a failing check. Invalid agent
  output can never produce an approval. Error messages stored on runs, posted
  to checks or logged are sanitized rather than echoing upstream responses. A
  final check API failure can occur after GitHub has already accepted the
  review.
- **App-level web auth.** `apps/web` uses Better Auth 1.7 with the official
  TanStack Start integration (`/api/auth/*`), SQLite sessions and default-deny
  access. Only allowlisted emails, domains or GitHub logins can sign in; roles
  are viewer by default and admin for `AUTH_ADMIN_EMAILS`. Email verification is
  required, public sign-up is disabled, and every dashboard Start server
  function in `src/server/functions.ts` checks the session and role (401
  anonymous, 403 denied; auth-state/login-options bootstrap functions are
  intentionally public). Roles are recomputed from env on every request, so
  allowlist/admin changes apply to existing sessions. Better Auth admin-plugin
  endpoints are not mounted; the local admin credential is provisioned
  server-side via the CLI.
  OIDC (Authentik, Keycloak, Authelia, Entra ID, Google Workspace), optional
  GitHub OAuth and a local admin bootstrap are supported. Reviewer `/api/*`
  stays bearer-token-only and private; the web server forwards optional
  authenticated actor headers for audit logs only, never as auth.
- **[Approval policy](docs/architecture.md#severity-and-approval-policy).**
  By default a major or blocker finding requests changes and fails the check,
  even if the agent recommends approval. Under **Settings → Verdict and
  triggers**, admins can set those thresholds independently. Turning off
  blocking makes objections advisory. They still prevent an approval.
- **[Protected paths](docs/architecture.md#protected-paths-and-human-approval).**
  Pull requests touching ownership, CI or configured policy globs still get
  reviewed and inline findings, but never an approval. The check reports
  `action_required` until a maintainer reviews them and the run is retried
  (or a new commit arrives). Defaults and patterns live in **Settings →
  Protected paths**.
- **[Requirements verification](docs/architecture.md#requirements-verification).**
  Reviews read the PR description and same-repository linked issues (closing
  keywords and issue URLs, up to 8 issues) as untrusted data. The run page and
  review body map each requirement to verified, partial, missing or question
  status with evidence. Granting the App `Issues: read` lets it read issue
  bodies; without it, PR descriptions are still checked and unreadable issues
  are reported as unavailable.
- **[Project review standards](docs/architecture.md#project-review-standards).**
  Place `.randbemerkung/rules.md` at the repository root or in subdirectories.
  Rules are read strictly from the base commit's immutable blobs via a
  short-lived `contents: read` client — never from the PR head — and applied
  to matching changed files. The run page and review body list which rule
  files, scopes and blob SHAs were applied.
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
- **Audit** (`/audit`) lets admins see who saved settings, changed installation
  access or pinned a model. Each retry links to the original and new runs.
  History starts with the database upgrade. Private API callers can provide
  or omit actor details. See [operator history](docs/architecture.md#operator-history)
  for retention and attribution limits.
- **Model catalog.** The UI discovers models from an OpenAI-compatible
  `/v1/models` endpoint (`MODEL_CATALOG_URL`, e.g. the existing
  `opencode-openai-bridge`), with env fallback. Use `MODEL_CATALOG_PREFIX=go-`
  to show its Go namespace.
- **Repository models.** In **Settings → Repository models**, admins can
  pin a model or choose **Use default** to follow the global setting again.
  Repositories appear after a pull request event on an allowed installation.
  Pins affect new reviews. Queued runs and manual retries keep their original
  requested model. The runner's provider rules and allowlist still apply.
- **[Model routing](docs/agent-runner.md#model-routing).** A private per-run
  relay supports the existing proxy, direct OpenCode Go or an OpenAI-compatible
  endpoint. Only an upstream 429 advances the configured fallback list.
  The dashboard preserves both requested and effective models.

## Reviewer branding

Open **Settings → Edit branding** as an admin or go directly to `/branding`
when the reviewer is offline. Select **Use ZLB-Review** for the blue speech
bubble mark, or enter a name and a six-digit hex badge color. Choose **Use
initial** for a monogram or upload a PNG, JPEG or WebP up to 5 MB. Check the
center crop in the preview before selecting **Save branding**.

The name and avatar are public on the sign-in page. They also appear in
dashboard navigation and browser tabs. **Use defaults** followed by **Save
branding** restores Randbemerkung. The editor shows the ten latest changes.

**Download PNG** exports the current preview at 512 × 512 without saving.
Apply the name, avatar and badge color separately in GitHub App settings.
The check name in **Settings** stays independent so existing required checks
keep their names. [Storage and access details](docs/architecture.md#dashboard-branding).

## Production setup

After signing in as an admin, open **Setup** (`/setup`). The guide works
even when the reviewer is offline. **Check again** tests the private API
connection and refreshes the installation counts and last accepted webhook.
Enter secrets in your deployment environment. The dashboard never asks for
their values.

1. **[Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)**
   with its own identity and avatar. Grant read and write access to Pull
   requests and Checks, and read access to Contents and Metadata. Subscribe
   to Pull request events. Set the webhook URL to the public HTTPS ingress
   for `/webhooks/github` on the reviewer. The receiver also handles
   `installation` and `ping` deliveries.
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
4. **Deploy the backend** with `compose.yaml` (Coolify or Compose). Use a
   separate production database so demo approvals and runs stay isolated. Only
   `/webhooks/github` should be reachable from GitHub through your tunnel/relay;
   keep `/api/*` on NetBird/loopback. Set `REVIEWER_BIND_ADDRESS` to the
   NetBird IP if exposed that way.
5. **Deploy the frontend separately** with `compose.web.yaml` and a published
   image (`WEB_IMAGE`), pointing `REVIEWER_API_URL` at the reviewer backend and
   `REVIEWER_API_TOKEN` at its dashboard token. Set `BETTER_AUTH_SECRET`
   (≥32 chars), `BETTER_AUTH_URL` to the public https origin, and at least one
   auth method plus an allowlist/admin rule: configure generic OIDC
   (`AUTH_OIDC_*`; Authentik works as the OIDC IdP), optional GitHub OAuth with
   a separate OAuth App, or `AUTH_LOCAL_ADMIN_ENABLED=true` with an admin email
   and a one-off CLI bootstrap:

   ```sh
   docker compose -f compose.web.yaml run --rm -it web node create-admin.mjs --email admin@example.com
   ```

   Production requires an `https://` base URL, OIDC URLs and trusted origins,
   and a persistent (non-`:memory:`) auth DB; it fails fast on missing/invalid
   auth config, partial provider config, no auth method, no access rule or a
   method/rule combination that cannot authenticate anyone (for example local
   admin without `AUTH_ADMIN_EMAILS`, or OIDC-only with only a GitHub-login
   allowlist). Built-in Better Auth rate limiting is disabled because the fetch
   request has no trustworthy client IP; rate-limit the login route at the TLS
   proxy/IdP. Auth data lives
   in the named volume `web-auth` mounted at `/data` (`/data/auth.db`), separate
   from the reviewer DB; back it up together with the reviewer volume (stop the
   container or use SQLite's online backup so the file and its `-wal`/`-shm`
   companions are consistent). Terminate
   TLS in front of the web app; session cookies become `Secure` when
   `BETTER_AUTH_URL` is https. Authentik can still sit behind a reverse proxy,
   but `X-Forwarded-User` and similar headers are never trusted. The web app
   only calls the backend server-side, so the token never reaches the browser.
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
- Web auth (always enabled, also in demo):
  - Core: `BETTER_AUTH_SECRET` (≥32 chars), `BETTER_AUTH_URL` (public origin),
    `AUTH_DATABASE_PATH` (container `/data/auth.db`; local `./data/auth.db` relative to `apps/web`, i.e. `apps/web/data/auth.db` from the repo root),
    `AUTH_MIGRATIONS_DIR` (container `/app/migrations`), optional
    `AUTH_TRUSTED_ORIGINS` (base URL is always trusted).
  - Access (default deny): `AUTH_ALLOWED_EMAILS` (exact), `AUTH_ALLOWED_DOMAINS`
    (exact email domains), `AUTH_ALLOWED_GITHUB_LOGINS` (GitHub logins),
    `AUTH_ADMIN_EMAILS` (also allowed, admin role).
  - OIDC: `AUTH_OIDC_ISSUER` (derives `/.well-known/openid-configuration`) or
    `AUTH_OIDC_DISCOVERY_URL`, `AUTH_OIDC_CLIENT_ID`,
    `AUTH_OIDC_CLIENT_SECRET`, `AUTH_OIDC_DISPLAY_NAME`, `AUTH_OIDC_ID`
    (default `oidc`), `AUTH_OIDC_SCOPES` (default `openid,email,profile`).
    Callback: `${BETTER_AUTH_URL}/api/auth/callback/oidc` (or the configured
    provider id). Uses discovery JWKS/nonce, PKCE, verified ID tokens and
    verified emails.
  - Optional GitHub OAuth: `AUTH_GITHUB_CLIENT_ID`,
    `AUTH_GITHUB_CLIENT_SECRET`; callback
    `${BETTER_AUTH_URL}/api/auth/callback/github`. Use a separate GitHub OAuth
    App, never the reviewer GitHub App or private key.
  - Local admin fallback: `AUTH_LOCAL_ADMIN_ENABLED=true` plus an email in
    `AUTH_ADMIN_EMAILS`; create the account with
    `pnpm --filter @randbemerkung/web auth:create-admin --email admin@example.test`
    (hidden prompt or `--password-stdin`). Public self-signup and
    email/password signup (`/api/auth/sign-up/email`) are disabled.

## Status and open decisions

Implemented scaffold scope:

- Webhook signature verification, trigger policy, installation allowlist,
  head-SHA dedupe, SQLite persistence, restart recovery.
- Agent runner port with container bridge client and structured-result
  validation; GitHub review + check posting with fail-closed error path.
- Diff anchoring with tests; verdict/check mapping; configurable settings,
  check name, global model default and per-repository overrides.
- Dashboard: overview, runs table with sorting/filtering/URL state, run detail
  with polling and retry, installations allowlist, settings form.
- App-level web auth: Better Auth 1.7 OIDC/GitHub/local admin, default-deny
  allowlists, viewer/admin roles, protected server functions, login/sign-out
  UI and actor metadata forwarded to reviewer audit logs. `pnpm verify` also
  runs the built-server integration smoke (`test:built`) covering HTTP auth,
  CSRF/cookies, 401/403 server functions, restart persistence and bundle
  isolation.
- Both compose stacks and Dockerfiles; demo mode with seeded runs.

Still open (from #172): public ingress choice (tunnel vs relay), live Sysbox
and model-routing verification, slash commands, live Authentik OIDC verification on a
real deployment, evaluation of review quality on real PRs, and whether to
persist a durable job queue when scaling beyond one worker. Post-v1 roadmap:
native OpenCode provider integration instead of the mandatory OpenAI-compatible
relay, configurable web search/internet egress via a loopback-safe proxy,
trusted/hardened run modes and allowlists, conversational review replies on
GitHub threads, scoped review memory with an audit UI, slimmer split
runner/worker images (`minimal`, `minimal-dev`, `dind-base`), remaining web
auth follow-ups (live IdP/GitHub OAuth browser proof and optional passkeys),
optional codebase indexing, and review eligibility
policies with a maintainer approval gate — tracked in
[TODO.md](TODO.md#post-v1-roadmap-agreed-direction-not-started).

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
