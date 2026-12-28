# Architecture

## Components

```text
GitHub ──webhook──▶ apps/reviewer (Hono)
                       │  verify HMAC ─ normalize ─ allowlist ─ policy ─ dedupe
                       ▼
                   review_runs table (SQLite / Drizzle)
                       │
                       ▼
                   RunQueue (in-process, FIFO, concurrency 1)
                       │
                       ├─▶ GitHubGateway (Octokit App auth; installation token cache)
                       ├─▶ AgentRunner (HTTP bridge in agent-container)
                       ├─▶ anchorFindings (core, pure)
                       └─▶ submitReview + writeCheckRun
                       │
apps/web (TanStack Start) ──server functions──▶ /api/* (bearer token)
```

The reviewer backend and dashboard are deliberately separate deployables:

- `apps/reviewer` owns the GitHub App private key, installation tokens, the
  database and review state. Its `/api/*` routes are protected by
  `DASHBOARD_API_TOKEN`; `/webhooks/github` is public but signature-checked.
- `apps/web` is a TanStack Start app whose server functions act as a BFF. The
  browser never receives `REVIEWER_API_TOKEN`; it only calls Start server
  functions. In production the UI should sit behind Authentik or equivalent
  forward-auth on NetBird.

## Package boundaries

`packages/core` has no infrastructure dependencies. It owns Zod schemas and
DTOs (`review.ts`, `api.ts`, `events.ts`), pure trigger policy
(`evaluatePullRequestPolicy`), diff-line anchoring (`diff.ts`) and the ports
implemented by infrastructure:

- `ReviewStore` — implemented by `packages/db/src/store.ts`
- `GitHubGateway` — implemented by `packages/github/src/gateway.ts` (production)
  and `apps/reviewer/src/demo.ts` (demo)
- `AgentRunner` — implemented by `packages/agent/src/http-runner.ts` (production)
  and `apps/reviewer/src/demo.ts` (demo)

`ReviewService` in `apps/reviewer/src/service.ts` depends only on those ports,
which is why the pipeline tests run against an in-memory SQLite store and fake
gateway/runner.

## Data model

| Table             | Purpose                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `installations`   | GitHub App installation ID, account login/type, `allowed` flag (default false)                                                             |
| `repositories`    | Repositories seen in webhook payloads, linked to an installation                                                                           |
| `review_runs`     | One row per review attempt: repo/PR metadata, trigger, head/base SHA, status, model, verdict, summary, check/review IDs, error, timestamps |
| `review_findings` | Findings per run: path, line/startLine, side, severity, body, and whether they were anchored inline                                        |
| `settings`        | JSON-encoded `ReviewSettings` under key `review_settings`                                                                                  |

Run lifecycle:

```text
queued ──▶ running ──▶ completed
                  └──▶ failed
```

- On startup, `running` rows are reset to `queued` and all queued runs are
  enqueued. The queue is in-process and sequential; SQLite is the source of
  truth for state so a restart is safe.
- A run is deduplicated by `(installation_id, repo_full_name, pr_number, head_sha)`: if the latest
  run for that head is not `failed`, a repeated webhook delivery is ignored
  (`duplicate_head`). A failed run can be re-triggered by a new event or the
  manual Retry action.
- `ReviewService.createRetry` creates a new run with `trigger = manual`.

## Ingestion flow

1. `POST /webhooks/github` reads the raw body and verifies
   `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET` with
   `@octokit/webhooks-methods`.
2. `normalizePullRequestWebhook` extracts a typed `PullRequestEvent`; a
   fork is detected by comparing the PR head repository ID with the base
   repository ID (missing head repo counts as a fork).
3. `upsertInstallation` creates a blocked installation on first sight,
   preserving `allowed` on later events. If not allowed, ingestion returns
   `ignored: installation_not_allowed` and creates no run.
4. `evaluatePullRequestPolicy` accepts only `opened`, `synchronize`, `reopened`
   and `ready_for_review`, then skips drafts/forks/bots according to settings.
5. A run is queued with the current settings' `defaultModel` and the route
   enqueues it on `RunQueue`. The webhook responds `202` immediately.

`POST /api/demo/simulate` is only registered in demo mode. It synthesizes a
`PullRequestEvent` against the demo installation and uses the same ingestion
path.

