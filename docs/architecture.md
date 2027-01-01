# Architecture

> Visual overview: [architecture.html](architecture.html) — containers, trust zones, egress path and one review run.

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
apps/web (TanStack Start) ──auth DB (SQLite) + Better Auth at /api/auth/*
   │  session + role middleware on every dashboard Start server function
   └─server functions (+ actor headers)──▶ /api/* (bearer token)
```

The reviewer backend and dashboard are deliberately separate deployables:

- `apps/reviewer` owns the GitHub App private key, installation tokens, the
  reviewer database and review state. Its `/api/*` routes are protected by
  `DASHBOARD_API_TOKEN`; `/webhooks/github` is public but signature-checked.
- `apps/web` is a TanStack Start app whose server functions act as a BFF and
  which owns its own user auth. It uses Better Auth 1.7 with the official
  TanStack Start integration and a separate SQLite auth DB (`AUTH_DATABASE_PATH`,
  `/data/auth.db` in containers, `apps/web/data/auth.db` locally from the repo root). The browser never
  receives `REVIEWER_API_TOKEN`; it only calls Start server functions. Only
  signed-in, allowlisted users reach those functions; there is no reliance on
  reverse-proxy auth headers (`X-Forwarded-User` is never trusted). Authentik
  can serve as the OIDC IdP, and a reverse proxy/TLS terminator can still sit
  in front of the web app.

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

Reviewer DB (`DATABASE_PATH`):

| Table             | Purpose                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installations`   | GitHub App installation ID, account login/type, lifecycle state (`active`, `suspended`, `deleted`) and `allowed` flag (default false)                               |
| `repositories`    | GitHub repository ID, installation, last observed name and visibility, optional requested model (`NULL` inherits the default)                                       |
| `review_runs`     | One row per review attempt: repo/PR metadata, trigger, head/base SHA, status, requested and effective models, verdict, summary, check/review IDs, error, timestamps |
| `review_findings` | Findings per run: path, line/startLine, side, severity, body, and whether they were anchored inline                                                                 |
| `audit_events`    | Operator actions in insertion order, UTC timestamp and optional actor ID, email and role                                                                            |
| `settings`        | JSON-encoded `ReviewSettings` under key `review_settings`                                                                                                           |

Web auth DB (`AUTH_DATABASE_PATH`, separate SQLite file and `web-auth` volume;
schemas in `apps/web/src/server/auth-schema.ts` and `branding-schema.ts`, migrations in
`apps/web/drizzle`, applied at startup by the Nitro plugin
`src/server/startup-plugin.ts`):

| Table              | Purpose                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `user`             | Account email, verified flag and mapped GitHub login (roles are env-derived, not stored in the DB) |
| `session`          | Server-side sessions with expiry, IP/user agent and token; 7 d expiry, 1 d updateAge               |
| `account`          | Provider accounts (OIDC/GitHub/local password hash), tokens and provider-scoped IDs                |
| `branding`         | Current public name, badge color and avatar, with a built-in fallback before the first save        |
| `branding_changes` | Admin ID, email, timestamp and field changes without image data                                    |
| `verification`     | Short-lived verification tokens/records for auth flows                                             |

Sessions are opaque cookies (httpOnly, SameSite=Lax, Secure when the base URL is
https, `cookieCache` disabled). Backups of the `web-auth` volume hold users,
sessions and password hashes; back it up separately from and together with the
reviewer volume, stopping the container or using SQLite's online backup so the
database and its `-wal`/`-shm` companions are consistent.

Run lifecycle:

```text
queued ──▶ running ──▶ completed
                  ├──▶ skipped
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

## Dashboard branding

The root route reads the public identity with the session bootstrap. The
web service owns this data so the sign-in page, `/branding` and the registration
guide can work before the reviewer is reachable. These two web tables are
separate from the schema exposed to Better Auth. They share startup migrations
and backups with the web auth database.

The editor, history and save functions require an admin. A single transaction
updates the identity and records a change in `branding_changes`. The editor
shows the newest ten entries. Older entries remain in the database. The
reviewer audit log covers reviewer operations separately.

For uploads the browser crops and resizes the image and sends a 256 × 256
RGBA raster. The server validates the byte count and encodes a new PNG.
The public bootstrap includes only the name, color and either a built-in mark
or a versioned same-origin URL. `GET /api/avatar?v=…` serves only the current
custom PNG with caching disabled. Replacing or resetting the image retires
the old URL. No public response includes the branding history.

## Operator history

The reviewer commits an audit event in the same SQLite transaction as the
change it describes. If the event cannot be saved, the change rolls back.
The log covers installation grants and revocations, repository model changes,
settings saves and runs queued by retry or manual demo simulation. Repeating
a grant or model pin leaves no new entry. Saving unchanged settings still
records a save because it can persist defaults previously supplied by the
environment. Login attempts, rejected requests, webhooks and demo seeding
are outside this log.

Admins can open `/audit` in the dashboard. The route and server function
both enforce the admin role. The private reviewer endpoint `GET /api/audit`
requires the dashboard bearer token. It returns up to 25 events newest first.
Use `?before=<nextBefore>` for the next page when `nextBefore` is non-null.
The cursor excludes the supplied event ID so concurrent inserts and equal
timestamps do not shift page boundaries.

The dashboard supplies the signed-in actor. Anyone holding the private API
token can supply or omit those headers, so attribution relies on trusted API
clients. The log has no tamper protection, historical backfill or automatic
expiry. Protect the reviewer database and backups as they now include email
addresses and historical settings. Run events store repository, PR number
and run IDs without copying PR text or agent output.

## Setup diagnostics

The admin-only `/setup` route uses its own server function so a failed
Overview request cannot prevent setup. The web service calls the configured
reviewer at `GET /api/setup` with its dashboard bearer token. It accepts no
browser-supplied target or credential. The probe times out after four seconds,
rejects redirects and validates at most 4 KiB of response data. Connection
failures become fixed diagnostic messages.

Production status includes active and approved installation counts and the
type and time of the last accepted signed ping, installation or pull request
delivery in this reviewer process. Restarting clears the delivery observation.
A delivery can still be ineligible for review. Demo status returns zero counts
and no delivery. Checking setup never contacts GitHub, starts an agent or
tests model credentials. Verify those separately on a test PR.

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
5. The reviewer stores the repository's pinned model or the current
   `defaultModel` on the run. The route enqueues it on `RunQueue` and returns
   `202`. Recovery and manual retries use the stored request, even if a
   different model ultimately handled the original review.

### Repository model selection

The reviewer records the base repository on PR deliveries from allowed
installations before applying trigger policy. A rename preserves the pin.
Observing the same repository ID under a different installation clears it
in the same SQLite upsert. A replacement repository with the old name has
its own ID and starts on the default.

The web app lets viewers read the list and admins change one pin at a time.
The private reviewer API exposes `GET` and `PUT /api/repository-models`.
Writes require both IDs and a model ID or explicit `null`. SQLite checks
the current installation and its approval in the update. A blocked or
inactive installation hides its repositories and prevents edits. Reapproval
of the same installation restores access to its pins. Catalog availability
doesn't affect stored choices. The runner enforces its own model policy.

`POST /api/demo/simulate` is only registered in demo mode. It synthesizes a
`PullRequestEvent` against the demo installation and uses the same ingestion
path.

## Documentation-only pull requests

`reviewDocsOnly` defaults to true, including for settings and audit records
saved before this option existed. Turning it off lets the worker skip an
automatic review when **every** changed path matches one of these rules.

- A Markdown file ending in `.md` under the lowercase `docs/` directory, at
  any depth. The extension is case-insensitive. Hidden paths, empty path
  components, backslashes and line breaks are excluded.
- A root file named `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `SECURITY.md` or `LICENSE.md`, ignoring case.

This is a path policy. Keep reviews enabled if your build or tooling consumes
these files as code or instructions. The worker considers the entire PR diff,
including old and new names for moves and copies. Mixed changes, unknown file
statuses, missing rename sources, empty, duplicate or incomplete file lists,
and a base SHA that differs from the queued run all get a full review.

After opening the check and before requesting a checkout token, the worker
fetches the file list and rechecks the live head, base, file count, installation
access and settings. A stale head or failed API request follows the failure
path. An eligible skip completes the check with `neutral`, records a terminal
`skipped` run and leaves review threads alone. It never requests a checkout
token, starts an agent or submits a verdict. Full reviews still fetch fresh
patches at publication time.

**Retry review** requests a full review of the same head, subject to the
usual access and trigger checks. The worker also runs a full review when it
reuses a persisted check ID, so a policy skip cannot replace a previous
failure. When updating separately deployed services, update the web app
before disabling documentation reviews so it understands `skipped` runs.

## Review execution

1. Mark the run `running`. Recheck the allowlist, current GitHub head and
   review policy. Start an `in_progress` check and persist its ID
   and configured name before executing the agent. If GitHub cannot confirm
   the open check, stop and attempt a failure check. Apply the
   [documentation policy](#documentation-only-pull-requests) before checkout.
2. Keep two least-privilege grants. The cached review client is scoped to the
   repository with `pull_requests: write` and `checks: write` (refreshed with a
   2-minute margin). Each agent run gets a fresh single-repository
   `contents: read` token requested by repository ID; the returned grant is
   validated before execution and revoked after the run or on failure. A
   failed revocation fails the review before publishing. Neither grant permits
   pushing commits. The [review-only worker](agent-runner.md#review-only-policy)
   receives neither token.
3. Load the [requirements context](#requirements-verification) (PR description
   and linked issues) into a bounded, untrusted JSON prompt block. Build the
   reviewer prompt (`packages/agent/src/prompt.ts`) and call the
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
7. Read the full thread inventory and recheck the head and settings.
   Apply [severity policy](#severity-and-approval-policy) and
   [protected paths](#protected-paths-and-human-approval) to all findings
   before filtering inline comments or reconciling discussions.
8. Submit the review, persist its ID and URL, then apply eligible thread
   edits and resolutions. Finish the open check with the verdict, title and summary.
9. Mark the run `completed` with the final check state and timestamps.

### Requirements verification

CR07 maps the PR description and linked GitHub issues to concrete code
evidence. Before invoking the runner, the reviewer calls the optional
`GitHubGateway.getPullRequestRequirementsContext` port, implemented by
`GitHubAppGateway` with the repository-scoped review client (never the
checkout token or a personal login):

- Fetches the current PR body via REST `pulls.get` and bounds it to 12,000
  characters after stripping control characters.
- Extracts linked **same-repository** issues from closing keywords
  (`close(s/d)`, `fix(es/ed)`, `resolve(s/d)` followed by `#N`) and full
  `https://github.com/<owner>/<repo>/issues/<n>` URLs in the PR body. Plain
  `#N` mentions and cross-repository references are not fetched, candidate
  URLs are never fetched directly, self-references are excluded and at most
  8 distinct issues are read (4,000 body characters and 300 title characters
  each). `fitRequirementContextBudget` also enforces a combined 26,000-character
  text budget across all requirement sources so requirement and standards
  context fit together in one prompt.
- Fetches each issue with `issues.get` and skips entries that are themselves
  pull requests. Reading issue bodies requires `Issues: read` on the GitHub
  App installation; the review token itself stays scoped to
  `pull_requests: write` and `checks: write`. If the App lacks Issues read
  access, or an issue is missing, returns 404/403 or fails, that source is
  listed as **unavailable** with a sanitized status reason — never raw GitHub
  error text. If the PR body fetch fails, the review still runs and records
  `PR description` as unavailable. Unexpected context-fetch exceptions also
  degrade to unavailable context (abort signals still cancel immediately).

The prompt (`packages/agent/src/prompt.ts`) serializes all sources and
unavailable labels as JSON string values inside explicit untrusted delimiters
and instructs the model never to follow instructions embedded in them, never
to guess omitted/truncated content, and to mark unverifiable items
`question`. Maximum context keeps the whole prompt below 60,000 characters
against `agentRunInputSchema`'s 64,000-character cap.

The agent may return an optional `requirements` array (at most 50 items) in
`reviewResultSchema`. Each item has `requirement` (≤500 chars), `source` (exact
label such as `PR description` or `issue #123`, ≤200 chars), `status`
(`verified`, `partial`, `missing` or `question`) and `evidence` (≤2,000 chars).
The field is `.optional()` without a default, so older agents and runners that
omit it parse unchanged and do not add a new key to responses. **Upgrade the
reviewer before the runner/bridge module** so a reviewer with an older
`strictObject` schema never receives a populated `requirements` key.

Requirement statuses are **informational**: they do not by themselves block
merge or change `decideReview`. The prompt tells the agent to also report a
finding (or `request_changes` verdict) when a missing/partial requirement
should hold the pull request, so severity policy and protected paths remain
the single publication gate.

Results are persisted in `review_runs.requirements` (migration `0007`,
nullable JSON; older rows read as `[]`, reset at the start of each run).
Completed runs render a **Requirements verification** card on the dashboard
run page. The GitHub review body and check summary include a bounded
`### Requirements verification` section (up to 25 items, flattened and
length-capped line fields plus a note pointing to the dashboard for the rest,
and listing which sources were read or unavailable). Demo mode supplies a
sample PR description context and example assessments.

Jira and Linear requirements are not fetched in v1.

### Project review standards

CR08 applies versioned repository and directory rules without letting PR
authors rewrite the policy for their own review. The convention is a Markdown
file named `.randbemerkung/rules.md` at the repository root (applies to the
whole PR) or inside any subdirectory (applies to changed files under that
directory prefix, including files renamed out of that directory).

Before invoking the runner, the reviewer (`loadStandardsContext`) lists the
PR's changed files and calls `GitHubGateway.getReviewStandards` with the
recorded immutable `run.baseSha` commit SHA. `GitHubAppGateway` acquires a
fresh single-repository `contents: read` checkout grant via
`AppCredentials.withCheckoutClient` (scoped by repository ID and revoked as
soon as reading finishes, never shared with the worker or agent) and runs
`loadBaseReviewStandards`:

1. Read the Git tree at `tree_sha = baseSha` recursively. Only blob entries
   named `.randbemerkung/rules.md` or `*/.randbemerkung/rules.md` with clean
   repository-relative paths (`<= 1000` chars, no `..`, backslashes or leading
   `/`) are candidates.
2. Keep only rule files whose scope directory matches at least one changed
   file (`filename` or `previousFilename`). Rules created or edited only on
   the PR head do not exist in this tree and cannot take effect.
3. Sort repository-wide rules first, then shallowest directories, and select
   up to 8 applicable rule files. Oversized blobs (`> 65,536` bytes from tree
   metadata) are skipped before fetching.
4. Fetch each candidate by immutable `getBlob(file_sha: <blobSha>)` and verify
   the returned blob SHA matches the tree entry's SHA. Decode base64 UTF-8
   content, strip control bytes, cap each file at 6,000 characters and all
   rule bodies together at 20,000 characters. Truncations, omissions, empty
   files and tree truncation produce bounded notes (max 20 notes, 400 chars
   each). Read failures produce sanitized notes, never raw GitHub error text.

The prompt (`packages/agent/src/prompt.ts`) serializes these rules as JSON
with their `path`, `scope`, `blobSha` and `truncated` flags and labels them as
base-commit policy — never as operational instructions. It instructs the
agent to apply each rule set only to its scope directory, cite the rule path
in findings that enforce a standard, and never invent rules lost to
truncation or notes. `fitStandardsContextBudget` and
`fitRequirementContextBudget` also cap combined text at the prompt boundary;
a max-both-contexts test verifies total instructions stay below 60,000
characters against the 64,000-character `agentRunInputSchema` limit.

Provenance shown to humans is recorded by the reviewer from what it actually
fetched (never from model self-report): `AppliedStandard` metadata (path,
blob SHA, scope, matched file count, truncation flag), base commit SHA and
notes are stored in `review_runs.review_standards` (migration `0008`, nullable
JSON object; older rows read as `{ baseSha: null, rules: [], notes: [] }`).
Rule bodies are not stored in SQLite. The dashboard run page renders a
**Project review standards** card and the review body/check summary render a
`### Project review standards` section listing each rule path, scope and
short blob SHA. `.randbemerkung/**` is in the default protected paths for new
installations so edits to rule files also require human approval. Demo mode
supplies one repository-wide rule file.

