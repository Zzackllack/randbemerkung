import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { sanitizeRedirectPath } from './redirect'

describe('sanitizeRedirectPath', () => {
  it('allows same-origin relative paths with query and hash', () => {
    assert.equal(sanitizeRedirectPath('/runs/abc?x=1#f'), '/runs/abc?x=1#f')
    assert.equal(sanitizeRedirectPath(' /settings '), '/settings')
  })

  it('rejects open redirects, normalized protocol-relative paths, control characters and login loops', () => {
    for (const input of [
      'https://evil.example',
      '//evil.example/path',
      '/\\evil.example',
      '/..//evil.example',
      '/.//evil.example',
      '/a/..//evil.example',
      '/%2e//evil.example',
      '/%2e%2e//evil.example',
      '/%2f%2fevil.example',
      '/%5cevil.example',
      '/runs\nLocation: x',
      '/login',
      '/login/',
      '/login/.',
      '/login?redirect=//evil',
      'javascript:alert(1)',
      undefined,
      123,
      '',
    ]) {
      assert.equal(sanitizeRedirectPath(input), '/')
    }
  })
})
