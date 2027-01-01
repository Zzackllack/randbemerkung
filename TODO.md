# Randbemerkung TODO

Tracker for [Configs issue #172 — Self-hosted AI PR reviewer](https://github.com/Zzackllack/Configs/issues/172).

**Legend**

- `[x]` Implemented in this repo and exercised locally (tests, demo mode, build, or container smoke test).
- `[ ]` Not finished. Notes say whether code exists but still needs live proof, or whether the work has not started.

The issue should only be closed once the live-verification items (especially **G1**) are checked. This file tracks the repository state, not production proof.

See also the [competitor research and feature roadmap](#competitor-research-and-feature-roadmap).

## Status at a glance

- Scaffold, domain pipeline, fail-closed behaviour, dashboard, demo mode, SQLite store, GitHub App gateway client, agent-runner client and both compose stacks are in place.
- App-level web auth is implemented in `apps/web` (Better Auth 1.7, OIDC/GitHub/local admin, default-deny allowlists, viewer/admin roles, protected routes/server functions, actor metadata audit logging) with tests (mock OIDC/GitHub flows, CLI, config failures), built-server integration smoke via `pnpm --filter @randbemerkung/web build && pnpm --filter @randbemerkung/web test:built` (also in `pnpm verify`), and Docker image smoke coverage. Live real-IdP/GitHub OAuth browser verification remains open.
- **Not yet proven:** any real GitHub App webhook/review/check flow on a real PR.
- The [review-runner bridge](docs/agent-runner.md) builds as one module. Local tests exercised Git, Docker and OpenCode 2.6.6 with simulated inference. Sysbox, paid inference and GitHub App verification remain open.
- **Not started:** public webhook ingress, published images/Coolify deploy and review-quality evaluation. Web auth live Authentik OIDC/GitHub OAuth browser proof is still pending.

## A. Review behavior

- [x] **A1** Start automatically when a PR is opened. — webhook ingestion handles `opened`; live delivery not verified yet.
- [x] **A2** Triggered by GitHub webhooks, not a cron scan. — `POST /webhooks/github`; signature verification implemented; no cron exists.
- [x] **A3** Re-review on synchronize, reopen, and ready-for-review. — policy accepts all three; live behaviour not verified.
- [x] **A4** Cover every repo the App is installed on, with zero per-repo registration. — installation/repository records come from webhooks; no per-repo config.
- [ ] **A5** Post a real GitHub review with inline comments, not one text blob. — `GitHubAppGateway.submitReview` implemented and tested with fakes/containers; not yet posted by a real App.
- [ ] **A6** Submit Approve and Request changes, not comment-only. — verdict mapping implemented (`APPROVE` / `REQUEST_CHANGES`); not yet observed on GitHub.
- [ ] **A7** Publish a visible status/check that can block merge. — In-progress and completed checks plus same-head PATCH updates are tested locally. Still needs required-check and merge-blocking proof on GitHub.
- [ ] **A8** Behave like a human reviewer, not a bot dropping a comment. — review prompt and collaborative output exist; behaviour not evaluated.
- [ ] **A9** Quality target: CodeRabbit / Macroscope / Greptile class. — not evaluated.
- [x] **A10** Slash commands may exist, but cannot be the only path. — no slash commands in v1; automatic path is the primary path.
- [x] **A11** Decide handling for drafts, forks, bot PRs, doc-only changes. — Drafts, forks and bots default off. Documentation reviews default on. Admins can [skip automatic reviews for documentation-only PRs](docs/architecture.md#documentation-only-pull-requests) with a neutral check and no agent. Core and reviewer tests cover file inventories, stale heads, failures and manual retries. Local demo browser checks cover Settings, audit, filtering and retry. Real GitHub check behavior remains under A7/G1.

## B. GitHub identity and access

- [x] **B1** Own GitHub App as the primary identity, not a PAT. — `@octokit/auth-app` installation tokens only; no PAT path.
- [ ] **B2** One complete bot identity reused for review, chat, and engineering tasks. — reviewer uses the App identity; chat/engineering reuse is not built yet.
- [x] **B3** Works across multiple orgs, not just the personal account. — installation-scoped design, no account-specific assumptions; live multi-org test pending.
- [x] **B4** Public installation allowed, but usage gated by an allowlist editable in the UI or config. — default-deny installation allowlist + Installations UI; suspend/uninstall revokes access and cancels active reviews, unsuspend requires reapproval.
- [x] **B5** Branding: `ZLB-Review`, custom avatar, configurable badge colour. — [Branding editor](README.md#reviewer-branding) with a preset, image upload, color picker, sign-in preview, PNG export and admin change history. Local browser checks cover save, upload, download, mobile layout and reset. Built HTTP tests cover persistence and viewer denial. Applying the profile to a real GitHub App remains in step 3.
- [x] **B6** Never inherits the personal `gh` login; both identities coexist. — no `gh` login reads; installation tokens only. Runtime bridge must preserve this.
- [ ] **B7** Least-privilege scopes: PR write, contents read, issues write. — code requests separate repository-scoped review (PR/checks write) and single-repo checkout (`contents: read`) tokens and validates/revokes grants; the real GitHub App and its scopes have not been created/verified yet.
- [x] **B8** Decide review-only vs. may push fix commits. — [Review-only](docs/agent-runner.md#review-only-policy). Fixes go in findings. Grant tests reject contents write, and the Docker fixture verifies writable build output alongside read-only Git metadata and diff. Live App and Sysbox checks remain separate.

## C. Agent runtime

- [ ] **C1** Execute inside the existing `agent-container` on Sysbox, not on the bare host. — The bridge and dedicated Sysbox stack exist. Running a real review inside that stack is unverified.
- [ ] **C2** Own filesystem and workspace, isolated from the personal workspace. — Private per-run checkout and disposable worker implemented. Verify runtime isolation on the Sysbox host.
- [ ] **C3** Full tool parity: shell, file read/write, MCP, web search/fetch, curl, Java, Python, pnpm/npm. — The pinned OpenCode worker read a real fixture checkout and diff via shell. Remaining tools, MCP and deployed parity need proof.
- [ ] **C4** Can actually run commands and containers, not just produce text. — A simulated model invoked shell through OpenCode 2.6.6 in the isolated worker. Container execution still needs a safe design. Never mount a daemon socket.
- [ ] **C5** Reuse the existing image; bundle dependencies instead of building a new image per feature. — One bundled module targeting the existing image and a cached worker copy. Verify the digest and both launches in Sysbox.
- [ ] **C6** Volumes isolated from personal credentials and private projects. — The rendered Compose project and isolated Docker fixture passed mount and credential assertions. Audit the deployed Sysbox instance.
- [ ] **C7** Decide shared config: Codex/OpenCode auth, MCP servers, `AGENTS.md` — share, copy, or keep separate. — The bridge keeps auth, MCP and instructions separate. Live configuration audit pending.
- [ ] **C8** Clone/checkout the repo and diff inside the container. — Real Git smart-HTTP fixture proved exact checkout and merge-base diff under test. Verify on Sysbox.
- [ ] **C9** Internet access for docs and Context7 during review. — The internal review network has no default route. A narrow, trusted documentation service still needs design and verification.

## D. Models and cost

- [x] **D1** Native OpenCode Go as a BYOK provider. — Direct Go endpoint, stable session, model ID translation and bearer headers tested against a simulated upstream. Real key verification pending.
- [x] **D2** Arbitrary OpenAI-compatible base URL. — Configurable Chat Completions endpoint with prefix paths, streaming, tools, bearer auth and namespaced IDs tested locally.
- [x] **D3** Reuse the existing opencode→openai bridge, protected by an API key. — Default `bridge` route enforces Go IDs. Pinned CLI test verified the proxy request contract with a provider double. Live proxy test remains under D7.
- [x] **D4** Models discoverable; default model switchable in the UI. — model catalog endpoint + Settings selector implemented; live catalog call needs a running bridge to verify.
- [x] **D5** No free-tier dependency. Rate limits must fall back or fail loudly. — Pinned CLI tests proved both a 429 switch and 429 exhaustion with teardown. Reviewer tests verified stored model choice, failure check and no review on exhaustion.
- [x] **D6** Per-repo or per-purpose model profiles. — Admins can pin or clear the review model per [repository and installation](docs/architecture.md#repository-model-selection). SQLite, reviewer and web tests cover renames, transfers, access checks and retries. Local demo in Chrome verified pinning, restart persistence and reset to the default. Live provider proof remains under D7.
- [ ] **D7** Traffic routed through the own proxy to control cost. — The isolated worker has one per-run relay, operator-configured route and optional allowlist. Verify a live `bridge` review with the proxy's redacted usage record, matched session ID and spending controls.

## E. UI, config, deployment

- [x] **E1** Web UI. — TanStack Start dashboard (overview, reviews, run detail, installations, settings).
- [x] **E2** Fast switching of the default review model. — Settings page updates the default model.
- [x] **E3** Clear first-run: connect backend, where credentials come from. — Admin [Setup guide](docs/architecture.md#setup-diagnostics) covers the private connection, GitHub App credentials, runner, installation approval and first PR. Built HTTP tests and local Chrome checks cover offline recovery, token mismatch, a locally signed installation fixture and viewer denial. Real delivery and publication remain under G1.
- [x] **E4** Configuration via env vars, matching upstream docs; no invented bind mounts. — `.env.example`, validated env config, separate `/data` SQLite volumes for reviewer (`DATABASE_PATH`) and web auth (`AUTH_DATABASE_PATH`, `web-auth` volume, `/data/auth.db` in containers, `./data/auth.db` relative to `apps/web` i.e. `apps/web/data/auth.db` locally).
- [x] **E5** One compose file for the backend stack; multiple services/images are fine. — `compose.yaml` (reviewer + SQLite volume).
- [ ] **E6** Frontend is its own compose stack and Coolify resource on another host, using the published upstream image. — separate `compose.web.yaml` and `WEB_IMAGE` override exist; no published image or Coolify resource yet.
- [ ] **E7** NetBird-only ports, minimal exposure. — defaults to loopback and documents NetBird IP binding; not deployed or verified on NetBird.
- [ ] **E8** Public webhook ingress (tunnel or relay). — not chosen or configured.
- [ ] **E9** SSO against the own Authentik. — OIDC support is implemented in `apps/web` (generic OIDC discovery with Authentik-compatible provider, verified ID token/email, PKCE, allowlist/roles) and exercised with a mock IdP; live Authentik OIDC login on a real deployment is still pending. No forward-auth header trust.
- [x] **E10** App private key via env/secret, fail fast when missing. — production config validation rejects missing/invalid key and exits.
- [x] **E11** Small footprint, few ports; 60 GB and port sprawl are disqualifying. — two small services, separate SQLite volumes (reviewer, web-auth), ports 8790 and 3000; no extra infrastructure.
- [x] **E12** Not branded everywhere; white-label preferred. — rubric/check name is configurable and pipeline text is unbranded; dashboard identity is configurable independently of check and GitHub App settings (B5).

## F. Scope and openness

- [x] **F1** Purpose-built PR reviewer, not a generic automation platform. — reviewer-only surface and queue.
- [x] **F2** CVE scans, issue→PR, Slack digests are valid ideas but out of scope for v1. — none included; documented as out of scope.
- [x] **F3** Fully open source, no open-core split. — AGPL-3.0-only, no open-core components.
- [x] **F4** No plugin, MCP, seat, or usage caps. — no caps or paid gates in the codebase.
- [x] **F5** Self-hosted, full control. — self-hosted Docker Compose stacks.
- [x] **F6** Built for agent-driven development. — `AGENTS.md`, `pnpm verify`, tests and docs included.
- [x] **F7** Free to run. — no paid service dependency; model usage is BYO provider at the user's cost.

## G. Trust and collaboration

- [ ] **G1** Capabilities proven on a real PR before being claimed. — **not done**. Requires a dedicated Sysbox deployment, model credentials, a real GitHub App and test PRs.
- [x] **G2** Changes go into the repo; no “here's what you should do” handoffs. — scaffold changes committed directly in this repo.
- [ ] **G3** Work gets pushed. — commits are local; no remote is configured/pushed yet.
- [ ] **G4** Decisions come with links and visual comparison, not prose walls. — links and docs exist; visual comparison of decisions not produced.
- [ ] **G5** Plan then execute, with subagents. — not part of this repo's tooling/process yet.
- [ ] **G6** Project-health bar for adopted tools: 100+ stars, commits within a month, full source. — all chosen libraries are active OSS with full source, but the star/commit audit is not recorded.

## Issue MVP scope

- [x] GitHub App webhook receiver (`pull_request` opened/synchronize/reopened/ready_for_review).
- [x] Token broker minting least-privilege installation tokens from the App key, with per-run checkout token revocation on cancellation/access revocation.
- [ ] One agent run in `agent-container` with the diff and repo. — Implementation ready for runtime tests. No real review yet.
- [ ] Review poster: inline comments anchored to diff lines, `APPROVE` / `REQUEST_CHANGES`, and a check run on the head SHA. — implemented and unit/container tested, not yet live on a real PR.
- [x] Anchoring inline comments across force-pushes. — Current diff, renamed files, moved anchors, A → B → A pushes and outdated App-owned threads exercised locally. Live GitHub behavior is still part of G1.
- [x] Re-reviewing on synchronize without duplicates or resurrecting resolved findings. — Matching App discussions are reused or suppressed. [Matching limits](docs/architecture.md#re-reviews-and-force-pushes) include rewritten titles and ambiguous repeated code. Live proof remains open.
- [x] Failing closed when the review did not complete. — tested for runner errors and schema errors; failure check is attempted.

## Next steps (recommended order)

1. [x] Implement the `agent-container` review-runner bridge from [docs/agent-runner.md](docs/agent-runner.md). — `apps/runner` bundles to one module. `pnpm verify` passed with 14 runner tests covering authenticated HTTP, bounded execution, cleanup and validated OpenCode events. Compose config validated. Live proof belongs to step 2.
2. [ ] Run the bridge locally against a test double and then inside the real Sysbox `agent-container`. — Local `pnpm --filter @randbemerkung/runner test:container` passed with authenticated Git, HTTP, Docker, mount/credential checks, failure and timeout cleanup. The [pinned CLI smoke test](docs/agent-runner.md#pinned-cli-smoke-test) passed shell, streaming, 429 and cleanup cases with the published image and simulated inference. The available Docker daemon lists only runc. Follow the [Sysbox proof checklist](docs/agent-runner.md#proof-still-needed-on-the-sysbox-host) on a dedicated host with the pinned image, a test installation and provider credentials.
3. [ ] Create the real GitHub App (permissions, events, avatar, private key, webhook secret), configure production env, allowlist a test installation.
4. [ ] Set up public webhook ingress (tunnel/relay) and deploy the backend stack; deploy the web stack separately on NetBird/TLS with its own auth env, create a local admin or configure OIDC (Authentik as OIDC IdP) / GitHub OAuth, and back up the `web-auth` volume.
5. [ ] Verify end-to-end on a real PR: inline comments, `APPROVE` and `REQUEST_CHANGES`, blocking check, fail-closed failure check; record proof for **G1**.
6. [x] Wire `opencode-openai-bridge` / OpenCode Go model routing and add explicit 429/fallback handling (**D1–D3, D5, D7**). — [Routing modes](docs/agent-runner.md#model-routing), model catalog filters, named fallback and fail-closed paths tested locally. D7 still needs live proof.
7. [x] Implement review-thread reconciliation on synchronize and same-head check updates. — SQLite retry and recovery tests, force-push and resolution fixtures, Octokit HTTP simulations and offline GitHub GraphQL schema validation pass. Verify the App viewer, live thread behavior and check transitions under step 5.
8. [ ] Publish container images and deploy via Coolify (separate frontend resource, `WEB_IMAGE`).
9. [ ] Decide remaining open items: shared agent config, webhook ingress choice, live Authentik OIDC/GitHub OAuth proof and auth follow-ups.
10. [ ] Evaluate review quality on real PRs and iterate on the prompt/agent setup against the CodeRabbit-class target.

## Post-v1 roadmap (agreed direction, not started)

These extend the reviewer beyond the issue #172 MVP. They are not implemented in the current scaffold.

- [ ] **R1 — Native OpenCode provider integration.** Make OpenCode's own provider integrations the default model path instead of the custom OpenAI-compatible relay, so OpenCode Go, OpenAI, Anthropic, Google, Bedrock, Azure and OAuth providers work without a protocol shim. Inject provider credentials per run inside the disposable worker (tmpfs, never personal auth dirs), prefer short-lived/scoped credentials, restrict worker egress to the configured provider endpoints, and keep the current relay as an optional hardened mode for untrusted/fork reviews. Verify native provider configuration on the pinned OpenCode version first.
- [ ] **R2 — Egress proxy, internet access, web search and trusted docs (C9).** Give the review agent outbound HTTP (`curl`, docs/dependency lookups, optional web search) through an in-run egress proxy on the worker network gateway, with an operator-selected policy: no egress, filtered public egress, or full public internet for trusted runs. Worker loopback (`127.0.0.1`, `::1`, `localhost`) stays direct inside the worker namespace via `NO_PROXY`, so an agent can still start and `curl` its own local dev server; the proxy itself rejects loopback destinations. For off-box traffic the proxy blocks private/RFC1918, carrier-grade NAT, link-local, NetBird/host/Docker gateway, cloud-metadata and IPv6 ULA/link-local targets, resolves DNS itself and connects to the validated IP (DNS-rebinding safe), returns a clear 403 reason the agent can read, and logs blocked/allowed destinations. Provide generic self-hostable search/MCP integration (for example a SearXNG sidecar or operator-configured search/MCP endpoint) instead of a personal provider plugin, with optional trusted docs access. Treat fetched content as untrusted, log/redact, and update prompt/tool policy; full egress plus native provider credentials requires dedicated spend-limited keys and hardened mode for untrusted/fork PRs.
- [ ] **R3 — Conversational review agent.** Handle maintainer replies on App-owned findings and review threads (`issue_comment`, `pull_request_review_comment`, review-thread events): evaluate new evidence, reply in-thread, correct findings, and update the check/verdict when appropriate. Ignore bots, self-comments and unauthorized actors; dedupe, lock per thread and rate-limit. Requires a non-review job type, session state stored outside the disposable worker, and a conversation view in the web UI.
- [ ] **R4 — Scoped review memory with audit UI.** Persist learnings at repository, user and global scopes with provenance (PR, comment, commit), explicit capture from maintainer corrections, retrieval into prompts, conflict handling, and TTL/disable/delete controls. The web UI must show which memories exist and which were used for a run, allow manual add/edit/disable/delete, and expose an audit trail. Isolate memory per installation; never auto-store untrusted PR instructions; harden against memory poisoning and measure quality impact.
- [ ] **R5 — Evaluation harness.** Benchmark review quality, false positives, memory effects and provider differences on a fixed real-PR set before changing defaults or accepting learning into prompts.
- [ ] **R6 — Split and slim runner/worker images.** Outer Sysbox runner image needs only Node, Docker daemon/CLI, git and the workspace entrypoint; the inner review-worker image should be a dedicated pinned target with Debian base utilities, OpenCode and only the language toolchains needed for review (e.g. Node, Java/Maven, Go), without T3 runtime, Codex, Docker daemon/socket, cloudflared or browser libraries. Use capability-neutral tags/targets in agent-container: `minimal`, `minimal-dev` (worker with selected toolchains) and `dind-base` (outer Sysbox runner base); keep the full image unchanged. Dropping T3/Codex/Docker from the worker should bring the pull from ~1.7 GB to roughly 0.5–0.65 GB (with selected toolchains); cache the worker image in the inner daemon so runs use `--pull=never`.
- [ ] **R7 — Trusted vs hardened run modes.** Decide a per-run network policy from signed webhook data and operator allowlists: an installation must already be allowed, the repository/org on the trusted list (or matching a trusted rule), the author on the trusted-people list or holding a trusted association (`OWNER`/`MEMBER`/`COLLABORATOR`, configurable), and the PR must not come from a fork. Trusted runs get full public internet through the R2 proxy and may use native providers; everything else (unknown authors, external contributors, forks, untrusted repos, optionally bots) defaults to hardened mode with no internet or provider-only egress/hardened relay. Add UI management for people/repo/org allowlists, expose the computed mode and reason on each run, re-check trust before execution, normalize `author_association` in PR events, and test spoofed/fork/untrusted payloads so trust cannot be influenced by PR content or comments.
- [ ] **R8 — Portable web authentication and SSO.** Replace the “no built-in auth; Authentik forward-auth only” assumption with app-level auth in `apps/web` using Better Auth (official TanStack Start integration; Drizzle/SQLite adapter in a persistent web-auth data directory). Support generic OAuth/OIDC providers (Authentik, Keycloak, Authelia, Google/Entra ID, etc.), optional GitHub OAuth using a separate OAuth App (never the reviewer GitHub App or its key), and an optional passkey/local-admin bootstrap for instances with no IdP. Enforce default-deny user allowlists (emails, domains, GitHub logins) and simple viewer/admin roles; protect every Start server function and mutation with session/role middleware, not just UI routes; add login/logout/session UI and first-run docs. Keep reviewer `/api/*` bearer-token-only and private; pass authenticated actor identity/role to the reviewer for audit and future user-scoped memory. Keep Authentik usable as the OIDC IdP instead of requiring a reverse-proxy header-trust setup. — **Progress:** implemented in `apps/web` with Better Auth 1.7 (official TanStack Start handler, separate `web-auth` SQLite DB/migrations, startup migrations), generic OIDC (discovery/JWKS/nonce/PKCE, verified emails), optional GitHub OAuth, CLI local-admin bootstrap, default-deny allowlists and viewer/admin roles recomputed from env, route guards and `requireUser`/`requireAdmin` on every dashboard server function, session/cookie/CSRF hardening, actor headers validated as metadata and logged by the reviewer, updated web image/config docs. Follow-up security hardening from strict review: removed Better Auth admin plugin endpoints and DB roles (local admin credentials inserted server-side), blocked nested `githubLogin`/`emailVerified` client writes, hardened redirect sanitizer against normalized protocol-relative paths, enforced https URLs/persistent DB/usable method-rule combinations/reserved provider IDs in production, disabled the misleading shared-bucket rate limiter (rate-limit at proxy/IdP), added auth-expiry redirect handling and logout failure checks, and made reviewer `/api/*` fail closed when its token is unconfigured. Tests cover config fail-fast, allowlists/roles, redirect sanitization, migrations/restart persistence, local admin CLI, disabled signup, sessions/cookies/CSRF, mock OIDC IdP (PKCE/nonce) and GitHub OAuth flows, protected server functions and actor header forwarding; `pnpm verify` runs built-server HTTP integration smoke (`test:built`) covering migrations, fail-fast, login/CSRF/cookies, 401/403 server functions, restart role recheck, logout and bundle isolation, and the web Docker image smoke is reproducible with `pnpm --filter @randbemerkung/web smoke:docker` (builds the image, then checks CLI bootstrap, fail-fast, migrations, login, SSR/actor headers and restart persistence). **Remaining:** live real IdP (Authentik) and GitHub OAuth browser verification, optional passkey enrollment and user-scoped memory (R4).
  - [x] **R8 — Durable operator history.** Migration 0005 and admin-only `/audit` cover settings saves, access and model changes, retries and manual simulations. SQLite tests cover rollback, restart and stable pagination. Built HTTP smoke verifies admin access and viewer denial, including direct server function calls. Local demo browser checks cover both services. See [operator history](docs/architecture.md#operator-history).
- [ ] **R9 — Optional codebase indexing (evaluate after R5).** Mira-style repository index/dependency graph for large repositories, cached per installation/repo/commit SHA: start with a lightweight file/symbol map and search tool (for example tree-sitter/ctags/ripgrep output and a repo map in the prompt), optionally add embeddings later. Keep source/index data isolated per installation and fresh by head SHA; treat indexed content as untrusted. Do not build it before live review-quality data shows the full checkout + shell search is insufficient; CVE/OSV scans remain out of v1 scope (**F2**).
- [ ] **R10 — Review eligibility policies and maintainer approval gate.** Let admins configure review eligibility (auto-review everyone, trusted authors only, approval-gated untrusted authors, or skip) globally and per repository/installation, separately from execution trust (R7). Unknown authors can receive one neutral, deduplicated PR comment/check state (`action_required`) saying review awaits maintainer approval; authorised maintainers (OWNER/MEMBER/COLLABORATOR or explicit trusted people/teams; not `CONTRIBUTOR` by default) approve via an explicit, audited action — GitHub command/label and a web UI approval button (R8/R3) — never fuzzy free text or emoji reactions as the primary gate. Bind approval to the PR head SHA/author, prevent self-approval, re-gate on new commits unless the author is promoted to trusted, update/remove the pending comment, and add the required `issues: write` permission/tests for PR comments and labels.

## Competitor research and feature roadmap

These IDs match the original comparison of CodeRabbit, Greptile, Macroscope,
Qodo, Cursor Bugbot, GitHub Copilot and Graphite. Links document product
features. They do not establish detection quality or availability on every
plan. Use **R5** to measure quality and **G1** to verify GitHub behavior.
The existing **R1–R10** work stays in scope.

**P0** protects approval decisions. **P1** improves everyday reviews and
agent workflows. **P2** expands analysis and controls costs. **P3** is
longer-term work. Unchecked items are candidates for future releases.

### Approval and operating limits

- [ ] **CR01 · P0 · Approval preview.** Run the same policy on real PRs, record what would have been approved and withhold the approval. Compare predictions with subsequent decisions before enabling automation. [Macroscope](https://docs.macroscope.com/approvability)
- [x] **CR02 · P0 · Independent severity thresholds.** [Approval policy](docs/architecture.md#severity-and-approval-policy) applies to all findings before inline filtering and limits. Admin settings and audit history are implemented. Local tests cover all 64 severity and threshold combinations, contradictory verdicts, legacy saves, overflow and built-web access controls. Real GitHub check and merge behavior remain open under A7/G1. [Macroscope](https://docs.macroscope.com/bug-detection-and-fixes), [Greptile](https://www.greptile.com/docs/code-review/controlling-nitpickiness)
- [x] **CR03 · P0 · Protected paths.** [Protected-path policy](docs/architecture.md#protected-paths-and-human-approval) withholds approval and marks the check `action_required` on matching globs (ownership, CI/workflow and Randbemerkung policy files by default, plus admin patterns in Settings), including rename sources and dotfiles, while the agent review and inline findings still run. Advisory mode cannot bypass it; failing/request-changes findings keep their stronger outcome. Evidence (`protectedMatches`) is persisted (migration 0006), audited in settings history and shown on the run detail page. Unit, service, HTTP and built-web smoke tests pass locally. Real GitHub merge-blocking proof remains under A7/G1; R10 separately decides who can initiate a review. [Macroscope](https://docs.macroscope.com/approvability)
- [ ] **CR04 · P0 · Coverage and evidence.** Report inspected and skipped files, reasons, commands, test outcomes and incomplete work from redacted runner evidence. Distinguish files present in the checkout from files actually inspected. [Macroscope](https://docs.macroscope.com/check-run-agents/configuration)
- [ ] **CR05 · P2 · Review triggers and exclusions.** Extend A11 with branch, label, path, generated-file and size filters, CI prerequisites, authorized pause/resume and manual full or incremental review. Explain each skip. [CodeRabbit](https://docs.coderabbit.ai/guides/commands), [Greptile](https://www.greptile.com/docs/code-review/controlling-nitpickiness)
- [ ] **CR06 · P2 · Spending limits.** Extend D7 with token and cost accounting by model, run, PR and repository. Support run-count caps, monthly budgets and alerts. Never approve after a budget interrupts a review. [Macroscope](https://docs.macroscope.com/spend-limits)

### Review context

- [x] **CR07 · P1 · Requirements verification.** [Requirements verification](docs/architecture.md#requirements-verification) fetches the live PR description plus up to 8 same-repository linked issues (closing keywords and full issue URLs; never cross-repo URLs or raw error bodies) via the repository-scoped review client and passes them to the agent as bounded, untrusted JSON with an explicit prompt-injection warning. The agent returns optional, schema-validated `requirements` items (`verified`/`partial`/`missing`/`question` with evidence); statuses stay informational so findings, thresholds and protected paths remain the merge gate. Persisted in migration 0007 and shown on the run page and in the review body/check summary. Sources that lack `Issues: read` permission or cannot be fetched are surfaced as unavailable, never silently guessed. Core, GitHub mock-HTTP, prompt size/injection, runner round-trip, reviewer and built-web smoke tests pass locally. Jira/Linear remain future work; live GitHub permission behavior remains under G1. [CodeRabbit](https://docs.coderabbit.ai/issues/pr-validation), [Qodo](https://docs.qodo.ai/integrations/ticketing-integrations)
- [x] **CR08 · P1 · Project review standards.** [Project review standards](docs/architecture.md#project-review-standards) loads `.randbemerkung/rules.md` at repository root and subdirectories strictly from the immutable base commit (`baseSha` tree and verified blob SHAs via a temporary single-repo `contents: read` client revoked after reading — never from PR head). Directory scopes apply to changed files (and rename sources) under that prefix. Rule files modified only on head cannot affect policy; `.randbemerkung/**` is also protected by default on new installs. Bounded prompt budgets keep combined instructions <60k chars; applied paths, scopes, blob SHAs and notes are recorded by the backend (never model self-report) in migration 0008 and shown on the run page and review body. Unit, mock-HTTP tree/blob, budget, reviewer, SQLite and built-web smoke tests pass locally; live GitHub API behavior remains under G1. [CodeRabbit](https://docs.coderabbit.ai/knowledge-base/code-guidelines), [Greptile](https://www.greptile.com/docs/code-review/custom-standards)
- [ ] **CR09 · P2 · Cross-repository impact.** Model explicit links between services, SDKs and deployment repositories. Check dependent contracts using separately authorized read-only context and record the revisions used. [Greptile](https://www.greptile.com/docs/code-review/cross-repo-context), [Qodo](https://docs.qodo.ai/code-review/comment-anatomy)
- [ ] **CR10 · P3 · Related changes and PR history.** Retrieve related issues, earlier fixes, discussions and overlapping open work. Cite the history behind a finding. Keep retrieval separate from approved R4 memories. [CodeRabbit](https://docs.coderabbit.ai/pr-reviews/walkthroughs), [Qodo](https://docs.qodo.ai/core-concepts/pr-history)
- [ ] **CR11 · P2 · Threat models.** Record each repository's assets and trust boundaries. Check relevant changes against the model and track outstanding security findings separately from dependency scans. [Greptile](https://www.greptile.com/docs/security-review/overview)

### Analysis and verification

- [ ] **CR12 · P1 · Incremental reviews.** Compare against the last successfully reviewed SHA, recheck outstanding findings and fall back to a full review after ambiguous history or broad changes. Require sufficient coverage for approval. [CodeRabbit](https://docs.coderabbit.ai/guides/code-review-overview), [Qodo](https://docs.qodo.ai/code-review/optimize-review-focus-in-fix-loops)
- [ ] **CR13 · P2 · Adaptive review depth.** Select effort, tools and model from change risk, size and complexity. Record reasons, respect budgets and allow an operator override. [Greptile](https://www.greptile.com/docs/code-review/review-tiers)
- [ ] **CR14 · P2 · Specialist reviewers and a judge.** Evaluate independent correctness, security, architecture, test and requirements reviews. Deduplicate and verify evidence before applying backend policy. Benchmark quality, latency and cost under R5. [Qodo](https://docs.qodo.ai/code-review)
- [ ] **CR15 · P2 · Custom review checks.** Let maintainers define named checks with their own trusted instructions, path filters, tool permissions, model, prerequisites, budget and blocking behavior. Publish separate GitHub checks. [Macroscope](https://docs.macroscope.com/check-run-agents)
- [ ] **CR16 · P1 · CI failure analysis.** Read selected, sanitized job logs for the current SHA, distinguish base failures where possible and link relevant failures to changed lines with suggested repairs. [CodeRabbit](https://docs.coderabbit.ai/pr-reviews/cicd-pipeline-analysis)
- [ ] **CR17 · P2 · Integrated static analysis.** Detect project tooling, run supported compilers, linters and scanners in isolation and consolidate new diagnostics against a base revision. Report unavailable tools. [CodeRabbit](https://docs.coderabbit.ai/tools)
- [ ] **CR18 · P3 · Recorded runtime validation.** Start disposable applications with fixture data, execute repeatable user journeys, and attach redacted evidence. Distinguish test failures from setup blockers and limit artifact retention. Keep this optional environment separate from R6. [Greptile TREX](https://www.greptile.com/docs/trex/custom-flows), [results](https://www.greptile.com/docs/trex/results)

### Agent workflows and feedback

- [ ] **CR19 · P1 · Pre-PR review CLI.** Submit staged, uncommitted or branch diffs against a known base to the isolated runner. Return human or JSON output and associate findings with a later PR. Never execute a review agent on the developer host. [CodeRabbit](https://docs.coderabbit.ai/cli), [Qodo](https://docs.qodo.ai/agentic-toolbox/run-local-code-reviews-with-mcp)
- [ ] **CR20 · P1 · MCP server for coding agents.** Expose scoped review requests, status, unresolved findings, history and fix verification to clients. Keep self-approval and unauthorized dismissal unavailable. R2 covers tools used in the opposite direction. [Greptile](https://www.greptile.com/docs/mcp/overview)
- [ ] **CR21 · P1 · Applicable suggestions.** Offer validated GitHub suggestions, patches, regression tests and an agent handoff for outstanding findings. A separate authorized actor applies changes under B8. [GitHub Copilot](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review), [Cursor](https://cursor.com/bugbot)
- [ ] **CR22 · P1 · Finding outcomes.** Distinguish verified fixes, unverified fixes, false positives, accepted risks, intentional behavior, deferrals, duplicates and obsolete findings. Record actor, reason and commit for R3–R5. [Qodo](https://docs.qodo.ai/code-review/dismiss-a-finding)
- [ ] **CR23 · P2 · Quality analytics.** Track verified fixes, false positives, escaped defects, repeat findings, coverage, latency, resolution time and cost by model, repository and coding agent. Keep positive reactions separate from verified fixes. [Greptile](https://www.greptile.com/docs/account/analytics), [CodeRabbit](https://docs.coderabbit.ai/api/guides/metrics-and-usage)
- [ ] **CR24 · P3 · Suggested rules.** Turn recurring review feedback into candidate rules with supporting examples. Require explicit approval to promote, edit or reject proposals under R4. [Cursor Bugbot](https://cursor.com/changelog/04-08-26), [Qodo](https://docs.qodo.ai/governance/rule-enforcement/rule-miner)

### Review experience and collaboration

- [ ] **CR25 · P3 · PR walkthroughs.** Group related files and show behavior changes, diagrams, migrations, manual tests, release notes and expected review effort. Keep small PRs concise. [CodeRabbit](https://docs.coderabbit.ai/pr-reviews/walkthroughs), [Greptile](https://www.greptile.com/docs/code-review/first-pr-review)
- [ ] **CR26 · P3 · Merge risk.** Explain affected systems, possible damage, complexity and recovery effort separately from correctness and review confidence. Use evidence to guide depth and human escalation. [Qodo](https://docs.qodo.ai/code-review/assess-pull-request-merge-risk)
- [ ] **CR27 · P3 · Reviewer routing.** Suggest labels and reviewers using ownership and history. Allow opt-in assignments and notifications for sensitive areas with explicit permissions. [Graphite](https://graphite.com/docs/automations), [CodeRabbit](https://docs.coderabbit.ai/pr-reviews/walkthroughs)
- [ ] **CR28 · P3 · Stacked PRs.** Show parent and child relationships, isolate the current diff and identify dependent PRs needing a fresh review after parent changes. [Graphite](https://graphite.com/docs/pr-page-overview), [Macroscope](https://docs.macroscope.com/check-run-agents/configuration)
- [ ] **CR29 · P3 · Other Git hosts.** Evaluate additional gateways on demand for GitHub Enterprise Server, GitLab, Bitbucket, Azure DevOps, Gitea or Perforce. Preserve identity, access, review and check semantics. [Greptile](https://www.greptile.com/docs/integrations/code-providers), [CodeRabbit](https://docs.coderabbit.ai/finishing-touches)

### Deferred research

These ideas are recorded for completeness. They do not supersede B8, F1 or
F2 and are outside the implementation queue.

- **CD01** [Automatic fix pushes](https://cursor.com/changelog/02-26-26) would require a separate write-capable actor.
- **CD02** [Generated test commits](https://docs.coderabbit.ai/finishing-touches) can start as suggested tests under CR21.
- **CD03** [Merge conflict resolution](https://docs.coderabbit.ai/finishing-touches) belongs with the implementation agent.
- **CD04** [Issue-to-PR implementation](https://docs.coderabbit.ai/code) remains outside v1.
- **CD05** [Continuous repository security scans](https://docs.coderabbit.ai/security/attack-surface) are separate from reviewing changes.
- **CD06** [Automatically maintained codebase documentation](https://www.greptile.com/knowledge-base) can be reconsidered after R5 and R9.
- **CD07** [Slack reports](https://docs.macroscope.com/slack-subscriptions) remain outside v1.
- **CD08** [Developer rankings](https://docs.macroscope.com/api-reference/endpoint/list-contributor-statistics) have lower priority than measuring review quality.

## Done in this scaffold (reference)

- [x] Monorepo: pnpm workspaces, TypeScript 7.1.2, Biome, Node test runner, CI verify workflow.
- [x] `packages/core`: Zod contracts, trigger policy, diff-line anchoring, ports, tests.
- [x] `packages/db`: Drizzle SQLite schema, migration, `ReviewStore`, settings persistence.
- [x] `packages/github`: Octokit App gateway, scoped review/checkout credentials, webhook signature verification + payload normalization, tests.
- [x] `packages/agent`: review prompt, `HttpAgentRunner` client, stub runner.
- [x] `apps/reviewer`: Hono webhook + dashboard API, default-deny allowlist, dedupe, FIFO recovery queue, fail-closed review service, model catalog, demo mode and seeded runs, tests.
- [x] `apps/web`: TanStack Start + Router + Query + Form + Table v9 + Pacer; overview, reviews, run detail with polling/retry, installations, settings; server-function BFF; Better Auth 1.7 app-level auth (OIDC/GitHub/local admin, allowlists, viewer/admin roles, protected routes/functions, separate auth SQLite DB/migrations, login/sign-out UI).
- [x] Deployment scaffold: `compose.yaml` backend, `compose.web.yaml` frontend (with `web-auth` volume and auth env), Dockerfiles, `.env.example`; both images built and smoke-tested, including web auth startup migrations, restart persistence and production fail-fast.
