import { z } from 'zod'

// Bearer credentials belong in a header. Query strings and embedded
// credentials can otherwise end up in request logs and redirects.
export const serviceUrlSchema = z.string().refine((value) => {
  if (
    !/^https?:\/\//i.test(value) ||
    /[?#\s\\]/.test(value) ||
    !URL.canParse(value)
  )
    return false
  const url = new URL(value)
  return !url.username && !url.password
})

export class BodyLimitError extends Error {
  constructor() {
    super('Body size limit exceeded')
  }
}

// Count actual bytes after decompression, including chunked responses where
// Content-Length is missing or describes a much smaller compressed payload.
export async function readBoundedText(
  source: Pick<Response, 'body'>,
  maxBytes: number,
) {
  const reader = source.body?.getReader()
  if (!reader) throw new Error('Empty HTTP body')
  const chunks: Uint8Array[] = []
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done)
      return new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.concat(chunks),
      )
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new BodyLimitError()
    }
    chunks.push(value)
  }
}
