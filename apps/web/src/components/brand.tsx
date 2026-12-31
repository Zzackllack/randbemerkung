import { avatarSource, type Branding } from '@/lib/branding'

export function Brand({
  brand,
  compact = false,
  login = false,
}: {
  brand: Branding
  compact?: boolean
  login?: boolean
}) {
  const custom = brand.avatar && brand.avatar !== 'zlb'
  return (
    <span className="flex min-w-0 items-center gap-3">
      <img
        src={avatarSource(brand)}
        alt=""
        className={`shrink-0 rounded-xl shadow-sm ${login ? 'size-10' : 'size-9'}`}
        style={{
          backgroundColor: brand.badgeColor,
          border: custom ? `2px solid ${brand.badgeColor}` : undefined,
        }}
      />
      <span className="min-w-0">
        <span
          title={brand.name}
          className={`block font-display leading-tight tracking-tight text-ink ${compact ? 'truncate' : 'wrap-anywhere'} ${login ? 'text-xl' : 'text-lg'}`}
        >
          {brand.name}
        </span>
        {!compact ? (
          <span className="mt-1 block text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
            PR reviewer{login ? ' dashboard' : ''}
          </span>
        ) : null}
      </span>
    </span>
  )
}
