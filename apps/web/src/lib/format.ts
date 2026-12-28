import type { ReviewRunSummaryDto } from '@randbemerkung/core'

export function formatModel({
  model,
  effectiveModel,
}: Pick<ReviewRunSummaryDto, 'model' | 'effectiveModel'>): string {
  return effectiveModel && effectiveModel !== model
    ? `${model} → ${effectiveModel}`
    : model
}

const dateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${dateTimeFormatter.format(date)} UTC`
}

export function formatDuration(
  startedAt: string | null,
  finishedAt: string | null,
): string {
  if (!startedAt || !finishedAt) return '—'
  const elapsed = Date.parse(finishedAt) - Date.parse(startedAt)
  if (!Number.isFinite(elapsed) || elapsed < 0) return '—'
  if (elapsed < 1000) return `${elapsed} ms`
  if (elapsed < 60_000) return `${(elapsed / 1000).toFixed(1)} s`
  const minutes = Math.floor(elapsed / 60_000)
  const seconds = Math.round((elapsed % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

export function shortSha(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 10) : sha
}

export function mountLineRange(
  line: number,
  startLine?: number | null,
): string {
  if (startLine != null && startLine !== line) return `${startLine}–${line}`
  return String(line)
}

export function prUrl(repoFullName: string, prNumber: number): string {
  return `https://github.com/${repoFullName}/pull/${prNumber}`
}

export function humanizeLabel(value: string): string {
  return value.replaceAll('_', ' ')
}
