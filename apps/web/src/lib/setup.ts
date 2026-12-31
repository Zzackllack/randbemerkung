import type { SetupStatus } from '@randbemerkung/core'

export const connectionProblems = {
  'missing-token': 'Set REVIEWER_API_TOKEN on the web service and restart it.',
  'invalid-url':
    'Use an HTTP or HTTPS base URL without credentials, a query string or a fragment.',
  unreachable:
    'The web service could not reach the reviewer. Check the private address, port and network route. Redirects are blocked.',
  rejected:
    'The reviewer rejected the connection. Check that the dashboard tokens match and the private API accepts requests from the web service.',
  unavailable:
    'The reviewer returned HTTP 503. Check DASHBOARD_API_TOKEN on the reviewer and confirm the service is running.',
  unexpected:
    'The reviewer returned an unexpected response. Check the base URL and make sure both services support /api/setup.',
}

export type SetupCheck =
  | { state: keyof typeof connectionProblems }
  | { state: 'connected'; status: SetupStatus }

export const setupSteps = [
  'Reviewer connection',
  'GitHub App',
  'Isolated runner',
  'Installation access',
  'First review',
] as const
export type SetupStep = (typeof setupSteps)[number]

export function suggestedStep(check: SetupCheck): SetupStep {
  if (check.state !== 'connected') return 'Reviewer connection'
  if (check.status.mode === 'demo') return 'GitHub App'
  return check.status.installations.allowed > 0
    ? 'First review'
    : 'Installation access'
}
