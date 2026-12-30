import { createContext, type ReactNode, useContext } from 'react'
import type { Actor } from '@/server/authz'

const ActorContext = createContext<Actor | null>(null)

export function ActorProvider({
  actor,
  children,
}: {
  actor: Actor
  children: ReactNode
}) {
  return <ActorContext.Provider value={actor}>{children}</ActorContext.Provider>
}

export function useActor(): Actor {
  const actor = useContext(ActorContext)
  if (!actor) {
    throw new Error('useActor must be used inside an authenticated layout')
  }
  return actor
}
