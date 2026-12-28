import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { type Command, runCommand } from '../src/command'
import { input } from '../src/fixtures'

const env = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

// A real smart-HTTP Git server. All requests stay on loopback and require the
// fixture's disposable credential. Serve only upload-pack for this repository.
async function serveRepository(t: TestContext, root: string) {
  const credential = Buffer.from(
    `x-access-token:${input.installationToken}`,
  ).toString('base64')
  let authenticated = 0
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (
      !['/widgets.git/info/refs', '/widgets.git/git-upload-pack'].includes(
        url.pathname,
      ) ||
      (url.search && url.search !== '?service=git-upload-pack')
    ) {
      res.writeHead(404).end()
      return
    }
    if (req.headers.authorization !== `Basic ${credential}`) {
      res
        .writeHead(401, { 'WWW-Authenticate': 'Basic realm="runner-fixture"' })
        .end()
      return
    }
    authenticated++
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const response = execFileSync('/usr/bin/git', ['http-backend'], {
      input: body,
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        REQUEST_METHOD: req.method,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'],
        CONTENT_LENGTH: String(body.length),
        HTTP_GIT_PROTOCOL: req.headers['git-protocol']?.toString(),
      },
    })
    const boundary = response.indexOf('\r\n\r\n')
    assert.ok(boundary > 0)
    const header = response.subarray(0, boundary).toString()
    const contentType = /^Content-Type: (.+)$/im.exec(header)?.[1]?.trim()
    assert.ok(contentType)
    res
      .writeHead(200, { 'content-type': contentType })
      .end(response.subarray(boundary + 4))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return {
    url: `http://127.0.0.1:${addr.port}/widgets.git`,
    authenticated: () => authenticated,
  }
}

export async function makeRepository(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'review-repository-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  await mkdir(source)
  const git = (...args: string[]) =>
    execFileSync(
      '/usr/bin/git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      { cwd: source, env, encoding: 'utf8' },
    ).trim()

  git('init', '--initial-branch=main', '--template=')
  await writeFile(join(source, 'session.ts'), 'old code\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  git('switch', '--quiet', '--create', 'feature')
  await writeFile(join(source, 'session.ts'), 'new code\n')
  git('commit', '--quiet', '-am', 'Feature commit')
  const headSha = git('rev-parse', 'HEAD')
  git('switch', '--quiet', 'main')
  await writeFile(join(source, 'base-only.ts'), 'unrelated base change\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Main moves forward')
  const baseSha = git('rev-parse', 'HEAD')
  git('clone', '--quiet', '--bare', source, join(root, 'widgets.git'))

  const remote = await serveRepository(t, root)
  // Transport substitution exists only here. Production has no local fetch
  // option or URL override, even when running the container smoke test.
  const command: Command = (file, args, options) => {
    if (file !== '/usr/bin/git' || !args.includes('fetch'))
      return runCommand(file, args, options)
    assert.ok(args.includes(input.repository.cloneUrl))
    assert.equal(options.env.GIT_ALLOW_PROTOCOL, 'https')
    return runCommand(
      file,
      args.map((arg) => (arg === input.repository.cloneUrl ? remote.url : arg)),
      {
        ...options,
        env: { ...options.env, GIT_ALLOW_PROTOCOL: 'http' },
      },
    )
  }
  return {
    request: {
      ...input,
      pullRequest: { ...input.pullRequest, headSha, baseSha },
    },
    command,
    remote,
    runs: join(root, 'runs'),
  }
}
