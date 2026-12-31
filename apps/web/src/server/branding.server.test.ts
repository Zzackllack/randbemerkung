import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { Branding } from '../lib/branding'
import { openAuthDatabase } from './auth-database'
import type { Actor } from './authz'
import {
  listBrandingChanges,
  readBranding,
  saveBranding,
} from './branding.server'
import { brandingChanges } from './branding-schema'

const actor: Actor = {
  id: 'admin-1',
  email: 'admin@example.test',
  name: 'Admin',
  role: 'admin',
}

const custom: Branding = {
  name: 'ZLB-Review',
  badgeColor: '#20579a',
  avatar: 'zlb',
}

it('persists identity and keeps an actor-attributed, PNG-free audit trail', (t) => {
  const opened = openAuthDatabase(':memory:')
  t.after(() => opened.close())

  assert.deepEqual(readBranding(opened.db), {
    name: 'Randbemerkung',
    badgeColor: '#a8442b',
    avatar: null,
  })
  assert.deepEqual(saveBranding(opened.db, custom, actor), custom)
  assert.deepEqual(readBranding(opened.db), custom)
  assert.deepEqual(listBrandingChanges(opened.db)[0]?.actor, {
    id: actor.id,
    email: actor.email,
  })

  const withPng = {
    ...custom,
    avatar: `data:image/png;base64,${'a'.repeat(2048)}`,
  }
  saveBranding(opened.db, withPng, actor)
  saveBranding(opened.db, withPng, actor)
  const changes = listBrandingChanges(opened.db)
  assert.equal(changes.length, 2, 'identical saves do not create audit rows')
  assert.deepEqual(changes[0]?.changes.avatar, {
    from: 'ZLB avatar',
    to: 'Custom avatar',
  })
  assert.doesNotMatch(JSON.stringify(changes), /data:image|aaaa/)
})

it('rolls back identity changes when the append-only audit insert fails', (t) => {
  const opened = openAuthDatabase(':memory:')
  t.after(() => opened.close())
  saveBranding(opened.db, custom, actor)
  opened.sqlite.exec(
    "CREATE TRIGGER reject_branding_audit BEFORE INSERT ON branding_changes BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END",
  )
  assert.throws(() =>
    saveBranding(opened.db, { ...custom, badgeColor: '#327224' }, actor),
  )
  assert.deepEqual(readBranding(opened.db), custom)
  assert.equal(listBrandingChanges(opened.db).length, 1)
})

it('orders and limits changes and rejects viewer writes', (t) => {
  const opened = openAuthDatabase(':memory:')
  t.after(() => opened.close())
  const viewer = { ...actor, id: 'viewer', role: 'viewer' as const }
  assert.throws(
    () => saveBranding(opened.db, custom, viewer),
    /Admin role required/,
  )

  for (let index = 0; index < 12; index += 1) {
    saveBranding(opened.db, { ...custom, name: `Brand ${index}` }, actor)
  }
  const changes = listBrandingChanges(opened.db)
  assert.equal(changes.length, 10)
  assert.deepEqual(
    changes.map(({ id }) => id),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
  )
  assert.equal(opened.db.select().from(brandingChanges).all().length, 12)
})
