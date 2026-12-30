// These messages cross trust boundaries. They may become a public check,
// a dashboard entry and a log record. Never include a remote error body.
const messages = {
  blocked: 'Review installation is blocked',
  changed: 'Pull request is closed or the head has changed',
  ineligible: 'Pull request is no longer eligible for review',
  interrupted:
    'Interrupted after posting a review. Retry explicitly to review again.',
  scope: 'GitHub did not confirm the requested token scope or expiry',
  revoke: 'Could not revoke the GitHub App checkout token',
  runnerInput: 'Invalid agent runner request',
  runnerHttp: 'Agent runner returned HTTP',
  runnerTimeout: 'Agent runner request failed or timed out',
  runnerOutput: 'Agent runner returned an invalid or incomplete review',
  cancelled: 'Review cancelled',
} as const

export class ReviewFailure extends Error {
  constructor(reason: keyof typeof messages, status?: number) {
    const suffix =
      typeof status === 'number' &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
        ? ` ${status}`
        : ''
    super(messages[reason] + suffix)
  }
}
