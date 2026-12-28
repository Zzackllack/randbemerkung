import { modelIdSchema } from '@randbemerkung/core'
import { z } from 'zod'
import { endpoint, providers, validateRoute } from './route'

const modelList = z
  .string()
  .default('')
  .transform((value) =>
    value.trim() ? value.split(',').map((id) => id.trim()) : [],
  )
  .pipe(z.array(modelIdSchema))

// Deliberately no env-file loader. The Sysbox workspace receives only the
// runner's environment, never the reviewer's .env or a developer's home.
const environment = z.object({
  WORKSPACE_DOCKER_ENABLED: z.literal('true'),
  RUNNER_IMAGE: z
    .string()
    .regex(
      /^(?:[a-z0-9][a-z0-9./:_-]*\/)?agent-container(?::[a-zA-Z0-9_.-]+|@sha256:[0-9a-f]{64})$/,
    ),
  RUNNER_MODEL_PROVIDER: providers.default('bridge'),
  RUNNER_MODEL_BASE_URL: z.string().default(''),
  RUNNER_MODEL_API_KEY: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
  RUNNER_MODEL_ALLOWED: modelList,
  RUNNER_MODEL_FALLBACKS: modelList.refine((ids) => ids.length <= 5),
  RUNNER_HOST: z.string().min(1).default('127.0.0.1'),
  RUNNER_PORT: z.coerce.number().int().min(1).max(65535).default(8791),
  RUNNER_MAX_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3_600_000)
    .default(600_000),
  AGENT_RUNNER_TOKEN: z
    .string()
    .min(16)
    .max(512)
    .regex(/^[!-~]+$/),
})

export function loadRunnerConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env)
  if (!parsed.success) {
    // Zod issues may include input values. Only report variable names.
    const keys = parsed.error.issues.map((issue) => issue.path[0]).join(', ')
    throw new Error(`Invalid runner configuration (${keys})`)
  }
  const values = parsed.data
  const route = {
    provider: values.RUNNER_MODEL_PROVIDER,
    apiKey: values.RUNNER_MODEL_API_KEY,
    baseUrl: endpoint(
      values.RUNNER_MODEL_PROVIDER,
      values.RUNNER_MODEL_BASE_URL,
    ),
    allowed: values.RUNNER_MODEL_ALLOWED,
    fallbacks: values.RUNNER_MODEL_FALLBACKS,
  }
  if (route.apiKey === values.AGENT_RUNNER_TOKEN)
    throw new Error(
      'Invalid runner configuration (use separate model and runner secrets)',
    )
  try {
    validateRoute(route)
  } catch {
    throw new Error(
      'Invalid runner configuration (RUNNER_MODEL_ALLOWED, RUNNER_MODEL_FALLBACKS)',
    )
  }
  return {
    route,
    token: values.AGENT_RUNNER_TOKEN,
    host: values.RUNNER_HOST,
    port: values.RUNNER_PORT,
    image: values.RUNNER_IMAGE,
    maxTimeoutMs: values.RUNNER_MAX_TIMEOUT_MS,
  }
}

export type RunnerConfig = ReturnType<typeof loadRunnerConfig>
