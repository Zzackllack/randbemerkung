# Agent runner

`apps/runner` is the HTTP bridge used by `HttpAgentRunner`. Build it on a
development or CI machine. Run it only in a **dedicated** Sysbox
[agent-container](https://github.com/Zzackllack/agent-container). The reviewer
has no shell access to this machine and needs only the internal URL and a
shared bearer secret.

## Isolation

```mermaid
flowchart LR
  R[Reviewer] -->|NetBird, bearer + per-run checkout token| B
  subgraph Sysbox workspace
    B[Bridge] -->|temporary Git helper| G[Fetch exact commits]
    G --> D[Checkout + PR diff]
    B -->|internal Docker daemon| W
    D -->|worktree, protected Git metadata and diff| W[Disposable agent-container worker]
    W -->|temporary bearer| M[Per-run model relay]
    W -->|OpenCode JSON events| B
  end
  M -->|operator API key| P[Configured inference endpoint]
  B -->|validated ReviewResult| R
```

1. The bridge validates the request before creating a private random directory
   in `/workspace/.randbemerkung/runs`. Only one review runs at a time.
2. Git initializes an empty repository and fetches both commits from the exact
   GitHub HTTPS URL. The [credential helper](https://git-scm.com/docs/gitcredentials)
   reads the single-repository `contents: read` checkout token from the fetch
   environment. The reviewer revokes that token after the run or on failure.
   Git prompts, global config, redirects, templates and recursive submodules
   are disabled. The checkout has no configured remote or `FETCH_HEAD` file.
   The bridge verifies detached HEAD and
   writes `git diff base...head` to `/workspace/change.patch` beside the
   repository. Three dots exclude unrelated changes on the base branch.
3. The workspace's [internal Docker daemon](https://github.com/Zzackllack/agent-container/blob/main/docs/sysbox.md)
   creates a worker from the same cached image. It runs as UID 1000 with a
   read-only root, no capabilities, no privilege escalation and private tmpfs
   home and scratch directories. Only files from this run are bind-mounted.
   The worker has **no Docker socket**, checkout token, bridge secret,
   operator home, SSH agent, GitHub CLI login or personal MCP config.
   Each job gets an [internal Docker network](https://docs.docker.com/reference/cli/docker/network/create/#internal).
   The worker has no default route to the internet. Services bound to the
   bridge gateway can still be reachable. Keep this workspace dedicated.
   Docker-dependent tests inside that worker require a separate isolation
   design. Never mount either Docker socket for a PR.
4. The bridge invokes the image's native OpenCode binary via
   [`run --format json --model`](https://opencode.ai/docs/cli/). It sends the
   prompt on stdin. The checkout is already at `/workspace/repo`. Project
   configuration, inherited Claude instructions and automatic updates are
   disabled. Treat repository instructions as untrusted data. Review scope
   excludes pushing fixes.
5. The process must exit successfully. Only text from a completed final
   assistant step with reason `stop` can be a result. The bridge rejects
   malformed JSON, unrecognized events, multiple sessions, partial output,
   error events and transcripts over 16 MiB. Tool output never supplies a
   verdict. See the [OpenCode v2.6.6 renderer](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/cli/src/run/noninteractive.ts).
6. A deadline, client disconnect or shutdown cancels subprocess groups.
   The bridge force-removes the worker with an independent cleanup deadline,
   closes its inference relay, drops the network and removes the checkout on
   success or failure. A cleanup error also
   fails the request. After a host crash inspect the dedicated inner daemon
   for leftover workers before restoring traffic.

Sysbox shares the host kernel. Use a dedicated machine or VM and restrict
outbound access to trusted model, dependency and documentation endpoints.
Untrusted tests can read the entire checkout and contact any reachable host.
Keep fork reviews off unless the deployment can safely handle this.

## Review-only policy

The PR author applies fixes. The agent can propose them in findings. A request
to enable pushing or a review result with a commit instruction in an extra
field fails validation. The reviewer publishes reviews and checks with a
separate App grant. Neither grant allows writing repository contents.

After checkout, the bridge passes only the run ID, model and instructions
from the request to the worker launcher. Docker mounts three paths.

| Worker path               | Access     | Purpose                                                    |
| ------------------------- | ---------- | ---------------------------------------------------------- |
| `/workspace/repo`         | Read/write | Disposable working tree for builds and tests               |
| `/workspace/repo/.git`    | Read-only  | Protect the detached HEAD, index, config, refs and objects |
| `/workspace/change.patch` | Read-only  | Preserve the original merge-base diff throughout the run   |

Git can inspect local history and status. The worker disables transports by
default with an empty `GIT_ALLOW_PROTOCOL` and avoids optional index writes
with `GIT_OPTIONAL_LOCKS=0`. OpenCode also denies direct commit and push
commands. Shell code can override environment settings and change working
files, so these command rules only prevent mistakes. The worker has no GitHub
credentials. The bridge discards the working tree and never publishes files
from it.

## Deployment

The [runner Compose project](../compose.runner.yaml) starts neither T3 nor
its dashboard. It uses the upstream Sysbox entrypoint and a project-specific
`runner-docker` cache volume. No personal home or worktree is mounted. Allow
space for a second copy of the agent-container image inside the daemon.
The workspace tmpfs is capped at 4 GiB. Each worker is limited to 4 GiB,
two CPUs and 512 processes.

Build the portable Node 24+ module and transfer it and the Compose file to
the runtime host, preserving their paths.

```sh
pnpm install --frozen-lockfile
pnpm --filter @randbemerkung/runner build
```

On a host with `sysbox-runc` registered, inject these variables through the
runtime secret store. Never supply the reviewer's full environment.

| Setting                  | Meaning                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `RUNNER_IMAGE`           | Required trusted `agent-container` image. Pin a reviewed digest such as `ghcr.io/zzackllack/agent-container@sha256:…`. |
| `AGENT_RUNNER_TOKEN`     | Required dedicated random bearer secret shared with the reviewer, 16–512 printable non-space ASCII characters.         |
| `RUNNER_MODEL_PROVIDER`  | `bridge` (default), `opencode-go` or `openai`. See [model routing](#model-routing).                                    |
| `RUNNER_MODEL_BASE_URL`  | Required for `bridge` and `openai`, including the API version path. Omit for direct Go.                                |
| `RUNNER_MODEL_API_KEY`   | Dedicated upstream bearer credential. Required and distinct from `AGENT_RUNNER_TOKEN`.                                 |
| `RUNNER_MODEL_ALLOWED`   | Optional comma-separated model allowlist. Includes any enabled fallbacks.                                              |
| `RUNNER_MODEL_FALLBACKS` | Up to five comma-separated IDs in priority order. Empty by default.                                                    |
| `RUNNER_BIND_ADDRESS`    | Host loopback by default. Use the private NetBird IP for a remote reviewer.                                            |
| `RUNNER_PORT`            | Published port, default 8791.                                                                                          |
| `RUNNER_MAX_TIMEOUT_MS`  | Independent cap of 1,000–3,600,000 ms, default 600,000.                                                                |

```sh
docker compose -f compose.runner.yaml config --quiet
docker compose -f compose.runner.yaml up -d
docker compose -f compose.runner.yaml exec --user agent runner \
  sh -c 'docker pull "$RUNNER_IMAGE"'
```

The first pull must complete before sending a review. Repeat it when changing
the image digest. The worker uses `--pull=never`. Keep the port private and
point the reviewer's `AGENT_RUNNER_URL` at the private base URL.

## Model routing

Use one provider per runner. The operator sets its endpoint and credential
outside the review request. Configure only models that support streaming
Chat Completions, tools, a 32,768-token context and 8,192 output tokens.
No automatic provider discovery or cross-provider failover occurs.

| Provider      | Endpoint and key                                                                                                                                                                               | Model sent upstream                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `bridge`      | Existing [opencode-openai-bridge](https://github.com/Zzackllack/opencode-openai-bridge) base URL such as `http://bridge:8787/v1` and its `BRIDGE_API_KEY`. Configure the Go key on that proxy. | Keeps the `go-` prefix, e.g. `go-kimi-k3`. Other proxy namespaces are refused. |
| `opencode-go` | [OpenCode Go](https://opencode.ai/docs/console/go/) BYOK, using the [OpenAI endpoint](https://opencode.ai/docs/console/harnesses/#base-urls) at `https://opencode.ai/inference/go/openai/v1`.  | Sends `kimi-k3` for either `go-kimi-k3` or `kimi-k3`.                          |
| `openai`      | Operator-supplied OpenAI-compatible base URL, such as `https://models.example.org/v1`, and API key.                                                                                            | Unchanged, including namespaced IDs like `org/model:tag`.                      |

The relay appends `/chat/completions` and disables redirects. Both Go paths
use the review UUID for `x-opencode-session`. Use HTTPS or an encrypted
private link. Keep request and response logging off at the proxy, since
inference includes repository contents. Configure rate and spending limits
there too. A command in the worker can use the current review's temporary
token while the job runs.

OpenCode receives [a custom provider](https://github.com/anomalyco/opencode/blob/v2.6.6/services/site/src/docs/content/providers.mdx)
named `review/selected`. Its temporary bearer only opens that job's relay on
the internal gateway. The relay accepts `POST /v1/chat/completions` for
`selected`, limits incoming bodies to 16 MiB, replaces the model and
authorization, and streams the response. The upstream key never enters the
worker. The bridge rejects a review that did not use this route.

An upstream **HTTP 429** advances to the next configured model for the same
request. Duplicate IDs are skipped. Subsequent requests stay on the new
model. Exhaustion stops the worker and returns 429, even if the CLI would
normally retry. Other upstream errors stop the job. The relay never replays
a started response or retries invalid review JSON. Successful runs retain
both the requested and last confirmed route, so manual retry starts with
the original model.

The dashboard picker is independent. On the reviewer set
`MODEL_CATALOG_URL` to the complete `/v1/models` URL and, if required,
`MODEL_CATALOG_API_KEY`. Set `MODEL_CATALOG_PREFIX=go-` for the proxy's Go
namespace. For a strict shortlist, omit catalog discovery and mirror
`RUNNER_MODEL_ALLOWED` in `AVAILABLE_MODELS` and choose a matching
`DEFAULT_MODEL`. Only the runner enforces the allowlist.

## HTTP contract

`POST /v1/review-runs` accepts `application/json` up to 128 KiB with
`Authorization: Bearer <AGENT_RUNNER_TOKEN>`. The
[shared input schema](../packages/core/src/agent.ts) specifies UUID run IDs,
model IDs, repository and PR metadata, instructions, per-run checkout token,
two full lowercase commit hashes and a millisecond timeout. The bridge uses
the smaller of the requested timeout and its server cap.

Success is a plain [ReviewResult](../packages/core/src/review.ts) with a
verdict, nonempty summary and explicit findings array. It may also carry an
optional `requirements` array (see
[requirements verification](architecture.md#requirements-verification)).
The `X-Review-Model` response header carries the selected model ID separately.

```json
{
  "verdict": "request_changes",
  "summary": "The new path accepts expired sessions.",
  "findings": [
    {
      "path": "src/session.ts",
      "line": 12,
      "startLine": 9,
      "side": "RIGHT",
      "severity": "major",
      "title": "Check expiry before loading the user",
      "body": "Reject an expired session here before returning its user."
    }
  ],
  "requirements": [
    {
      "requirement": "Reject expired sessions before loading the user",
      "source": "PR description",
      "status": "missing",
      "evidence": "src/session.ts:12 calls loadUser before checking exp."
    }
  ]
}
```

Upgrade the reviewer before deploying a runner build that emits
`requirements`; reviewers upgraded first ignore nothing and accept both
omitted and populated arrays.

| Status        | Meaning                                                     |
| ------------- | ----------------------------------------------------------- |
| 400, 413, 415 | Invalid input, oversized body or unsupported media type     |
| 401           | Invalid bearer credential                                   |
| 409           | Duplicate active run ID                                     |
| 429           | All configured models returned 429                          |
| 503           | Another review is active or the bridge is closing           |
| 502, 504      | Checkout, execution or result failure, or deadline exceeded |

The reviewer rejects redirects, oversized responses and invalid results.
Errors never include the HTTP body or the agent transcript. The reviewer
attempts a failure check on any error.

## Local verification

`pnpm --filter @randbemerkung/runner test` includes a loopback smart-HTTP
server backed by `git http-backend`. A divergent fixture proves that the
credential helper works, that the exact head is checked out, that the diff
excludes base-only changes and that a rejected token stops before execution.

Run the opt-in integration test on Linux as UID 1000 or on Docker Desktop
for Mac. It needs a local daemon on `/var/run/docker.sock`, the Docker CLI
and Compose.

```sh
pnpm --filter @randbemerkung/runner test:container
```

It renders the Compose project with dummy credentials, builds a networkless
Node **test double** for OpenCode and runs the HTTP client, bridge, Git and
Docker CLI end to end. The fixture checks its mount layout, effective user,
environment, argv, stdin and Git metadata. It writes a build artifact and
checks that writes to Git metadata and the diff fail with `EROFS`. It tests
success, nonzero exit after valid-looking events and forced timeout. The
image tag, workers and run directories are removed. The production binary
has no fixture switch.

### Pinned CLI smoke test

This optional test uses the real OpenCode 2.6.6 executable solely inside a
disposable `agent-container` worker. Pull the same immutable image used in
[the test](../apps/runner/test/opencode.test.ts). Allow about 4.5 GB for
the uncompressed image on the local daemon.

```sh
docker pull ghcr.io/zzackllack/agent-container@sha256:2fd41af1cc97ed0c805a2461866d2a202299a697826ab2617d80dda965003f1d
pnpm --filter @randbemerkung/runner test:opencode
```

A simulated model sends 429, then a streaming tool call to read the fixture
Git head and diff. The test only returns a review after seeing the correct
head and patch. A second case exhausts the route and checks the 429,
checkout, container and network cleanup. No external model request, personal
repository or provider credential is involved.

### Proof still needed on the Sysbox host

1. Confirm `docker info --format '{{json .Runtimes}}'` includes `sysbox-runc`.
   Use the pinned image and a fresh Compose project. Inspect only the runtime
   and mount names, avoiding any dump of container environment variables.

   ```sh
   runner_id=$(docker compose -f compose.runner.yaml ps -q runner)
   docker inspect --format '{{.HostConfig.Runtime}} {{range .Mounts}}{{.Name}} {{.Destination}} {{end}}' "$runner_id"
   docker compose -f compose.runner.yaml exec --user agent runner docker info --format '{{.ServerVersion}}'
   ```

2. Confirm the outer runtime is Sysbox, the Docker cache belongs to this
   project and there is no shared user home, personal workspace or host
   socket. Confirm that only the private reviewer can reach port 8791.
3. Exercise a disposable allowlisted repository with a repository-scoped
   App token and dedicated model route. During a run, inspect inner worker
   mount **destinations** and user. Verify the only checkout is for this PR,
   credentials are absent and both success and cancellation clean up. Record
   the image digest, runtime versions and redacted results in the tracker.

The local Docker fixture ran under `runc`. It demonstrates the worker
contract only. A deployment on Sysbox and a real GitHub review remain open.
