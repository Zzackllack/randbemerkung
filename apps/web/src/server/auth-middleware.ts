import { createMiddleware } from '@tanstack/react-start'
import type { WebAuth } from './auth'
import type { AuthRole } from './auth-config'
import type { AuthorizationResult } from './auth-session'

export interface AuthMiddlewareDeps {
  getHeaders?: () => Headers
  authorize?: (
    headers: Headers,
    requiredRole: AuthRole,
  ) => Promise<AuthorizationResult>
  setNoStoreHeader?: () => void | Promise<void>
}

export function createRequireRoleMiddleware(
  requiredRole: AuthRole,
  deps: AuthMiddlewareDeps = {},
) {
  return createMiddleware({ type: 'function' }).server(async ({ next }) => {
    const setNoStoreHeader =
      deps.setNoStoreHeader ??
      (async () => {
        const { setResponseHeader } = await import(
          '@tanstack/react-start/server'
        )
        setResponseHeader('Cache-Control', 'private, no-store')
      })
    await setNoStoreHeader()
    const headers = deps.getHeaders
      ? deps.getHeaders()
      : (await import('@tanstack/react-start/server')).getRequest().headers
    const authorize =
      deps.authorize ??
      (async (requestHeaders: Headers, role: AuthRole) => {
        const { authorizeRequest } = await import('./auth-session')
        return authorizeRequest(requestHeaders, role)
      })
    const result = await authorize(headers, requiredRole)
    if (!result.ok) {
      throw Response.json({ error: result.error }, { status: result.status })
    }
    return next({ context: { actor: result.actor } })
  })
}

export const requireUser = createRequireRoleMiddleware('viewer')
export const requireAdmin = createRequireRoleMiddleware('admin')

export type { AuthRole, WebAuth }
