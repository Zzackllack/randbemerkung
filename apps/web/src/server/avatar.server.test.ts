import assert from 'node:assert/strict'
import { it } from 'node:test'
import { PNG } from 'pngjs'
import {
  AVATAR_SIZE,
  avatarSource,
  badgeInk,
  brandingInputSchema,
  DEFAULT_BRANDING,
  PNG_PREFIX,
  ZLB_BRANDING,
} from '../lib/branding'
import { publicBranding, resolveAvatar } from './avatar.server'

it('accepts names and hex colors without allowing markup, style values or remote URLs', () => {
  const valid = brandingInputSchema.parse({
    ...DEFAULT_BRANDING,
    name: '  Équipe & Co  ',
    badgeColor: '#FFE123',
  })
  assert.equal(valid.name, 'Équipe & Co')
  assert.equal(valid.badgeColor, '#ffe123')
  for (const invalid of [
    { name: ' ' },
    { name: 'A'.repeat(41) },
    { name: '<img>' },
    { name: 'A\nB' },
    { badgeColor: '#ff00' },
    { badgeColor: 'url(https://example.test)' },
    { avatar: 'https://example.test/logo' },
    { avatar: 'data:image/svg+xml,<svg/>' },
    { avatar: { existing: '//example.test' } },
    { avatar: { rgba: 'AA==' } },
    { actor: 'admin' },
  ])
    assert.equal(
      brandingInputSchema.safeParse({ ...DEFAULT_BRANDING, ...invalid })
        .success,
      false,
    )
})

it('generates contrasting monograms and the preset without a remote image', () => {
  assert.equal(badgeInk('#ffcc00'), '#000000')
  assert.equal(badgeInk('#24486e'), '#ffffff')
  assert.match(decodeURIComponent(avatarSource(DEFAULT_BRANDING)), />R<\/text>/)
  assert.match(decodeURIComponent(avatarSource(ZLB_BRANDING)), /<path /)
  assert.deepEqual(publicBranding(ZLB_BRANDING), ZLB_BRANDING)
})

it('encodes only a fixed-size raster and exposes only the current PNG by version', () => {
  const pixels = Buffer.alloc(AVATAR_SIZE * AVATAR_SIZE * 4, 240)
  const { avatar } = brandingInputSchema.parse({
    ...DEFAULT_BRANDING,
    avatar: { rgba: pixels.toString('base64') },
  })
  const data = resolveAvatar(avatar, DEFAULT_BRANDING)
  assert.ok(data)
  assert.ok(data.startsWith(PNG_PREFIX))
  const decoded = PNG.sync.read(
    Buffer.from(data.slice(PNG_PREFIX.length), 'base64'),
  )
  assert.equal(decoded.width, AVATAR_SIZE)
  assert.equal(decoded.height, AVATAR_SIZE)
  assert.deepEqual(decoded.data, pixels)
  const stored = { ...DEFAULT_BRANDING, avatar: data }
  const existing = publicBranding(stored).avatar
  assert.ok(existing && /^\/api\/avatar\?v=[a-f0-9]{64}$/.test(existing))
  assert.equal(resolveAvatar({ existing }, stored), data)
  assert.throws(() => resolveAvatar({ existing }, DEFAULT_BRANDING), /changed/)
  // Base64 strings with identical character counts can differ in decoded size.
  assert.throws(
    () =>
      resolveAvatar(
        { rgba: Buffer.alloc(pixels.length + 1).toString('base64') },
        stored,
      ),
    /dimensions/,
  )
})
