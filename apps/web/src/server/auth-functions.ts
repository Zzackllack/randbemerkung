import { createServerFn } from '@tanstack/react-start'

export const getAuthState = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { getRequest, setResponseHeader } = await import(
      '@tanstack/react-start/server'
    )
    setResponseHeader('Cache-Control', 'private, no-store')
    const { resolveAuthState } = await import('./auth-session')
    return resolveAuthState(getRequest().headers)
  },
)

export const getLoginConfiguration = createServerFn({
  method: 'GET',
}).handler(async () => {
  const { setResponseHeader } = await import('@tanstack/react-start/server')
  setResponseHeader('Cache-Control', 'private, no-store')
  const { getLoginOptions } = await import('./auth-session')
  return getLoginOptions()
})
