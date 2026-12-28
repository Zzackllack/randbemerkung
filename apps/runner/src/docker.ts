import { randomUUID } from 'node:crypto'
import { isIPv4 } from 'node:net'
import type { Job } from './execution'

export const DOCKER = '/usr/bin/docker'
export const dockerEnv = {
  PATH: '/usr/bin:/bin',
  DOCKER_HOST: 'unix:///var/run/docker.sock',
  DOCKER_CONFIG: '/run/randbemerkung/no-credentials',
}

// The bridge runs in the same network namespace as its internal daemon.
// An internal network gives the worker a route to this gateway and no
// default route to the Internet or other private networks.
export async function withNetwork<T>(
  { command, signal }: Job,
  run: (name: string, gateway: string) => Promise<T>,
) {
  const name = `review-${randomUUID()}`
  const options = { cwd: '/', env: dockerEnv, signal }
  try {
    await command(DOCKER, ['network', 'create', '--internal', name], options)
    const gateway = (
      await command(
        DOCKER,
        [
          'network',
          'inspect',
          '--format',
          '{{(index .IPAM.Config 0).Gateway}}',
          name,
        ],
        options,
      )
    ).trim()
    if (!isIPv4(gateway) || gateway === '0.0.0.0')
      throw new Error('Invalid internal Docker gateway')
    signal.throwIfAborted()
    return await run(name, gateway)
  } finally {
    await command(DOCKER, ['network', 'rm', name], {
      ...options,
      signal: AbortSignal.timeout(10_000),
    })
  }
}
