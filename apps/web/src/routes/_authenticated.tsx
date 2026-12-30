import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/app-shell'
import { ActorProvider } from '@/components/auth-context'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: ({ context, location }) => {
    if (context.authState.status !== 'authenticated') {
      throw redirect({
        to: '/login',
        search: {
          redirect: location.href,
          error:
            context.authState.status === 'denied' ? 'access_denied' : undefined,
        },
      })
    }
    return { actor: context.authState.actor }
  },
  component: AuthenticatedLayout,
})

function AuthenticatedLayout() {
  const { actor } = Route.useRouteContext()
  return (
    <ActorProvider actor={actor}>
      <AppShell actor={actor}>
        <Outlet />
      </AppShell>
    </ActorProvider>
  )
}
