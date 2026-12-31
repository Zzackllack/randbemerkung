import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const branding = sqliteTable('branding', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  badgeColor: text('badge_color').notNull(),
  avatar: text('avatar'),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
})

export type BrandingDiff = Partial<
  Record<
    'name' | 'badgeColor' | 'avatar',
    { from: string | null; to: string | null }
  >
>

export const brandingChanges = sqliteTable('branding_changes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  actorId: text('actor_id').notNull(),
  actorEmail: text('actor_email').notNull(),
  changes: text('changes', { mode: 'json' }).$type<BrandingDiff>().notNull(),
})
