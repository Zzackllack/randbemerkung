export function displayError(error: unknown, fallback: string): string {
  if (error instanceof Response) {
    if (error.status === 401) {
      return 'Your session expired. Sign in again to continue.'
    }
    if (error.status === 403) {
      return 'You do not have permission for this action.'
    }
    return `Request failed with HTTP ${error.status}.`
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return fallback
}
