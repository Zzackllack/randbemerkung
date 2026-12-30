import { createWebAuth, type WebAuth } from './auth'
import type { WebAuthConfig } from './auth-config'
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

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function createLocalAdminForAuth(
  webAuth: WebAuth,
  input: CreateLocalAdminInput,
): Promise<CreateLocalAdminResult> {
  const email = normalizeEmail(input.email)
  if (!emailPattern.test(email)) {
    throw new Error('A valid email address is required')
  }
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

  const result = await webAuth.auth.api.createUser({
    body: {
      email,
      password: input.password,
      name,
      role: 'admin',
      data: { emailVerified: true },
    },
  })
  return {
    id: result.user.id,
    email: result.user.email,
    name: result.user.name,
  }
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