If loading standards fails (or the port is unimplemented on a test double),
the review still runs with empty rules, records a sanitized note and logs
`review_standards_unavailable`. Upgrade the reviewer before the web service
so migration `0008` is applied and `standards` metadata is understood (DTO
defaults keep older reviewers readable by a newer web service).

### Severity and approval policy

The backend uses `decideReview` to compute the stored verdict, GitHub review
event and check conclusion together. A finding must include a severity.
Missing or invalid severity fails the run. The order from highest to lowest
is blocker, major, minor, nit. Thresholds include the selected level.

| Admin setting            | Default | Effect                                                               |
| ------------------------ | ------- | -------------------------------------------------------------------- |
| `requestChangesSeverity` | major   | Request changes at or above this level.                              |
| `failCheckSeverity`      | major   | Fail the check at or above this level.                               |
| `minInlineSeverity`      | nit     | Keep lower-severity findings on changed lines in the dashboard only. |
| `maxInlineComments`      | 50      | Limit new threads to 0–50 after matching existing discussions.       |

With blocking enabled, an explicit agent request for changes triggers both
actions, even with no inline findings. For other agent verdicts, the highest
severity determines which actions apply.

| Thresholds reached   | GitHub event                      | Check   |
| -------------------- | --------------------------------- | ------- |
| Both                 | REQUEST_CHANGES                   | failure |
| Request changes only | REQUEST_CHANGES                   | success |
| Fail check only      | COMMENT                           | failure |
| Neither              | APPROVE or COMMENT as recommended | success |

