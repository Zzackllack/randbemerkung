import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentRunInput } from '@randbemerkung/core'
import type { Command } from './command'

// Git invokes this fixed helper with "get", "store" or "erase". Only "get"
// returns anything. The token exists solely in the fetch process environment.
const credentialHelper = `!f() { if test "$1" = get; then printf '%s\\n' username=x-access-token "password=$GIT_INSTALLATION_TOKEN"; fi; }; f`

export async function checkout(
  input: AgentRunInput,
  workspace: string,
  signal: AbortSignal,
  command: Command,
): Promise<void> {
  const { baseSha, headSha } = input.pullRequest
  const cwd = join(workspace, 'repo')
  await mkdir(cwd, { mode: 0o700 })
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: workspace,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https',
  }
  const git = (args: string[], extra: Record<string, string> = {}) =>
    command('/usr/bin/git', args, { cwd, signal, env: { ...env, ...extra } })

  // A selective clone without an origin remote. Fetch history for the merge
  // base, including when the base branch advanced after the PR branched off.
  await git(['init', '--quiet', '--template='])
  await git(
    [
      '-c',
      'http.followRedirects=false',
      '-c',
      `credential.helper=${credentialHelper}`,
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      '--no-auto-maintenance',
      input.repository.cloneUrl,
      baseSha,
      headSha,
    ],
    { GIT_INSTALLATION_TOKEN: input.installationToken },
  )
  await git(['checkout', '--detach', '--quiet', headSha])
  if ((await git(['rev-parse', 'HEAD'])).trim() !== headSha) {
    throw new Error('Checkout did not match the requested commit')
  }
  await git([
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--output=../change.patch',
    `${baseSha}...${headSha}`,
    '--',
  ])
}
