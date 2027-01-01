import type { AuditAction, AuditEvent } from '@randbemerkung/core'
import { Link } from '@tanstack/react-router'
import {
  Bot,
  Play,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
} from 'lucide-react'
import { formatDateTime } from '@/lib/format'

type SettingsAction = Extract<AuditAction, { kind: 'settings' }>

const settingNames = {
  defaultModel: 'Default model',
  checkName: 'Check name',
  blockOnRequestChanges: 'Block merge on request changes',
  minInlineSeverity: 'Minimum inline severity',
  requestChangesSeverity: 'Request changes severity',
  failCheckSeverity: 'Fail check severity',
  maxInlineComments: 'Maximum inline comments',
  reviewDrafts: 'Review drafts',
  reviewDocsOnly: 'Review documentation-only pull requests',
  reviewForks: 'Review forks',
  reviewBots: 'Review bot authors',
  protectedPaths: 'Protected paths',
} satisfies Record<keyof SettingsAction['settings'], string>

function settingValue(value: string | boolean | number | string[]) {
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (Array.isArray(value)) return value.length ? value.join(', ') : '(none)'
  return value
}

function sameSetting(
  left: string | boolean | number | string[],
  right: string | boolean | number | string[],
) {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => item === right[index])
    )
  }
  return left === right
}

function SettingsChanges({ action }: { action: SettingsAction }) {
  const keys = Object.keys(settingNames) as (keyof typeof settingNames)[]
  const changes = keys.filter(
    (key) => !sameSetting(action.previous[key], action.settings[key]),
  )
  if (!changes.length) return 'Saved the current values without changes.'
  return (
    <ul className="space-y-1">
      {changes.map((key) => (
        <li key={key}>
          {settingNames[key]} · {settingValue(action.previous[key])} →{' '}
          <span className="font-medium text-ink">
            {settingValue(action.settings[key])}
          </span>
        </li>
      ))}
    </ul>
  )
}

function describeAction(action: AuditAction) {
  switch (action.kind) {
    case 'installation_access':
      return {
        icon: action.allowed ? ShieldCheck : ShieldOff,
        title: action.allowed ? 'Allowed reviews' : 'Revoked review access',
        detail: (
          <>
            {action.accountLogin} · installation #{action.installationId}
          </>
        ),
      }
    case 'settings':
      return {
        icon: SlidersHorizontal,
        title: 'Saved review settings',
        detail: <SettingsChanges action={action} />,
      }
    case 'repository_model':
      return {
        icon: Bot,
        title: action.model
          ? 'Pinned a review model'
          : 'Restored the default model',
        detail: (
          <>
            {action.fullName} · repository #{action.repositoryId}
            <div className="mt-1 font-mono text-xs">
              {action.previousModel ?? 'Default'} →{' '}
              <span className="text-ink">{action.model ?? 'Default'}</span>
            </div>
          </>
        ),
      }
    case 'simulation':
    case 'retry':
      return {
        icon: action.kind === 'retry' ? RotateCcw : Play,
        title:
          action.kind === 'retry'
            ? 'Queued a retry'
            : 'Simulated a pull request',
        detail: (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              {action.repoFullName} #{action.prNumber}
            </span>
            {action.kind === 'retry' ? (
              <Link
                to="/runs/$runId"
                params={{ runId: action.sourceRunId }}
                className="text-accent hover:underline"
              >
                Original run
              </Link>
            ) : null}
            <Link
              to="/runs/$runId"
              params={{ runId: action.runId }}
              className="text-accent hover:underline"
            >
              View run
            </Link>
          </div>
        ),
      }
  }
}

export function AuditEntry({ event }: { event: AuditEvent }) {
  const { icon: Icon, title, detail } = describeAction(event.action)
  return (
    <li className="flex items-start gap-3 px-4 py-5 sm:gap-4 sm:px-6">
      <span className="mt-0.5 rounded-lg bg-paper p-2 text-muted">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <div className="grid min-w-0 flex-1 gap-2 wrap-anywhere sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] sm:gap-5">
        <div>
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          <div className="mt-1 text-sm leading-relaxed text-muted">
            {detail}
          </div>
        </div>
        <div className="space-y-1 text-xs text-muted sm:text-right">
          {event.actor ? (
            <p title={`Actor ID ${event.actor.id}`}>
              <span className="font-medium text-ink">{event.actor.email}</span>{' '}
              · {event.actor.role}
            </p>
          ) : (
            <p>API · no actor supplied</p>
          )}
          <p className="tabular-nums">
            <time dateTime={event.createdAt} title={event.createdAt}>
              {formatDateTime(event.createdAt)}
            </time>{' '}
            · #{event.id}
          </p>
        </div>
      </div>
    </li>
  )
}
