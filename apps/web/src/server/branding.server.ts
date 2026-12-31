import { desc, eq } from 'drizzle-orm'
import {
  type Branding,
  brandingSchema,
  DEFAULT_BRANDING,
} from '../lib/branding'
import type { AuthDatabase } from './auth-database'
import type { Actor } from './authz'
import { type BrandingDiff, branding, brandingChanges } from './branding-schema'

export interface BrandingChange {
  id: number
  createdAt: string
  actor: { id: string; email: string }
  changes: BrandingDiff
}

function currentBranding(
  row: typeof branding.$inferSelect | undefined,
): Branding {
  if (!row) return DEFAULT_BRANDING
  return brandingSchema.parse({
    name: row.name,
    badgeColor: row.badgeColor,
    avatar: row.avatar,
  })
}

function safeAvatarLabel(value: string | null) {
  if (value === null) return null
  return value === 'zlb' ? 'ZLB avatar' : 'Custom avatar'
}

function changesBetween(before: Branding, after: Branding) {
  const changes: BrandingChange['changes'] = {}
  if (before.name !== after.name) {
    changes.name = { from: before.name, to: after.name }
  }
  if (before.badgeColor !== after.badgeColor) {
    changes.badgeColor = { from: before.badgeColor, to: after.badgeColor }
  }
  if (before.avatar !== after.avatar) {
    changes.avatar = {
      from: safeAvatarLabel(before.avatar),
      to: safeAvatarLabel(after.avatar),
    }
  }
  return changes
}

export function readBranding(db: AuthDatabase): Branding {
  const row = db.select().from(branding).where(eq(branding.id, 1)).get()
  return currentBranding(row)
}

export function saveBranding(
  db: AuthDatabase,
  input: Branding,
  actor: Actor,
): Branding {
  const next = brandingSchema.parse(input)
  if (actor.role !== 'admin') throw new Error('Admin role required')
  return db.transaction((tx) => {
    const before = currentBranding(
      tx.select().from(branding).where(eq(branding.id, 1)).get(),
    )
    const changes = changesBetween(before, next)
    if (Object.keys(changes).length === 0) return before

    const updatedAt = new Date()
    tx.insert(branding)
      .values({
        id: 1,
        name: next.name,
        badgeColor: next.badgeColor,
        avatar: next.avatar,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: branding.id,
        set: {
          name: next.name,
          badgeColor: next.badgeColor,
          avatar: next.avatar,
          updatedAt,
        },
      })
      .run()
    tx.insert(brandingChanges)
      .values({
        createdAt: updatedAt,
        actorId: actor.id,
        actorEmail: actor.email,
        changes,
      })
      .run()
    return next
  })
}

export function listBrandingChanges(db: AuthDatabase): BrandingChange[] {
  return db
    .select()
    .from(brandingChanges)
    .orderBy(desc(brandingChanges.id))
    .limit(10)
    .all()
    .map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      actor: { id: row.actorId, email: row.actorEmail },
      changes: row.changes,
    }))
}
