import { createFileRoute } from '@tanstack/react-router'
import { PNG_PREFIX } from '@/lib/branding'

export const Route = createFileRoute('/api/avatar')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { getWebAuth } = await import('@/server/auth')
        const { readBranding } = await import('@/server/branding.server')
        const { publicBranding } = await import('@/server/avatar.server')
        const brand = readBranding(getWebAuth().db)
        const { pathname, search } = new URL(request.url)
        const headers = {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        }
        if (
          !brand.avatar?.startsWith(PNG_PREFIX) ||
          pathname + search !== publicBranding(brand).avatar
        ) {
          return new Response(null, { status: 404, headers })
        }
        return new Response(
          Buffer.from(brand.avatar.slice(PNG_PREFIX.length), 'base64'),
          {
            headers: { ...headers, 'Content-Type': 'image/png' },
          },
        )
      },
    },
  },
})
