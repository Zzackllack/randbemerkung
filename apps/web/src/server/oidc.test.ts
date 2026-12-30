import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { after, before, describe, it } from 'node:test'
import { createWebAuth, type WebAuth } from './auth'
import type { WebAuthConfig } from './auth-config'
import { resolveAuthState } from './auth-session'
import { baseTestConfig, TEST_BASE_URL } from './test-helpers'

const CLIENT_ID = 'mock-client-id'
const CLIENT_SECRET = 'mock-client-secret'
const PROVIDER_ID = 'mock-oidc'

interface MockClaims {
  sub: string
  email: string
  email_verified: boolean
  name: string
}

class MockOidcProvider {
  readonly server: Server
  private readonly privateKey: ReturnType<
    typeof generateKeyPairSync
  >['privateKey']
  private readonly publicJwk: Record<string, unknown>
  private currentClaims: MockClaims = {
    sub: 'user-1',
    email: 'allowed@example.test',
    email_verified: true,
    name: 'Allowed User',
  }
  private readonly codes = new Map<
    string,
    {
      nonce: string | null
      redirectUri: string
      claims: MockClaims
      codeChallenge: string
    }
  >()
  private nonceOverride: string | null | undefined = undefined
  baseUrl = ''
  lastAuthorizeParams = new URLSearchParams()

  constructor() {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
    this.privateKey = keys.privateKey
    this.publicJwk = {
      ...keys.publicKey.export({ format: 'jwk' }),
      kid: 'mock-key',
      use: 'sig',
      alg: 'RS256',
    }
    this.server = createServer((request, response) => {
      void this.handle(request, response)
    })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Mock OIDC server did not bind a port')
    }
    this.baseUrl = `http://127.0.0.1:${address.port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()))
    })
  }

  setClaims(claims: MockClaims): void {
    this.currentClaims = claims
  }

  overrideIdTokenNonce(nonce: string | null | undefined): void {
    this.nonceOverride = nonce
  }

  private signJwt(claims: Record<string, unknown>): string {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url')
    const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'mock-key' })
    const payload = encode(claims)
    const signature = sign(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      this.privateKey,
    ).toString('base64url')
    return `${header}.${payload}.${signature}`
  }

  private async readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private sendJson(
    response: ServerResponse,
    status: number,
    body: unknown,
  ): void {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? '/', this.baseUrl)
    if (url.pathname === '/.well-known/openid-configuration') {
      return this.sendJson(response, 200, {
        issuer: this.baseUrl,
        authorization_endpoint: `${this.baseUrl}/authorize`,
        token_endpoint: `${this.baseUrl}/token`,
        userinfo_endpoint: `${this.baseUrl}/userinfo`,
        jwks_uri: `${this.baseUrl}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'email', 'profile'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (url.pathname === '/jwks') {
      return this.sendJson(response, 200, { keys: [this.publicJwk] })
    }
    if (url.pathname === '/authorize') {
      const params = url.searchParams
      this.lastAuthorizeParams = params
      const redirectUri = params.get('redirect_uri')
      if (
        params.get('client_id') !== CLIENT_ID ||
        !redirectUri ||
        params.get('response_type') !== 'code'
      ) {
        return this.sendJson(response, 400, { error: 'invalid_request' })
      }
      const codeChallenge = params.get('code_challenge')
      if (!codeChallenge || params.get('code_challenge_method') !== 'S256') {
        return this.sendJson(response, 400, { error: 'pkce_required' })
      }
      const code = `code-${Math.random().toString(36).slice(2)}`
      this.codes.set(code, {
        nonce: params.get('nonce'),
        redirectUri,
        claims: { ...this.currentClaims },
        codeChallenge,
      })
      const location = new URL(redirectUri)
      location.searchParams.set('code', code)
      const state = params.get('state')
      if (state) location.searchParams.set('state', state)
      response.writeHead(302, { location: location.toString() })
      response.end()
      return
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      const body = new URLSearchParams(await this.readBody(request))
      if (
        body.get('client_id') !== CLIENT_ID ||
        body.get('client_secret') !== CLIENT_SECRET
      ) {
        return this.sendJson(response, 401, { error: 'invalid_client' })
      }
      const code = body.get('code') ?? ''
      const data = this.codes.get(code)
      if (!data) {
        return this.sendJson(response, 400, { error: 'invalid_grant' })
      }
      const codeVerifier = body.get('code_verifier')
      if (
        !codeVerifier ||
        createHash('sha256').update(codeVerifier).digest('base64url') !==
          data.codeChallenge
      ) {
        return this.sendJson(response, 400, { error: 'invalid_grant' })
      }
      this.codes.delete(code)
      const now = Math.floor(Date.now() / 1000)
      const nonce =
        this.nonceOverride === undefined ? data.nonce : this.nonceOverride
      const idToken = this.signJwt({
        iss: this.baseUrl,
        aud: CLIENT_ID,
        sub: data.claims.sub,
        email: data.claims.email,
        email_verified: data.claims.email_verified,
        name: data.claims.name,
        ...(nonce ? { nonce } : {}),
        iat: now,
        exp: now + 300,
      })
      return this.sendJson(response, 200, {
        access_token: `access-${code}`,
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: idToken,
        scope: 'openid email profile',
      })
    }
    if (url.pathname === '/userinfo') {
      const claims = this.currentClaims
      return this.sendJson(response, 200, {
        sub: claims.sub,
        email: claims.email,
        email_verified: claims.email_verified,
        name: claims.name,
      })
    }
    this.sendJson(response, 404, { error: 'not_found' })
  }
}

