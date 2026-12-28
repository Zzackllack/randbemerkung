import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from './schema'

export type AppDatabase = ReturnType<typeof drizzle<typeof schema>>
export type SqliteConnection = InstanceType<typeof Database>

export interface OpenedDatabase {
  db: AppDatabase
  sqlite: SqliteConnection
  close(): void
}

export function resolveMigrationsFolder(override?: string): string {
  const candidates = [
    override,
    process.env.MIGRATIONS_DIR,
    fileURLToPath(new URL('../drizzle', import.meta.url)),
    resolve(process.cwd(), 'packages/db/drizzle'),
    resolve(process.cwd(), '../../packages/db/drizzle'),
    resolve(process.cwd(), 'drizzle'),
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'meta', '_journal.json'))) {
      return candidate
    }
  }

  throw new Error(
    `Could not find Drizzle migrations. Checked: ${candidates.join(', ')}. Set MIGRATIONS_DIR.`,
  )
}

export function openDatabase(
  path: string,
  migrationsFolder?: string,
): OpenedDatabase {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true })
  }
  const sqlite = new Database(path)
  sqlite.pragma('foreign_keys = ON')
  if (path !== ':memory:') {
    sqlite.pragma('journal_mode = WAL')
  }
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: resolveMigrationsFolder(migrationsFolder) })
  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  }
}