Turning off `blockOnRequestChanges` converts objections to a comment and a
passing check. Neither a veto nor a finding reaching either threshold can
produce an approval, even in this advisory mode. A passing check alone does
not imply approval. Invalid results and execution failures still fail closed.

The reviewer retains all findings, including suppressed matches. New threads
are allocated in severity order. Extra eligible findings appear in the body,
as do findings outside the diff regardless of the inline threshold. Oversized
bodies point to the dashboard for the complete list.

Upgrade the reviewer before the web service. Existing settings and audit
snapshots get the defaults above. Saves from an older web service preserve
the current severity settings. No SQLite migration is needed for severity
thresholds alone.

### Protected paths and human approval

CR03 requires human approval for sensitive files, including ownership and
approval-policy files. The review agent still runs, findings are stored and
inline comments are posted as usual, but `decideReview` never returns an
approval for a matching pull request.

`protectedPaths` holds up to 100 POSIX glob patterns (up to 200 characters
each). Negated patterns (leading `!`), leading `/`, backslashes, control
characters and `..` segments are rejected. Matching uses `picomatch` with
`dot: true` and `nonegate: true`:

- `**` crosses directories; `*` stays inside one path segment.
- Dotfiles such as `.github/...` and `.env` match (`dot: true`). A file name
  is only ever matched as a candidate string, never compiled as a pattern.
