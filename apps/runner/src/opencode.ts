import { type ReviewResult, reviewResultSchema } from '@randbemerkung/core'
import { z } from 'zod'

const eventSchema = z.object({
  type: z.enum([
    'step_start',
    'step_finish',
    'text',
    'tool_use',
    'reasoning',
    'retry',
    'background_wait',
    'error',
  ]),
  sessionID: z.string().min(1),
  part: z
    .object({
      messageID: z.string().min(1),
      text: z.string().optional(),
      reason: z.string().optional(),
    })
    .optional(),
})

function incomplete(): never {
  throw new Error('OpenCode did not finish a review')
}

// OpenCode v2 emits NDJSON. Tool output and earlier steps can contain what
// looks like a valid review. Only parse assistant text from the final stop.
export function parseOpenCodeOutput(output: string): ReviewResult {
  let session: string | undefined
  let message: string | undefined
  let finished = false
  let text = ''
  for (const line of output.trim().split('\n')) {
    const event = eventSchema.parse(JSON.parse(line))
    session ??= event.sessionID
    if (event.sessionID !== session || event.type === 'error') incomplete()
    const { part } = event
    switch (event.type) {
      case 'step_start':
        if (!part || message) incomplete()
        message = part.messageID
        finished = false
        text = ''
        break
      case 'text':
        if (!part || part.messageID !== message || part.text === undefined)
          incomplete()
        text += part.text
        break
      case 'step_finish':
        if (!part || part.messageID !== message || !part.reason) incomplete()
        finished = part.reason === 'stop'
        message = undefined
        break
      case 'retry':
        text = ''
        finished = false
        break
      case 'tool_use':
      case 'background_wait':
        finished = false
        break
      case 'reasoning':
        break
    }
  }
  if (!finished || !text.trim()) incomplete()
  return reviewResultSchema.parse(JSON.parse(text))
}
