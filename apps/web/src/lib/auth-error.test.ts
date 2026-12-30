import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { redirectToLoginOnAuthError } from './auth-error'

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window')
})

function installWindow(pathname: string, search = '', hash = '') {
  const assigned: string[] = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        pathname,
        search,
        hash,
        assign(url: string) {
          assigned.push(url)
        },
      },
    },
  })
  return assigned
}

describe('redirectToLoginOnAuthError', () => {
  it('redirects expired sessions to /login preserving the current location', () => {
    const assigned = installWindow('/runs', '?status=queued')
    assert.equal(
      redirectToLoginOnAuthError(new Response('unauthorized', { status: 401 })),
      true,
    )
    assert.deepEqual(assigned, ['/login?redirect=%2Fruns%3Fstatus%3Dqueued'])
  })

  it('redirects forbidden sessions when enabled and marks allowlist denial', () => {
    const assigned = installWindow('/settings')
    assert.equal(
      redirectToLoginOnAuthError(new Response('forbidden', { status: 403 }), {
        handleForbidden: true,
      }),
      true,
    )
    assert.deepEqual(assigned, [
      '/login?redirect=%2Fsettings&error=allowlist_denied',
    ])
  })

  it('ignores non-auth errors, mutations 403 and login-page redirects', () => {
    const assigned = installWindow('/runs')
    assert.equal(
      redirectToLoginOnAuthError(new Response('forbidden', { status: 403 })),
      false,
    )
    assert.equal(redirectToLoginOnAuthError(new Error('network')), false)
    assert.equal(
      redirectToLoginOnAuthError(new Response('bad', { status: 400 })),
      false,
    )
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: {
          pathname: '/login',
          search: '',
          hash: '',
          assign(url: string) {
            assigned.push(url)
          },
        },
      },
    })
    assert.equal(
      redirectToLoginOnAuthError(new Response('unauthorized', { status: 401 })),
      false,
    )
    assert.equal(assigned.length, 0)
  })
})
