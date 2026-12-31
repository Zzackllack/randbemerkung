import { z } from 'zod'

export const AVATAR_SIZE = 256
export const PNG_PREFIX = 'data:image/png;base64,'
const pixelBytes = AVATAR_SIZE * AVATAR_SIZE * 4
const identity = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._&+-]*$/u),
  badgeColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .toLowerCase(),
})

const builtIn = z.literal('zlb').nullable()
export const brandingSchema = identity.extend({
  avatar: z.union([builtIn, z.string().startsWith(PNG_PREFIX).max(400_000)]),
})
export type Branding = z.infer<typeof brandingSchema>

// A custom avatar is sent as a fixed-size RGBA raster. The server never
// decodes an uploaded file or fetches a user-supplied image URL.
export const brandingInputSchema = identity.extend({
  avatar: z.union([
    builtIn,
    z.strictObject({ rgba: z.base64().length(4 * Math.ceil(pixelBytes / 3)) }),
    z.strictObject({
      existing: z.string().regex(/^\/api\/avatar\?v=[a-f0-9]{64}$/),
    }),
  ]),
})
export type BrandingInput = z.infer<typeof brandingInputSchema>

export const DEFAULT_BRANDING: Branding = {
  name: 'Randbemerkung',
  badgeColor: '#a8442b',
  avatar: null,
}
export const ZLB_BRANDING: Branding = {
  name: 'ZLB-Review',
  badgeColor: '#24486e',
  avatar: 'zlb',
}

// Choose the more legible of black and white by relative luminance.
export function badgeInk(color: string) {
  const linear = (start: number) => {
    const s = Number.parseInt(color.slice(start, start + 2), 16) / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
  return luminance > 0.179 ? '#000000' : '#ffffff'
}

export function avatarSource({ name, badgeColor, avatar }: Branding) {
  if (avatar && avatar !== 'zlb') return avatar
  const initial = Array.from(name)[0]?.toUpperCase() ?? 'R'
  const mark =
    avatar === 'zlb'
      ? '<path d="M16 15h32v7L27 40h21v8H33l-9 7v-7h-8v-7l21-18H16z"/><circle cx="45" cy="31" r="3"/>'
      : `<text x="32" y="46" font-family="sans-serif" font-weight="bold" font-size="38" text-anchor="middle">${initial}</text>`
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64" fill="${badgeInk(badgeColor)}"><rect width="64" height="64" rx="14" fill="${badgeColor}"/>${mark}</svg>`)}`
}