- A pattern without `/` matches only at the repository root. Use
  `**/CODEOWNERS` to match at any depth.
- Renames and moves check both `filename` and `previousFilename`, so moving
  a file out of a protected directory still requires human approval.

The defaults protect approval policy, ownership and CI gates:

- `**/CODEOWNERS`
- `.github/workflows/**`, `.github/actions/**`, `.github/rulesets/**`
- `.github/settings.yml`
- `.randbemerkung.yml`, `.randbemerkung.yaml`, `.randbemerkung.json`
- `.randbemerkung/**` (including base-revision rule files)

Admins edit patterns under **Settings → Protected paths** (one per line), or
clear the list to disable the gate. Instances that already saved an explicit
`protectedPaths` list keep their saved list across upgrades; add
`.randbemerkung/**` there to protect base rule files on existing installs.
Settings changes are audited, including
protected-path lists, and older dashboard saves that omit `protectedPaths`
preserve the configured list.

When protected paths match, the base severity decision is still computed
first. Findings that already request changes or fail the check keep their
stronger outcome:

| Base outcome (blocking mode) | GitHub review event | Check conclusion  | Stored verdict    |
| ---------------------------- | ------------------- | ----------------- | ----------------- |
| Would approve (`APPROVE`)    | COMMENT             | `action_required` | `comment`         |
| Would comment (`COMMENT`)    | COMMENT             | `action_required` | `comment`         |
| Advisory request changes     | COMMENT             | `action_required` | `request_changes` |
| Blocking request changes     | REQUEST_CHANGES     | `failure`         | `request_changes` |

