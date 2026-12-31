import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { it } from 'node:test'
import { z } from 'zod'
import { config } from '../src/fixtures'

// Render with an isolated env. Never print an operator's interpolated Compose
// configuration in a failed assertion or an integration log.
it('keeps the dedicated Sysbox service off public ports and personal volumes', () => {
  const text = execFileSync(
    process.env.FIXTURE_DOCKER ?? '/usr/bin/docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '-f',
      '../../compose.runner.yaml',
      'config',
      '--format',
      'json',
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        DOCKER_CONFIG: process.env.DOCKER_CONFIG,
        AGENT_RUNNER_TOKEN: config.token,
        RUNNER_IMAGE: 'agent-container:test',
        RUNNER_MODEL_BASE_URL: 'http://proxy.invalid/v1',
        RUNNER_MODEL_API_KEY: 'test-upstream-secret',
      },
    },
  )
  const compose = z
    .object({
      services: z.strictObject({
        runner: z.object({
          runtime: z.literal('sysbox-runc'),
          image: z.literal('agent-container:test'),
          volumes: z
            .array(
              z.object({
                type: z.literal('volume'),
                source: z.literal('runner-docker'),
                target: z.literal('/var/lib/docker'),
              }),
            )
            .length(1),
          configs: z
            .array(
              z.object({
                source: z.literal('bridge'),
                target: z.literal('/opt/randbemerkung/index.mjs'),
              }),
            )
            .length(1),
          ports: z
            .array(
              z.object({
                host_ip: z.literal('127.0.0.1'),
                target: z.literal(8791),
              }),
            )
            .length(1),
          tmpfs: z.array(z.string().startsWith('/workspace:')).length(1),
          environment: z.record(z.string(), z.string()),
          privileged: z.literal(false).optional(),
        }),
      }),
      volumes: z.strictObject({
        'runner-docker': z.object({
          name: z.literal('randbemerkung-runner_runner-docker'),
        }),
      }),
    })
    .parse(JSON.parse(text))
  assert.deepEqual(Object.keys(compose.services.runner.environment).sort(), [
    'AGENT_RUNNER_TOKEN',
    'RUNNER_HOST',
    'RUNNER_IMAGE',
    'RUNNER_MAX_TIMEOUT_MS',
    'RUNNER_MODEL_ALLOWED',
    'RUNNER_MODEL_API_KEY',
    'RUNNER_MODEL_BASE_URL',
    'RUNNER_MODEL_FALLBACKS',
    'RUNNER_MODEL_PROVIDER',
    'WORKSPACE_DOCKER_ENABLED',
  ])
})
