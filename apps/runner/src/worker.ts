import { randomUUID } from 'node:crypto'
import type { AgentRunInput, ReviewResult } from '@randbemerkung/core'
import type { Command } from './command'
import { parseOpenCodeOutput } from './opencode'

const DOCKER = '/usr/bin/docker'
const dockerEnv = {
  PATH: '/usr/bin:/bin',
  DOCKER_HOST: 'unix:///var/run/docker.sock',
  DOCKER_CONFIG: '/run/randbemerkung/no-credentials',
}

export async function runWorker(
  input: AgentRunInput,
  workspace: string,
  image: string,
  signal: AbortSignal,
  command: Command,
): Promise<ReviewResult> {
  const name = `review-${randomUUID()}`
  const options = { cwd: '/', env: dockerEnv, signal }
  const model = input.model.includes('/')
    ? input.model
    : `opencode-go/${input.model}`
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
    '--mount',
    `type=bind,src=${workspace},dst=/workspace`,
    '--workdir',
    '/workspace/repo',
    '--env',
    'OPENCODE_DISABLE_PROJECT_CONFIG=true',
    '--env',
    'OPENCODE_DISABLE_CLAUDE_CODE=true',
    '--env',
    'OPENCODE_DISABLE_AUTOUPDATE=true',
    '--env',
    'GIT_TERMINAL_PROMPT=0',
    '--entrypoint',
    '/opt/opencode/opencode',
    image,
    'run',
    '--format',
    'json',
    '--model',
    model,
  ]
  try {
    await command(DOCKER, create, options)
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
