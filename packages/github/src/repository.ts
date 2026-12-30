import { repositoryFullNameSchema } from '@randbemerkung/core'

export function splitRepository(fullName: string) {
  const valid = repositoryFullNameSchema.safeParse(fullName)
  if (!valid.success) throw new Error('Invalid GitHub repository name')
  const slash = fullName.indexOf('/')
  return { owner: fullName.slice(0, slash), repo: fullName.slice(slash + 1) }
}
