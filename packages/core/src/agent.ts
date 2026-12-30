import { z } from 'zod'

const commit = z.string().regex(/^[0-9a-f]{40}$/)
export const repositoryFullNameSchema = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*\/(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/)

export const modelIdSchema = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/#-]*$/)

// This is a credential-bearing fetch. Never accept a caller-selected host,
// redirect target, local path, credential, port or second repository.
export const agentRunInputSchema = z.strictObject({
  runId: z.uuid(),
  model: modelIdSchema,
  repository: z
    .strictObject({
      fullName: repositoryFullNameSchema,
      cloneUrl: z.string(),
    })
    .refine(
      ({ fullName, cloneUrl }) =>
        cloneUrl === `https://github.com/${fullName}.git`,
    ),
  pullRequest: z.strictObject({
    number: z.number().int().positive(),
    title: z.string().max(1024),
    author: z.string().min(1).max(256),
    baseSha: commit,
    headSha: commit,
  }),
  installationToken: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
  instructions: z.string().trim().min(1).max(64_000),
  timeoutMs: z.number().int().min(1000).max(3_600_000),
})

export type AgentRunInput = z.infer<typeof agentRunInputSchema>
