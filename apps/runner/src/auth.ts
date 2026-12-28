import { timingSafeEqual } from 'node:crypto'

export function authenticated(
  header: string | undefined,
  expected: Buffer,
): boolean {
  const token = Buffer.from(/^Bearer (\S+)$/i.exec(header ?? '')?.[1] ?? '')
  return token.length === expected.length && timingSafeEqual(token, expected)
}
