import { AVATAR_SIZE, avatarSource, type Branding } from './branding'

function canvas(size: number) {
  const element = document.createElement('canvas')
  element.width = element.height = size
  const context = element.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare an avatar.')
  return context
}

export async function cropAvatar(file: File) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw new Error('Choose a PNG, JPEG or WebP up to 5 MB.')
  const bitmap = await createImageBitmap(file)
  try {
    const ctx = canvas(AVATAR_SIZE)
    const side = Math.min(bitmap.width, bitmap.height)
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE,
    )
    const pixels = ctx.getImageData(0, 0, AVATAR_SIZE, AVATAR_SIZE).data
    let bytes = ''
    for (let i = 0; i < pixels.length; i += 8192) {
      bytes += String.fromCharCode(...pixels.subarray(i, i + 8192))
    }
    return { preview: ctx.canvas.toDataURL(), rgba: btoa(bytes) }
  } finally {
    bitmap.close()
  }
}

export async function downloadAvatar(brand: Branding) {
  const image = new Image()
  image.src = avatarSource(brand)
  await image.decode()
  const ctx = canvas(512)
  ctx.drawImage(image, 0, 0, 512, 512)
  const link = document.createElement('a')
  link.download = `${brand.name}-avatar.png`
  link.href = ctx.canvas.toDataURL()
  link.click()
}
