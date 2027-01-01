import {
  type CheckConclusion,
  type FindingSeverity,
  REQUIREMENT_STATUS_LABELS,
  type RequirementStatus,
  type ReviewVerdict,
  type RunStatus,
} from '@randbemerkung/core'
import { Ban, Check, CircleAlert, Clock3, LoaderCircle, X } from 'lucide-react'
import { humanizeLabel } from '@/lib/format'

const statusStyles: Record<RunStatus, { className: string; label: string }> = {
  queued: { className: 'badge badge-warn', label: 'Queued' },
  running: { className: 'badge badge-accent', label: 'Running' },
  completed: { className: 'badge badge-good', label: 'Completed' },
  failed: { className: 'badge badge-bad', label: 'Failed' },
  skipped: { className: 'badge badge-neutral', label: 'Skipped' },
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const styles = statusStyles[status]
  return (
    <span className={styles.className}>
      {status === 'running' ? (
        <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
      ) : status === 'queued' ? (
        <Clock3 aria-hidden="true" className="size-3" />
      ) : status === 'completed' ? (
        <Check aria-hidden="true" className="size-3" />
      ) : status === 'skipped' ? (
        <Ban aria-hidden="true" className="size-3" />
      ) : (
        <X aria-hidden="true" className="size-3" />
      )}
      {styles.label}
    </span>
  )
}

const verdictStyles: Record<
  ReviewVerdict,
  { className: string; label: string }
> = {
  approve: { className: 'badge badge-good', label: 'Approve' },
  request_changes: { className: 'badge badge-bad', label: 'Request changes' },
  comment: { className: 'badge badge-warn', label: 'Comment' },
}

export function VerdictBadge({ verdict }: { verdict: ReviewVerdict | null }) {
  if (!verdict) {
    return <span className="badge badge-neutral">No verdict</span>
  }
  const styles = verdictStyles[verdict]
  return (
    <span className={styles.className}>
      {verdict === 'approve' ? (
        <Check aria-hidden="true" className="size-3" />
      ) : verdict === 'request_changes' ? (
        <CircleAlert aria-hidden="true" className="size-3" />
      ) : null}
      {styles.label}
    </span>
  )
}

const severityStyles: Record<
  FindingSeverity,
  { className: string; label: string }
> = {
  blocker: { className: 'badge badge-bad', label: 'Blocker' },
  major: { className: 'badge badge-warn', label: 'Major' },
  minor: { className: 'badge badge-accent', label: 'Minor' },
  nit: { className: 'badge badge-neutral', label: 'Nit' },
}

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  const styles = severityStyles[severity]
  return <span className={styles.className}>{styles.label}</span>
}

export function CheckConclusionBadge({
  conclusion,
}: {
  conclusion: CheckConclusion | null
}) {
  if (!conclusion) return <span className="badge badge-neutral">No check</span>
  return (
    <span
      className={
        conclusion === 'success'
          ? 'badge badge-good'
          : conclusion === 'failure'
            ? 'badge badge-bad'
            : conclusion === 'action_required'
              ? 'badge badge-warn'
              : 'badge badge-neutral'
      }
    >
      Check: {humanizeLabel(conclusion)}
    </span>
  )
}

const requirementStyles: Record<RequirementStatus, string> = {
  verified: 'badge badge-good',
  partial: 'badge badge-warn',
  missing: 'badge badge-bad',
  question: 'badge badge-neutral',
}

export function RequirementStatusBadge({
  status,
}: {
  status: RequirementStatus
}) {
  return (
    <span className={requirementStyles[status]}>
      {REQUIREMENT_STATUS_LABELS[status]}
    </span>
  )
}

export function ModeBadge({ mode }: { mode: 'demo' | 'production' }) {
  return (
    <span className={mode === 'demo' ? 'badge badge-warn' : 'badge badge-good'}>
      {mode === 'demo' ? 'Demo mode' : 'Production'}
    </span>
  )
}