## Review execution

1. Mark the run `running`. Start an `in_progress` check and persist its ID
   and configured name before executing the agent. If GitHub cannot confirm
   the open check, stop and attempt a failure check.
2. Mint/reuse an installation token (`GitHubAppGateway` caches tokens with a
   2-minute refresh margin).
3. Build the reviewer prompt (`packages/agent/src/prompt.ts`) and call the
   `AgentRunner` with repository/PR metadata, token, model, timeout and prompt.
   The runner contract is documented in [agent-runner.md](agent-runner.md).
4. Parse the returned value with `reviewResultSchema`. Invalid output is a
   failure, not an approval.
5. Fetch PR files via `GitHubGateway.listPullRequestFiles` (up to 3000 files),
   then `anchorFindings` maps each finding to valid LEFT/RIGHT diff lines.
   Findings that cannot be anchored are kept and rendered under
   “Findings outside the diff” in the review body.
6. Persist findings before publishing, so a database failure stops the review
   before any approval is posted.
7. Map verdict/check with `reviewEventForVerdict` and
   `checkConclusionForRun`:
   - `approve` → `APPROVE`, check `success`
   - `request_changes` + block enabled → `REQUEST_CHANGES`, check `failure`
   - `request_changes` + block disabled → `COMMENT`, check `success`
   - `comment` → `COMMENT`, check `success`
8. Submit the review, persist its ID and URL, then finish the open check with
   the verdict, title and summary.
9. Mark the run `completed` with the final check state and timestamps.

### Fail-closed path

Any exception in steps 1–8, including timeouts, non-2xx bridge responses,
schema errors, or GitHub API errors, is caught by `processRun`:

- the error is stored on the run (`status = failed`, truncated error message);
- the service attempts to conclude the same check with `failure`, creating a
  failure check if there is no known ID,
- if the failure check call also fails, the error is logged and the run still
  remains failed (`error` set). No approval is ever posted by the failure path.

### Reusing checks

The lookup key is installation, repository, PR number, head SHA and check
name. SQLite looks past queued retries and attempts without a GitHub ID. A
recovered run keeps the check name it started. New attempts use the current
setting. Older rows predating the check-name migration do not establish an
identity and cannot be reused safely.

The [Checks API](https://docs.github.com/en/rest/checks/runs#update-a-check-run)
receives a PATCH for an existing check, including when a failed attempt is
retried. Only a 404 triggers replacement. The gateway checks the returned
commit, name and state. A GitHub request and its SQLite write cannot be atomic.
A lost create response may leave an orphaned check. A successful review can
also precede a failed check update. Keep the check required in branch
protection. The failure path records a published review ID when available.

## Security notes

- Installation allowlist is default-deny; demo mode creates one allowed demo
  installation for local UX.
- Fork PRs are skipped by default because a review agent executes commands in
  its runtime. Enabling them is an explicit settings choice.
- The dashboard API compares bearer tokens with `timingSafeEqual`.
- Secrets are validated at boot in production mode; missing App credentials,
  webhook secret, dashboard token or agent runner settings throw
  `ConfigError` and the process exits.
- Token handling: installation tokens are passed to the agent runner as an
  input field over the internal NetBird link and should never be logged or
  written to the workspace. Installation tokens are short-lived and scoped to
  the installation's repos.
- The reviewer container has no Docker socket and no agent toolchain; the
  agent runs only inside `agent-container` via the bridge.

## Frontend notes

- Query data is fetched through Start server functions and TanStack Query with
  `@tanstack/react-router-ssr-query`; route loaders use `ensureQueryData` and
  components use `useSuspenseQuery`.
- Runs list uses TanStack Table v9 with explicit `tableFeatures` (sorting row
  model), URL-backed filters via Zod-validated search params, and Pacer's
  `useDebouncedValue` for the search box.
- Run detail polls every 1.2 s while a run is `queued` or `running`; the list
  polls every 1.5 s while any visible run is active.
- Settings uses TanStack Form fields with field-level validation; saving
  invalidates/updates the query caches.
- Server functions are declared in `src/server/functions.ts` and dynamically
  import `src/server/reviewer.server.ts` inside handlers to keep server-only
  code out of the client bundle.