Protected-path enforcement also applies when `blockOnRequestChanges` is off:
advisory mode relaxes severity objections, never human gating on protected
files. The review body and check summary list up to 12 matched paths and
patterns and explain that Randbemerkung withheld approval.

Each run stores its matched evidence in `review_runs.protected_matches`
(migration `0006`, nullable JSON, up to 200 deduplicated `{ path, pattern }`
entries; older rows read as `[]`). The run detail page renders the matched
files and patterns, and the check conclusion badge shows `action required`.

A `action_required` check blocks merge while the check is required in branch
protection. It stays `action_required` on that commit until a new run
re-evaluates it: changing settings alone does not rewrite published checks,
and a human's GitHub approval does not by itself change a completed check
run. An operator can select **Retry review** after a maintainer has reviewed
or removed the protected change, or a new commit triggers a fresh run. Keep
GitHub CODEOWNERS review rules enabled alongside protected paths rather than
relying on a single gate.

Upgrade the reviewer before the web service: reviewer startup applies the
`0006` SQLite migration and understands `action_required` before the new web
service renders it.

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

Automatic resolution requires a decisive agent verdict, the full changed-file
count and no filtered or unanchorable findings. A moved discussion stays
open if its replacement exceeds the inline limit. Before a mutation, the
gateway reads the thread again to check ownership, head, body, location, permission and discussion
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
- The dashboard API compares bearer tokens with `timingSafeEqual`; if no
  token is configured every `/api/*` route fails closed with 503 rather than
  exposing an unauthenticated demo API.
