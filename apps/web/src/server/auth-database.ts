import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { authSchema } from './auth-schema'

export type AuthDatabase = ReturnType<typeof drizzle<typeof authSchema>>
export type AuthSqliteConnection = InstanceType<typeof Database>

export interface OpenedAuthDatabase {
  db: AuthDatabase
  sqlite: AuthSqliteConnection
  close(): void
}

export function resolveAuthMigrationsFolder(override?: string): string {
  const candidates = [
    override,
    process.env.AUTH_MIGRATIONS_DIR,
    fileURLToPath(new URL('../../drizzle', import.meta.url)),
    resolve(process.cwd(), 'apps/web/drizzle'),
    resolve(process.cwd(), 'drizzle'),
    resolve(process.cwd(), '/app/migrations'),
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'meta', '_journal.json'))) {
      return candidate
    }
  }

  throw new Error(
    `Could not find web auth Drizzle migrations. Checked: ${candidates.join(', ')}. Set AUTH_MIGRATIONS_DIR.`,
  )
}

export function openAuthDatabase(
  path: string,
  migrationsFolder?: string,
): OpenedAuthDatabase {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true })
  }
  const sqlite = new Database(path)
  sqlite.pragma('foreign_keys = ON')
  if (path !== ':memory:') {
    sqlite.pragma('journal_mode = WAL')
  }
  const db = drizzle(sqlite, { schema: authSchema })
  migrate(db, {
    migrationsFolder: resolveAuthMigrationsFolder(migrationsFolder),
  })
  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  }
}
