# Agent runner

`apps/runner` is the HTTP bridge used by `HttpAgentRunner`. Build it on a
development or CI machine. Run it only in a **dedicated** Sysbox
[agent-container](https://github.com/Zzackllack/agent-container). The reviewer
has no shell access to this machine and needs only the internal URL and a
shared bearer secret.

## Isolation

```mermaid
flowchart LR
  R[Reviewer] -->|NetBird, bearer + installation token| B
  subgraph Sysbox workspace
    B[Bridge] -->|temporary Git helper| G[Fetch exact commits]
    G --> D[Checkout + PR diff]
    B -->|internal Docker daemon| W
    D -->|only bind mount| W[Disposable agent-container worker]
    W -->|OpenCode JSON events| B
  end
  B -->|validated ReviewResult| R
```

1. The bridge validates the request before creating a private random directory
   in `/workspace/.randbemerkung/runs`. Only one review runs at a time.
2. Git initializes an empty repository and fetches both commits from the exact
   GitHub HTTPS URL. The [credential helper](https://git-scm.com/docs/gitcredentials)
   reads the installation token from the fetch environment. Git prompts, global
   config, redirects, templates and recursive submodules are disabled. The
   checkout has no configured remote. The bridge verifies detached HEAD and
   writes `git diff base...head` to `/workspace/change.patch` beside the
   repository. Three dots exclude unrelated changes on the base branch.
3. The workspace's [internal Docker daemon](https://github.com/Zzackllack/agent-container/blob/main/docs/sysbox.md)
   creates a worker from the same cached image. It runs as UID 1000 with a
   read-only root, no capabilities, no privilege escalation and private tmpfs
   home and scratch directories. The sole bind mount is the current run.
   The worker has **no Docker socket**, installation token, bridge secret,
   operator home, SSH agent, GitHub CLI login or personal MCP config.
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
   then removes the checkout on success or failure. A cleanup error also
   fails the request. After a host crash inspect the dedicated inner daemon
   for leftover workers before restoring traffic.

Sysbox shares the host kernel. Use a dedicated machine or VM and restrict
outbound access to trusted model, dependency and documentation endpoints.
Untrusted tests can read the entire checkout and contact any reachable host.
Keep fork reviews off unless the deployment can safely handle this.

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

| Setting                 | Meaning                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `RUNNER_IMAGE`          | Required trusted `agent-container` image. Pin a reviewed digest such as `ghcr.io/zzackllack/agent-container@sha256:…`. |
| `AGENT_RUNNER_TOKEN`    | Required dedicated random bearer secret shared with the reviewer, 16–512 printable non-space ASCII characters.         |
| `RUNNER_BIND_ADDRESS`   | Host loopback by default. Use the private NetBird IP for a remote reviewer.                                            |
| `RUNNER_PORT`           | Published port, default 8791.                                                                                          |
| `RUNNER_MAX_TIMEOUT_MS` | Independent cap of 1,000–3,600,000 ms, default 600,000.                                                                |

```sh
docker compose -f compose.runner.yaml config --quiet
docker compose -f compose.runner.yaml up -d
docker compose -f compose.runner.yaml exec --user agent runner \
  sh -c 'docker pull "$RUNNER_IMAGE"'
```

The first pull must complete before sending a review. Repeat it when changing
the image digest. The worker uses `--pull=never`. Keep the port private and
point the reviewer's `AGENT_RUNNER_URL` at the private base URL. A model
without a provider prefix currently selects `opencode-go/<model>`. Provider
credentials are deliberately absent from the worker. Paid model routing
and live Sysbox validation remain tracked in [TODO.md](../TODO.md).

## HTTP contract

`POST /v1/review-runs` accepts `application/json` up to 128 KiB with
`Authorization: Bearer <AGENT_RUNNER_TOKEN>`. The
[shared input schema](../packages/core/src/agent.ts) specifies UUID run IDs,
model IDs, repository and PR metadata, instructions, installation token,
two full lowercase commit hashes and a millisecond timeout. The bridge uses
the smaller of the requested timeout and its server cap.

Success is a plain [ReviewResult](../packages/core/src/review.ts) with a
verdict, nonempty summary and explicit findings array.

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
  ]
}
```

| Status        | Meaning                                                     |
| ------------- | ----------------------------------------------------------- |
| 400, 413, 415 | Invalid input, oversized body or unsupported media type     |
| 401           | Invalid bearer credential                                   |
| 409           | Duplicate active run ID                                     |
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

On a Linux development container with UID 1000, Docker Engine on
`/var/run/docker.sock` and Compose, run the opt-in integration test.

```sh
pnpm --filter @randbemerkung/runner test:container
```

It renders the Compose project with dummy credentials, builds a networkless
Node **test double** for OpenCode and runs the HTTP client, bridge, Git and
Docker CLI end to end. The fixture checks its mount layout, effective user,
environment, argv, stdin and Git metadata. It tests success, nonzero exit
after valid-looking events and forced timeout. The image tag, workers and
run directories are removed. The production binary has no fixture switch.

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