function oidcConfig(overrides: Partial<WebAuthConfig> = {}): WebAuthConfig {
  return baseTestConfig({
    localAdminEnabled: false,
    adminEmails: [],
    allowedEmails: ['allowed@example.test'],
    oidcProviders: [
      {
        providerId: PROVIDER_ID,
        displayName: 'Mock OIDC',
        discoveryUrl: `${mock.baseUrl}/.well-known/openid-configuration`,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        scopes: ['openid', 'email', 'profile'],
      },
    ],
    ...overrides,
  })
}

function extractCookieHeader(response: Response): string {
  return (response.headers.getSetCookie?.() ?? [])
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

async function signInWithMockOidc(
  webAuth: WebAuth,
  claims: MockClaims,
  callbackURL = '/',
): Promise<{ signIn: Response; callback: Response }> {
  mock.setClaims(claims)
  const signIn = await webAuth.auth.handler(
    new Request(`${TEST_BASE_URL}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({ provider: PROVIDER_ID, callbackURL }),
    }),
  )
  assert.equal(signIn.status, 200)
  const signInBody = (await signIn.json()) as { url?: string }
  assert.ok(signInBody.url)
  const stateCookie = extractCookieHeader(signIn)

  const authorize = await fetch(signInBody.url, { redirect: 'manual' })
  assert.equal(authorize.status, 302)
  const location = authorize.headers.get('location')
  assert.ok(location)
  const callbackUrl = new URL(location)
  assert.equal(callbackUrl.origin, TEST_BASE_URL)
  assert.equal(callbackUrl.pathname, `/api/auth/callback/${PROVIDER_ID}`)

  const callback = await webAuth.auth.handler(
    new Request(callbackUrl.toString(), {
      headers: {
        ...(stateCookie ? { cookie: stateCookie } : {}),
        origin: TEST_BASE_URL,
      },
    }),
  )
  return { signIn, callback }
}

const mock = new MockOidcProvider()

before(async () => {
  await mock.start()
})

after(async () => {
  await mock.stop()
})

describe('generic OIDC provider flow with mock IdP', () => {
  it('signs in an allowlisted verified OIDC user and redirects safely', async () => {
    const webAuth = createWebAuth(oidcConfig())
    try {
      const { callback } = await signInWithMockOidc(
        webAuth,
        {
          sub: 'oidc-subject-1',
          email: 'allowed@example.test',
          email_verified: true,
          name: 'Allowed User',
        },
        '/runs?status=queued',
      )
      assert.equal(callback.status, 302)
      assert.equal(callback.headers.get('location'), '/runs?status=queued')
      const cookie = extractCookieHeader(callback)
      assert.match(cookie, /better-auth\.session_token=/)

      assert.equal(mock.lastAuthorizeParams.get('client_id'), CLIENT_ID)
      assert.match(
        mock.lastAuthorizeParams.get('redirect_uri') ?? '',
        new RegExp(`/api/auth/callback/${PROVIDER_ID}$`),
      )
      assert.match(mock.lastAuthorizeParams.get('scope') ?? '', /openid/)
      assert.ok(mock.lastAuthorizeParams.get('code_challenge'))
      assert.ok(mock.lastAuthorizeParams.get('nonce'))

      const state = await resolveAuthState(new Headers({ cookie }), webAuth)
      assert.equal(state.status, 'authenticated')
      if (state.status === 'authenticated') {
        assert.equal(state.actor.email, 'allowed@example.test')
        assert.equal(state.actor.role, 'viewer')
      }
      const userRow = webAuth.sqlite
        .prepare('select email, email_verified from user')
        .get() as { email: string; email_verified: number }
      assert.equal(userRow.email, 'allowed@example.test')
      assert.equal(userRow.email_verified, 1)
      const accountRow = webAuth.sqlite
        .prepare('select provider_id, account_id from account')
        .get() as { provider_id: string; account_id: string }
      assert.equal(accountRow.provider_id, PROVIDER_ID)
      assert.equal(accountRow.account_id, 'oidc-subject-1')
    } finally {
      webAuth.close()
    }
  })

  it('denies an OIDC user who is not on the allowlist', async () => {
    const webAuth = createWebAuth(oidcConfig())
    try {
      const { callback } = await signInWithMockOidc(webAuth, {
        sub: 'oidc-subject-denied',
        email: 'outsider@example.test',
        email_verified: true,
        name: 'Outsider',
      })
      assert.equal(callback.status, 302)
      const location = callback.headers.get('location') ?? ''
      assert.match(location, /[?&]error=allowlist_denied/)
      assert.doesNotMatch(extractCookieHeader(callback), /session_token=/)
      assert.equal(
        await webAuth.auth.api.getSession({
          headers: new Headers({ cookie: extractCookieHeader(callback) }),
        }),
        null,
      )
      const users = webAuth.sqlite
        .prepare('select count(*) as count from user')
        .get() as { count: number }
      assert.equal(users.count, 0)
    } finally {
      webAuth.close()
    }
  })

  it('denies unverified provider emails and never links them', async () => {
    const webAuth = createWebAuth(oidcConfig())
    try {
      const { callback } = await signInWithMockOidc(webAuth, {
        sub: 'oidc-subject-unverified',
        email: 'allowed@example.test',
        email_verified: false,
        name: 'Unverified',
      })
      assert.equal(callback.status, 302)
      const location = callback.headers.get('location') ?? ''
      assert.match(location, /[?&]error=email_not_verified/)
      assert.doesNotMatch(extractCookieHeader(callback), /session_token=/)
      assert.equal(
        await webAuth.auth.api.getSession({
          headers: new Headers({ cookie: extractCookieHeader(callback) }),
        }),
        null,
      )
      const users = webAuth.sqlite
        .prepare('select count(*) as count from user')
        .get() as { count: number }
      assert.equal(users.count, 0)
    } finally {
      webAuth.close()
    }
  })

  it('rejects an ID token whose nonce does not match the authorization request', async () => {
    const webAuth = createWebAuth(oidcConfig())
    try {
      mock.overrideIdTokenNonce('wrong-nonce')
      const { callback } = await signInWithMockOidc(webAuth, {
        sub: 'oidc-subject-bad-nonce',
        email: 'allowed@example.test',
        email_verified: true,
        name: 'Bad Nonce',
      })
      assert.equal(callback.status, 302)
      const location = callback.headers.get('location') ?? ''
      assert.match(location, /[?&]error=/)
      assert.doesNotMatch(extractCookieHeader(callback), /session_token=/)
      assert.equal(
        await webAuth.auth.api.getSession({
          headers: new Headers({ cookie: extractCookieHeader(callback) }),
        }),
        null,
      )
    } finally {
      mock.overrideIdTokenNonce(undefined)
      webAuth.close()
    }
  })

  it('grants admin role from AUTH_ADMIN_EMAILS for OIDC sign-in', async () => {
    const webAuth = createWebAuth(
      oidcConfig({
        adminEmails: ['admin-oidc@example.test'],
        allowedEmails: [],
      }),
    )
    try {
      const { callback } = await signInWithMockOidc(webAuth, {
        sub: 'oidc-admin-1',
        email: 'admin-oidc@example.test',
        email_verified: true,
        name: 'OIDC Admin',
      })
      assert.equal(callback.status, 302)
      const cookie = extractCookieHeader(callback)
      const state = await resolveAuthState(new Headers({ cookie }), webAuth)
      assert.equal(state.status, 'authenticated')
      if (state.status === 'authenticated') {
        assert.equal(state.actor.role, 'admin')
      }
    } finally {
      webAuth.close()
    }
  })
})
