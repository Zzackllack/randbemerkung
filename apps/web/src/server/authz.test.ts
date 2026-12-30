import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateAccess } from './authz'
import { baseTestConfig } from './test-helpers'

const config = baseTestConfig({
  adminEmails: ['boss@example.test'],
  allowedEmails: ['boss@example.test', 'viewer@example.test'],
  allowedDomains: ['staff.example.test'],
  allowedGitHubLogins: ['allowed-dev'],
})

describe('evaluateAccess', () => {
  it('grants explicit admins the admin role and allowed users viewer', () => {
    assert.deepEqual(
      evaluateAccess(
        { email: 'BOSS@example.test', emailVerified: true },
        config,
      ),
      { allowed: true, role: 'admin' },
    )
    assert.deepEqual(
      evaluateAccess(
        { email: 'viewer@example.test', emailVerified: true },
        config,
      ),
      { allowed: true, role: 'viewer' },
    )
    assert.deepEqual(
      evaluateAccess(
        { email: 'person@staff.example.test', emailVerified: true },
        config,
      ),
      { allowed: true, role: 'viewer' },
    )
    assert.deepEqual(
      evaluateAccess(
        {
          email: 'someone@else.test',
          emailVerified: true,
          githubLogin: 'Allowed-Dev',
        },
        config,
      ),
      { allowed: true, role: 'viewer' },
    )
  })

  it('denies unlisted and unverified identities', () => {
    assert.deepEqual(
      evaluateAccess(
        { email: 'other@example.test', emailVerified: true },
        config,
      ),
      { allowed: false, reason: 'not_allowed' },
    )
    assert.deepEqual(
      evaluateAccess(
        { email: 'viewer@example.test', emailVerified: false },
        config,
      ),
      { allowed: false, reason: 'email_unverified' },
    )
    assert.deepEqual(
      evaluateAccess(
        {
          email: 'someone@else.test',
          emailVerified: true,
          githubLogin: 'not-listed',
        },
        config,
      ),
      { allowed: false, reason: 'not_allowed' },
    )
  })

  it('fails closed on malformed provider emails with extra @ segments', () => {
    assert.deepEqual(
      evaluateAccess(
        {
          email: 'user@staff.example.test@evil.example',
          emailVerified: true,
        },
        config,
      ),
      { allowed: false, reason: 'not_allowed' },
    )
  })

  it('downgrades admin to viewer when removed from admin list but still allowed', () => {
    const withoutAdmin = baseTestConfig({
      adminEmails: [],
      allowedEmails: ['boss@example.test'],
    })
    assert.deepEqual(
      evaluateAccess(
        { email: 'boss@example.test', emailVerified: true },
        withoutAdmin,
      ),
      { allowed: true, role: 'viewer' },
    )
  })
})
