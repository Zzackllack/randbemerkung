import { formatDateTime } from '@/lib/format'
import type { BrandingChange } from '@/server/branding.server'

const labels = { name: 'Name', badgeColor: 'Badge color', avatar: 'Avatar' }

export function BrandingHistory({ events }: { events: BrandingChange[] }) {
  if (!events.length) return null
  return (
    <details className="card px-5 py-4">
      <summary className="cursor-pointer font-medium text-sm">
        Recent branding changes
      </summary>
      <ol className="mt-3 divide-y divide-line">
        {events.map(({ id, actor, createdAt, changes }) => (
          <li
            key={id}
            className="flex flex-wrap justify-between gap-2 py-3 text-sm wrap-anywhere"
          >
            <div>
              {Object.entries(changes).map(([field, change]) => (
                <p key={field}>
                  {field === 'avatar' && change.from === change.to
                    ? 'Replaced custom avatar'
                    : `${labels[field as keyof typeof labels]} · ${change.from ?? 'Initial'} → ${change.to ?? 'Initial'}`}
                </p>
              ))}
            </div>
            <div className="text-xs text-muted sm:text-right">
              <p>{actor.email}</p>
              <time dateTime={createdAt}>{formatDateTime(createdAt)}</time>
            </div>
          </li>
        ))}
      </ol>
    </details>
  )
}
