/**
 * Only allow same-origin relative paths. Rejects protocol-relative URLs,
 * backslashes, control characters, encoded separators and the login route.
 */
export function sanitizeRedirectPath(input: unknown): string {
  if (typeof input !== 'string') return '/'
  const value = input.trim()
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return '/'
  }
  let parsed: URL
  try {
    parsed = new URL(value, 'http://randbemerkung.local')
  } catch {
    return '/'
  }
  if (parsed.origin !== 'http://randbemerkung.local') return '/'
  if (
    parsed.pathname.startsWith('//') ||
    /%(?:2f|5c)/i.test(parsed.pathname) ||
    hasControlCharacter(parsed.pathname)
  ) {
    return '/'
  }
  if (parsed.pathname.replace(/\/+$/, '') === '/login') return '/'
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
