import { spawn } from 'node:child_process'

export interface CommandOptions {
  cwd: string
  env: Record<string, string>
  signal: AbortSignal
  stdin?: string
  maxOutputBytes?: number
}

export type Command = (
  file: string,
  args: string[],
  options: CommandOptions,
) => Promise<string>

// Use an explicit environment and no shell. A failed command must never put
// its stdout, stderr, arguments or environment into an HTTP error or a log.
export const runCommand: Command = async (file, args, options) => {
  const { signal, cwd, env, stdin, maxOutputBytes = 64 * 1024 } = options
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let failed = false
    const chunks: Buffer[] = []
    let size = 0

    const stop = () => {
      failed = true
      // Git can have a separate remote helper. Terminate the whole process
      // group, then wait for close before removing its working directory.
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      if (failed) return
      size += chunk.length
      if (size > maxOutputBytes) return stop()
      chunks.push(chunk)
    })
    child.on('error', () => {
      failed = true
    })
    child.stdout.on('error', stop)
    child.stdin.on('error', stop)
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (failed || code !== 0 || signal.aborted) {
        reject(new Error('Runner subprocess failed'))
        return
      }
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    child.stdin.end(stdin)
  })
}