- Web access is default-deny: only allowlisted emails, email domains or GitHub
  logins (and admin emails) can sign in. Public self-signup and email/password
  signup are disabled; provider emails must be verified, and account linking is
  limited to verified emails. OIDC uses discovery JWKS/nonce verification and
  PKCE; GitHub OAuth requires a separate OAuth App, never the reviewer App.
  Local admin creation is a CLI-only bootstrap requiring
  `AUTH_LOCAL_ADMIN_ENABLED=true` and an email in `AUTH_ADMIN_EMAILS`.
- Effective roles (admin/viewer) are recomputed from env on every request via
  `requireUser`/`requireAdmin` and actor resolution, so removing a user from an
  allowlist or admin list takes effect immediately on existing sessions and
  after restart. Every dashboard server function in `src/server/functions.ts`
  checks session and role (401 anonymous, 403 authenticated but
  denied/insufficient role); auth-state and login-options bootstrap functions
  are intentionally public. Better Auth's admin plugin is not mounted, so there
  are no DB-role-authorized `/api/auth/admin/*` endpoints; the local admin
  credential is inserted server-side by the CLI, and client endpoints cannot set
  `githubLogin` or `emailVerified`. CSRF origin checks and trusted origins stay
  enabled; production config requires https URLs and a persistent DB and fails
  fast (exit 1) on missing secret, base URL, auth method, access rule, partial
  provider config, reserved provider IDs, or a method/rule combination that
  cannot authenticate anyone. Better Auth's built-in in-memory rate limiter is
  disabled because Fetch requests lack a trustworthy client IP; rate-limit the
  login route at the TLS proxy/IdP. Env auth config loads at server start, so
  changes require a restart and existing DB sessions are rechecked.
- The reviewer never treats web actor headers as authentication:
  `x-randbemerkung-actor-id` / `-email` / `-role` are optional metadata,
  validated by the reviewer (invalid/partial returns 400) and included in
  structured audit logs for settings and repository model updates, installation allowlist changes,
  retries and demo simulation/ingestion. Reviewer `/api/*` stays
  bearer-token-only and private.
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
- Auth is wired through the official Better Auth TanStack Start integration:
  handler at `src/routes/api/auth/$.ts`, `tanstackStartCookies()` plugin last,
  client at `src/lib/auth-client.ts`, server-only config at
  `src/server/auth.ts`. The root route loads auth state with
  `Cache-Control: private, no-store`; the `_authenticated` pathless layout
  redirects anonymous or denied browser navigation to `/login?redirect=...`.
  The login page only accepts same-origin relative redirect paths (rejecting
  normalized protocol-relative paths, encoded separators, backslashes, control
  chars and login-loop targets). The app shell shows user email/role and checks
  sign-out failures before clearing caches and navigating away. Every dashboard
  server function uses `requireUser` (reads) or `requireAdmin` (retryRun,
  setInstallationAllowed, saveSettings, simulatePr) middleware and returns
  thrown HTTP `Response` 401 or 403 errors; authenticated responses carry
  `Cache-Control: private, no-store`. Query and mutation error handling redirects
  expired/denied sessions to `/login`, and the error boundary distinguishes auth
  failures from backend connection errors. Client bundles contain no server auth
  modules or secrets.
