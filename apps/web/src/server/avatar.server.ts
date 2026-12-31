import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import {
  AVATAR_SIZE,
  type Branding,
  type BrandingInput,
  PNG_PREFIX,
} from '../lib/branding'

export function publicBranding(brand: Branding): Branding {
  if (!brand.avatar?.startsWith(PNG_PREFIX)) return brand
  const version = createHash('sha256').update(brand.avatar).digest('hex')
  return { ...brand, avatar: `/api/avatar?v=${version}` }
}

export function resolveAvatar(
  input: BrandingInput['avatar'],
  current: Branding,
) {
  if (input === null || input === 'zlb') return input
  if ('existing' in input) {
    if (input.existing !== publicBranding(current).avatar)
      throw new Error(
        'The saved avatar changed. Reload the page and try again.',
      )
    return current.avatar
  }
  const pixels = Buffer.from(input.rgba, 'base64')
  if (pixels.length !== AVATAR_SIZE * AVATAR_SIZE * 4)
    throw new Error('Invalid avatar dimensions.')
  const png = new PNG({ width: AVATAR_SIZE, height: AVATAR_SIZE })
  png.data = pixels
  return PNG_PREFIX + PNG.sync.write(png).toString('base64')
}
