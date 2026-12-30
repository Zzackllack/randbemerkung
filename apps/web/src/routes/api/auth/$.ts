import { createFileRoute } from '@tanstack/react-router'

async function handleAuthRequest(request: Request): Promise<Response> {
  const { getWebAuth } = await import('@/server/auth')
  const response = await getWebAuth().auth.handler(request)
  if (response.headers.has('cache-control')) return response
  const headers = new Headers(response.headers)
  const setCookies = response.headers.getSetCookie?.() ?? []
  headers.delete('set-cookie')
  for (const cookie of setCookies) headers.append('set-cookie', cookie)
  headers.set('cache-control', 'private, no-store')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      GET: ({ request }) => handleAuthRequest(request),
      POST: ({ request }) => handleAuthRequest(request),
    },
  },
})
