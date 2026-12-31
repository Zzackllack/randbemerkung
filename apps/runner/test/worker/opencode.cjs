#!/usr/bin/env node
// Test double only. No provider, Git credentials, project scripts or live agent.
const assert = require('node:assert/strict')
const {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} = require('node:fs')

async function main() {
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  assert.match(prompt, /Review the complete diff/)
  assert.match(prompt, /\/workspace\/change.patch/)
  assert.deepEqual(process.argv.slice(2), [
    'run',
    '--format',
    'json',
    '--model',
    'review/selected',
  ])
  assert.equal(process.cwd(), '/workspace/repo')
  assert.equal(process.getuid(), 1000)
  assert.equal(process.env.OPENCODE_DISABLE_PROJECT_CONFIG, 'true')
  assert.equal(process.env.GIT_ALLOW_PROTOCOL, '')
  assert.equal(process.env.GIT_OPTIONAL_LOCKS, '0')
  assert.equal(process.env.GIT_CONFIG_GLOBAL, '/dev/null')
  assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1')
  assert.equal(existsSync('/var/run/docker.sock'), false)
  assert.equal(existsSync('/opt/randbemerkung/index.mjs'), false)
  assert.deepEqual(readdirSync('/home/agent'), [])
  assert.deepEqual(readdirSync('/workspace').sort(), ['change.patch', 'repo'])
  assert.throws(() => writeFileSync('/etc/runner-probe', 'fail'))
  writeFileSync('/home/agent/test', 'private')
  writeFileSync('/tmp/test', 'private')
  // Probe the actual mounts with the same UID that can write build output.
  // Opening existing files for append avoids changing them if isolation regresses.
  writeFileSync('test-file', 'allowed')
  for (const path of [
    '.git/HEAD',
    '.git/config',
    '.git/index',
    '.git/refs/heads/probe',
    '../change.patch',
  ]) {
    assert.throws(() => writeFileSync(path, '', { flag: 'a' }), {
      code: 'EROFS',
    })
  }
  assert.equal(existsSync('.git/FETCH_HEAD'), false)
  assert.doesNotMatch(readFileSync('.git/config', 'utf8'), /credential|remote/i)
  assert.equal(readFileSync('session.ts', 'utf8'), 'new code\n')
  assert.equal(existsSync('base-only.ts'), false)
  const diff = readFileSync('../change.patch', 'utf8')
  assert.match(diff, /\+new code/)
  assert.doesNotMatch(diff, /base-only/)
  const exposed = [
    JSON.stringify(process.env),
    JSON.stringify(process.argv),
    prompt,
    readFileSync('/proc/1/environ', 'utf8'),
    readFileSync('.git/config', 'utf8'),
  ]
  assert.doesNotMatch(
    exposed.join(' '),
    /test-installation-token|test-runner-bearer-token|ghp_fake_personal/,
  )
  if (prompt.includes('simulate-timeout')) {
    setInterval(() => {}, 1000)
    return
  }
  const emit = (type, fields) =>
    console.log(
      JSON.stringify({
        type,
        sessionID: 'test',
        part: { messageID: 'final', ...fields },
      }),
    )
  emit('step_start')
  emit('text', {
    text: JSON.stringify({
      verdict: 'comment',
      summary: 'Fixture checkout and isolation passed.',
      findings: [],
    }),
  })
  emit('step_finish', { reason: 'stop' })
  if (prompt.includes('simulate-failure')) process.exitCode = 1
}
main().catch(() => {
  process.exitCode = 1
})
