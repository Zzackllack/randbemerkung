import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'
import { createWebAuth, type WebAuth } from './auth'
import type { WebAuthConfig } from './auth-config'
import * as authSchema from './auth-schema'
import { normalizeEmail } from './authz'

export interface CreateLocalAdminInput {
  email: string
  password: string
  name?: string
}

export interface CreateLocalAdminResult {
  id: string
  email: string
  name: string
}

export interface ProvisionCredentialInput extends CreateLocalAdminInput {
  emailVerified?: boolean
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function validateCredentialInput(input: ProvisionCredentialInput): {
  email: string
  name: string
} {
  const email = normalizeEmail(input.email)
  if (!emailPattern.test(email)) {
    throw new Error('A valid email address is required')
  }
  if (input.password.length < 12) {
    throw new Error('Password must be at least 12 characters')
  }
  if (input.password.length > 128) {
    throw new Error('Password must be at most 128 characters')
  }
  const name = input.name?.trim() || email.split('@')[0] || 'Administrator'
  if (name.length > 120) {
    throw new Error('Name must be at most 120 characters')
  }
  return { email, name }
}

/**
 * Server-only helper for CLI bootstrap and tests. It writes the credential
 * account directly so no externally reachable user-creation endpoint exists.
 */
export async function provisionCredentialAccount(
  webAuth: WebAuth,
  input: ProvisionCredentialInput,
): Promise<CreateLocalAdminResult> {
  const { email, name } = validateCredentialInput(input)
  const existing = webAuth.db
    .select({ id: authSchema.user.id })
    .from(authSchema.user)
    .where(eq(authSchema.user.email, email))
    .get()
  if (existing) {
    throw new Error('A user with this email already exists')
  }

  // Matches Better Auth's default emailAndPassword hash without initializing
  // the auth context (which can trigger OIDC discovery network calls).
  const passwordHash = await hashPassword(input.password)
  const now = new Date()
  const userId = randomUUID()
  const accountId = randomUUID()

  webAuth.db.transaction((tx) => {
    tx.insert(authSchema.user)
      .values({
        id: userId,
        name,
        email,
        emailVerified: input.emailVerified ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    tx.insert(authSchema.account)
      .values({
        id: accountId,
        accountId: userId,
        providerId: 'credential',
        userId,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  })

  return { id: userId, email, name }
}

export async function createLocalAdminForAuth(
  webAuth: WebAuth,
  input: CreateLocalAdminInput,
): Promise<CreateLocalAdminResult> {
  const email = normalizeEmail(input.email)
  if (!webAuth.config.adminEmails.includes(email)) {
    throw new Error(
      `Add ${email} to AUTH_ADMIN_EMAILS before creating the local admin account`,
    )
  }
  if (!webAuth.config.localAdminEnabled) {
    throw new Error(
      'Set AUTH_LOCAL_ADMIN_ENABLED=true before creating a local admin account',
    )
  }
  return provisionCredentialAccount(webAuth, input)
}

export async function createLocalAdmin(
  input: CreateLocalAdminInput,
  config: WebAuthConfig,
): Promise<CreateLocalAdminResult> {
  const webAuth = createWebAuth(config)
  try {
    return await createLocalAdminForAuth(webAuth, input)
  } finally {
    webAuth.close()
  }
}
