import type { CheckRunInput } from '@randbemerkung/core'
import type { Octokit } from 'octokit'

export async function publishCheck(
  client: Octokit,
  repository: { owner: string; repo: string },
  input: CheckRunInput,
): Promise<{ id: number }> {
  const request = {
    ...repository,
    name: input.name,
    external_id: input.externalId,
    status: input.status,
    ...(input.status === 'completed' ? { conclusion: input.conclusion } : {}),
    output: {
      title: input.title.slice(0, 200),
      summary: input.summary.slice(0, 60_000),
    },
  }

  async function write() {
    if (input.checkRunId !== null) {
      try {
        return await client.rest.checks.update({
          ...request,
          check_run_id: input.checkRunId,
        })
      } catch (error) {
        // Only a missing check can be replaced. A timeout or validation
        // failure is not proof that the original check no longer exists.
        if (
          !error ||
          typeof error !== 'object' ||
          !('status' in error) ||
          error.status !== 404
        )
          throw error
      }
    }
    return client.rest.checks.create({ ...request, head_sha: input.headSha })
  }

  const { data } = await write()
  const id = Number(data.id)
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    data.name !== input.name ||
    data.head_sha !== input.headSha ||
    data.status !== input.status ||
    (input.status === 'completed' && data.conclusion !== input.conclusion)
  ) {
    throw new Error('GitHub did not confirm the requested check state')
  }
  return { id }
}
