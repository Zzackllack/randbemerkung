import { createServerFn } from '@tanstack/react-start'

export const getAuthState = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { getRequest } = await import('@tanstack/react-start/server')
    const { resolveAuthState } = await import('./auth-session')
    return resolveAuthState(getRequest().headers)
  },
)

export const getLoginConfiguration = createServerFn({
  method: 'GET',
}).handler(async () => {
  const { getLoginOptions } = await import('./auth-session')
  return getLoginOptions()
})
