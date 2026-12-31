import {
  AUDIT_PAGE_SIZE,
  type AuditAction,
  type AuditContext,
  type AuditPage,
  type AuditQuery,
  auditActionSchema,
  auditActorSchema,
  auditPageSchema,
} from '@randbemerkung/core'
import { desc, lt } from 'drizzle-orm'
import type { AppDatabase } from './database'
import { auditEvents } from './schema'

// Called inside the mutation's synchronous transaction. Strip incidental
// fields (e.g. session metadata) before anything reaches the JSON columns.
export function recordAudit(
  tx: Pick<AppDatabase, 'insert'>,
  createdAt: string,
  { actor }: AuditContext,
  action: AuditAction,
) {
  tx.insert(auditEvents)
    .values({
      createdAt,
      actor: actor ? auditActorSchema.parse(actor) : null,
      action: auditActionSchema.parse(action),
    })
    .run()
}

export function readAuditPage(
  db: AppDatabase,
  { before }: AuditQuery,
): AuditPage {
  // IDs keep paging stable across simultaneous writes and clock adjustments.
  const events = db
    .select()
    .from(auditEvents)
    .where(before === undefined ? undefined : lt(auditEvents.id, before))
    .orderBy(desc(auditEvents.id))
    .limit(AUDIT_PAGE_SIZE + 1)
    .all()
  const more = events.length > AUDIT_PAGE_SIZE
  if (more) events.pop()
  return auditPageSchema.parse({
    events,
    nextBefore: more ? events.at(-1)?.id : null,
  })
}
