import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { getWebAuth } = await import('@/server/auth')
        return getWebAuth().auth.handler(request)
      },
      POST: async ({ request }) => {
        const { getWebAuth } = await import('@/server/auth')
        return getWebAuth().auth.handler(request)
      },
    },
  },
})
