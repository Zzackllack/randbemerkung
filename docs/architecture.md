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
                       ├─▶ GitHubGateway (App auth; review client cache + per-run checkout token)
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

| Table             | Purpose                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installations`   | GitHub App installation ID, account login/type, lifecycle state (`active`, `suspended`, `deleted`) and `allowed` flag (default false)                               |
| `repositories`    | Repositories seen in webhook payloads, linked to an installation                                                                                                    |
| `review_runs`     | One row per review attempt: repo/PR metadata, trigger, head/base SHA, status, requested and effective models, verdict, summary, check/review IDs, error, timestamps |
| `review_findings` | Findings per run: path, line/startLine, side, severity, body, and whether they were anchored inline                                                                 |
| `settings`        | JSON-encoded `ReviewSettings` under key `review_settings`                                                                                                           |

Run lifecycle:

```text
queued ──▶ running ──▶ completed
                  └──▶ failed
```

- On startup, `running` rows are reset to `queued` and all queued runs are
  enqueued. The queue is in-process and sequential; SQLite is the source of
  truth for state so a restart is safe.
- A run is deduplicated by the latest attempt for the installation, repo and PR.
  Repeated delivery of its head SHA is ignored (`duplicate_head`) unless it
  failed. A force-push back to an older SHA gets a fresh review because there
  was an intervening head.
- `ReviewService.createRetry` creates a new run with `trigger = manual`.

## Ingestion flow

1. `POST /webhooks/github` reads the raw body and verifies
   `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET` with
   `@octokit/webhooks-methods`.
2. `normalizePullRequestWebhook` extracts a typed `PullRequestEvent`; a
   fork is detected by comparing the PR head repository ID with the base
   repository ID (missing head repo counts as a fork).
3. `upsertInstallation` creates a blocked installation on first sight and
   never undoes a suspension from a PR delivery. Installation webhooks update
   the lifecycle state: `suspend` and `deleted` clear approval and abort active
   reviews; `unsuspend` restores `active` but still requires explicit
   reapproval. Deletion is terminal for that installation ID. If the
   installation is not active or not allowed, ingestion returns
   `ignored: installation_not_allowed` and creates no run.
4. `evaluatePullRequestPolicy` accepts only `opened`, `synchronize`, `reopened`
   and `ready_for_review`, then skips drafts/forks/bots according to settings.
5. A run is queued with the current settings' `defaultModel` and the route
   enqueues it on `RunQueue`. The webhook responds `202` immediately.

`POST /api/demo/simulate` is only registered in demo mode. It synthesizes a
`PullRequestEvent` against the demo installation and uses the same ingestion
path.

## Review execution

1. Mark the run `running`. Recheck the allowlist, current GitHub head and
   review policy. Start an `in_progress` check and persist its ID
   and configured name before executing the agent. If GitHub cannot confirm
   the open check, stop and attempt a failure check.
2. Keep two least-privilege grants. The cached review client is scoped to the
   repository with `pull_requests: write` and `checks: write` (refreshed with a
   2-minute margin). Each agent run gets a fresh single-repository
   `contents: read` token requested by repository ID; the returned grant is
   validated before execution and revoked after the run or on failure. A
   failed revocation fails the review before publishing.
3. Build the reviewer prompt (`packages/agent/src/prompt.ts`) and call the
   `AgentRunner` with repository/PR metadata, checkout token, model, timeout,
   prompt and cancellation signal. Installation revocation or suspension
   aborts the request and runner execution, and stale results are rejected even
   if the installation is later reapproved. The
   [per-run relay](agent-runner.md#model-routing) enforces the model route.
   Store the validated response header separately from the requested model.
   Older runners and demo runs may omit it.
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
8. Read the full thread inventory and recheck the head and policy. Submit
   the review, persist its ID and URL, then apply eligible thread edits and
   resolutions. Finish the open check with the verdict, title and summary.
9. Mark the run `completed` with the final check state and timestamps.

### Re-reviews and force-pushes

The gateway reads [review threads](https://docs.github.com/en/graphql/reference/pulls#pullrequestreviewthread)
with the installation identity. It checks the current head on every page
and rejects missing or repeated pages and changes in the total thread count.
Only a submitted root comment with `viewerDidAuthor` and the reviewer's
trailing `review-finding:v1` marker can participate. An App reply to a human
thread is insufficient. Legacy unmarked discussions stay untouched.

The marker stores two digests of the normalized finding topic (title or body)
and code at the anchor. It contains no token, raw source or line number.
Paths and sides must match, allowing a rename identified by GitHub.
For a live discussion, GitHub's current mapped line is authoritative.
An outdated position can follow the same code to a unique new location.
This is conservative matching, not semantic equivalence. A rewritten topic
or ambiguous repeated code can produce a new comment.

| Observed state                                         | Action after the new review succeeds                                                                |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Same location and topic                                | Reuse the thread. Edit a changed body only with permission and no replies.                          |
| Resolved or minimized match                            | Suppress the repeat. Never reopen it or convert the agent verdict into approval.                    |
| Outdated match on moved code                           | Anchor the replacement in the new review and resolve the unanswered obsolete thread when permitted. |
| Outdated and absent from the review                    | Resolve only if unanswered, permitted and the review is complete.                                   |
| Human thread, replies, missing marker or changed state | Leave the conversation alone.                                                                       |

Automatic resolution requires a decisive verdict, the full changed-file count
and no unanchorable findings. Before a mutation, the gateway reads the thread
again to check ownership, head, body, location, permission and discussion
state. GitHub has no atomic compare-and-set between this read and a mutation.
A competing human action can still race it. If GitHub rejects the review, no
thread mutation runs. A later mutation failure fails the check. On restart a
run that already recorded a submitted review fails closed instead of posting
it again. A new review requires an explicit retry or another eligible event.

### Fail-closed path

Any exception in steps 1–8, including timeouts, non-2xx bridge responses,
schema errors, or GitHub API errors, is caught by `processRun`:

- the error is stored on the run (`status = failed`, truncated sanitized
  message);
- the service attempts to conclude the same check with `failure`, creating a
  failure check if there is no known ID,
- if access was revoked, the run fails without attempting to publish a check or
  review,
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

- Installation allowlist is default-deny and limited to `active`
  installations; suspension or uninstall revokes access and cancels in-flight
  work. Demo mode creates one allowed demo installation for local UX.
- Fork PRs are skipped by default because a review agent executes commands in
  its runtime. Enabling them is an explicit settings choice.
- The dashboard API compares bearer tokens with `timingSafeEqual`.
- Secrets are validated at boot in production mode; missing App credentials,
  invalid/encrypted/non-RSA private keys, weak or duplicated secrets, or missing
  agent runner settings throw `ConfigError` and the process exits without
  printing secret values.
- Token handling: the review client token is cached in memory only. Checkout
  tokens are single-repository `contents: read`, passed to the agent runner
  over the internal NetBird link, should never be logged or written to the
  workspace, and are revoked when the run ends. Upstream error bodies and
  stacks are not copied into run history, checks or logs.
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
