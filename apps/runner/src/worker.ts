import { randomUUID } from 'node:crypto'
import type { ReviewResult } from '@randbemerkung/core'
import { DOCKER, dockerEnv } from './docker'
import type { Job } from './execution'
import { parseOpenCodeOutput } from './opencode'

export interface Connection {
  network: string
  baseUrl: string
  token: string
}

// Local inspection should work without refreshing the read-only index.
// The bridge alone fetches commits, before these defaults take effect.
export const workerGitEnv = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: '',
}

// OpenCode v2 provider config, injected into an empty home on every run.
// Never interpolate repository or PR metadata into executable settings.
function openCodeConfig(baseURL: string) {
  return JSON.stringify({
    model: 'review/selected',
    snapshots: false,
    providers: {
      review: {
        name: 'Review',
        env: ['REVIEW_MODEL_TOKEN'],
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL },
        models: {
          selected: {
            name: 'Review',
            capabilities: { tools: true, input: ['text'], output: ['text'] },
            limit: { context: 32768, output: 8192 },
          },
        },
      },
    },
    permissions: [
      { action: 'shell', resource: '*', effect: 'allow' },
      { action: 'shell', resource: 'git commit', effect: 'deny' },
      { action: 'shell', resource: 'git commit *', effect: 'deny' },
      { action: 'shell', resource: 'git push', effect: 'deny' },
      { action: 'shell', resource: 'git push *', effect: 'deny' },
      {
        action: 'external_directory',
        resource: '/workspace/change.patch',
        effect: 'allow',
      },
      { action: 'edit', resource: '*', effect: 'deny' },
    ],
  })
}

export async function runWorker(
  { input, workspace, command, signal }: Job,
  image: string,
  connection: Connection,
): Promise<ReviewResult> {
  const name = `review-${randomUUID()}`
  const options = { cwd: '/', env: dockerEnv, signal }
  // The socket belongs to the dedicated Sysbox workspace. Never mount it,
  // the bridge's environment or an operator home inside a review worker.
  const create = [
    'create',
    '--pull=never',
    '--interactive',
    '--init',
    '--name',
    name,
    '--log-driver=none',
    '--network',
    connection.network,
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--read-only',
    '--pids-limit=512',
    '--memory=4g',
    '--cpus=2',
    '--tmpfs',
    '/home/agent:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700,size=512m',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,mode=1777,size=512m',
    // Builds may write beside sources. Protect the checkout's refs, index,
    // hooks and config independently of shell or model permission rules.
    '--mount',
    `type=bind,src=${workspace}/repo,dst=/workspace/repo`,
    '--mount',
    `type=bind,src=${workspace}/repo/.git,dst=/workspace/repo/.git,readonly`,
    '--mount',
    `type=bind,src=${workspace}/change.patch,dst=/workspace/change.patch,readonly`,
    '--workdir',
    '/workspace/repo',
    '--env',
    'OPENCODE_DISABLE_PROJECT_CONFIG=true',
    '--env',
    'OPENCODE_DISABLE_CLAUDE_CODE=true',
    '--env',
    'OPENCODE_DISABLE_AUTOUPDATE=true',
    '--env',
    'OPENCODE_DISABLE_MODELS_FETCH=true',
    '--env',
    'OPENCODE_DISABLE_FREE_MODELS=true',
    '--env',
    'OPENCODE_CONFIG_CONTENT',
    '--env',
    'REVIEW_MODEL_TOKEN',
    ...Object.entries(workerGitEnv).flatMap(([key, value]) => [
      '--env',
      `${key}=${value}`,
    ]),
    '--entrypoint',
    '/opt/opencode/opencode',
    image,
    'run',
    '--format',
    'json',
    '--model',
    'review/selected',
  ]
  try {
    await command(DOCKER, create, {
      ...options,
      env: {
        ...dockerEnv,
        OPENCODE_CONFIG_CONTENT: openCodeConfig(connection.baseUrl),
        REVIEW_MODEL_TOKEN: connection.token,
      },
    })
    const output = await command(
      DOCKER,
      ['start', '--attach', '--interactive', name],
      {
        ...options,
        stdin: `${input.instructions}\n\nThe checked-out repository is /workspace/repo. The PR diff is /workspace/change.patch. Inspect it before deciding.\n`,
        maxOutputBytes: 16 * 1024 * 1024,
      },
    )
    return parseOpenCodeOutput(output)
  } finally {
    // Killing the attached Docker CLI alone does not stop the container.
    // Cleanup gets its own deadline, even after client disconnect or timeout.
    await command(DOCKER, ['rm', '--force', '--volumes', name], {
      ...options,
      signal: AbortSignal.timeout(10_000),
    })
  }
}
