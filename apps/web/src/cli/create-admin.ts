import { createInterface } from 'node:readline/promises'
import { createWebAuth } from '../server/auth'
import {
  AuthConfigError,
  loadAuthConfig,
  type WebAuthConfig,
} from '../server/auth-config'
import { createLocalAdminForAuth } from '../server/local-admin'

interface CliArgs {
  email?: string
  name?: string
  passwordStdin: boolean
  help: boolean
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { passwordStdin: false, help: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') args.help = true
    else if (arg === '--password-stdin') args.passwordStdin = true
    else if (arg === '--email') {
      args.email = argv[++index]
      if (!args.email) throw new Error('--email requires a value')
    } else if (arg === '--name') {
      args.name = argv[++index]
      if (!args.name) throw new Error('--name requires a value')
    } else if (arg?.startsWith('--email=')) args.email = arg.slice(8)
    else if (arg?.startsWith('--name=')) args.name = arg.slice(7)
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return args
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '')
}

async function promptLine(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Pass --email and --password-stdin in non-interactive mode')
  }
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    return await rl.question(question)
  } finally {
    rl.close()
  }
}

async function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Use --password-stdin when stdin is not a terminal')
  }
  const input = process.stdin
  const output = process.stdout
  output.write(question)
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw
    input.setRawMode(true)
    input.resume()
    input.setEncoding('utf8')

    const cleanup = () => {
      input.off('data', onData)
      input.setRawMode(wasRaw)
      input.pause()
    }

    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') {
          cleanup()
          output.write('\n')
          resolve(value)
          return
        }
        if (character === '\u0003') {
          cleanup()
          output.write('\n')
          reject(new Error('Aborted'))
          return
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (character >= ' ') value += character
      }
    }
    let value = ''
    input.on('data', onData)
  })
}

function printHelp(): void {
  console.log(`Usage: pnpm --filter @randbemerkung/web auth:create-admin [options]

Creates a verified local admin credential account in the web auth database.
The email must be listed in AUTH_ADMIN_EMAILS and AUTH_LOCAL_ADMIN_ENABLED=true.

Options:
  --email <address>   Admin email (prompted when omitted)
  --name <name>       Display name (defaults to the email local part)
  --password-stdin    Read the password from stdin instead of prompting
  -h, --help          Show this help`)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }

  let config: WebAuthConfig
  try {
    config = loadAuthConfig()
  } catch (error) {
    if (error instanceof AuthConfigError) {
      console.error(`Auth configuration error: ${error.message}`)
      process.exitCode = 1
      return
    }
    throw error
  }

  const email = (args.email ?? (await promptLine('Admin email: '))).trim()
  if (!email) throw new Error('An email address is required')
  const password = args.passwordStdin
    ? await readStdin()
    : await promptHidden('Password (hidden, min 12 characters): ')

  const webAuth = createWebAuth(config)
  try {
    const created = await createLocalAdminForAuth(webAuth, {
      email,
      password,
      name: args.name,
    })
    console.log(`Created local admin ${created.email} (${created.id}).`)
  } finally {
    webAuth.close()
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Could not create local admin: ${message}`)
  process.exitCode = 1
})
