import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, RefreshCw } from 'lucide-react'
import { useRef, useState } from 'react'
import { SetupInstructions } from '@/components/setup-instructions'
import { setupQueryOptions } from '@/lib/queries'
import {
  type SetupCheck,
  type SetupStep,
  setupSteps,
  suggestedStep,
} from '@/lib/setup'

export const Route = createFileRoute('/_authenticated/setup')({
  beforeLoad: ({ context }) => {
    if (context.actor.role !== 'admin') throw redirect({ to: '/' })
  },
  loader: ({ context }) => context.queryClient.fetchQuery(setupQueryOptions()),
  head: ({ match }) => ({
    meta: [{ title: `Setup · ${match.context.branding.name}` }],
  }),
  component: SetupPage,
})

function statusLabels(check: SetupCheck): Partial<Record<SetupStep, string>> {
  if (check.state !== 'connected')
    return { 'Reviewer connection': 'Needs attention' }
  const { mode, installations, lastWebhook } = check.status
  if (mode === 'demo')
    return {
      'Reviewer connection': 'Connected · demo',
      'GitHub App': 'Demo mode',
      'Isolated runner': 'Demo mode',
    }
  return {
    'Reviewer connection': 'Connected · production',
    'GitHub App': lastWebhook ? 'Signed delivery received' : 'Configured',
    'Isolated runner': 'Configured',
    'Installation access': `${installations.allowed} of ${installations.active} allowed`,
    'First review': 'Verify on GitHub',
  }
}

function SetupPage() {
  const {
    data: check,
    refetch,
    isFetching,
    isRefetchError,
  } = useSuspenseQuery(setupQueryOptions())
  const [selected, setSelected] = useState<SetupStep>()
  const heading = useRef<HTMLHeadingElement>(null)
  const current = selected ?? suggestedStep(check)
  const step = setupSteps.indexOf(current)
  const labels = statusLabels(check)
  const openStep = (index: number) => {
    setSelected(setupSteps[index])
    heading.current?.focus()
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Administration</p>
          <h1 className="page-title mt-1">Reviewer setup</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
            Connect the dashboard, register the GitHub App and verify a review.
            Keep credentials in each service’s secret store.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={isFetching}
          aria-busy={isFetching}
          onClick={async () => {
            const result = await refetch()
            if (result.isSuccess) setSelected(undefined)
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={
              isFetching ? 'size-4 motion-safe:animate-spin' : 'size-4'
            }
          />
          {isFetching ? 'Checking…' : 'Check again'}
        </button>
      </header>
      {isRefetchError ? (
        <p role="alert" className="text-sm text-bad">
          Could not refresh setup. Showing the previous result.
        </p>
      ) : null}
      <div className="card grid overflow-hidden md:grid-cols-[15rem_minmax(0,1fr)]">
        <nav
          className="space-y-1 border-b border-line bg-paper/50 p-3 md:border-r md:border-b-0"
          aria-label="Setup steps"
        >
          {setupSteps.map((label, index) => (
            <button
              type="button"
              key={label}
              aria-current={index === step ? 'step' : undefined}
              onClick={() => openStep(index)}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface aria-[current=step]:bg-surface aria-[current=step]:text-accent aria-[current=step]:ring-1 aria-[current=step]:ring-line md:py-3"
            >
              <span className="font-mono text-xs tabular-nums">
                0{index + 1}
              </span>
              <span className="flex flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 md:flex-col md:items-start">
                <span className="font-medium">{label}</span>
                {labels[label] ? (
                  <span className="text-xs text-muted">{labels[label]}</span>
                ) : null}
              </span>
            </button>
          ))}
        </nav>
        <section className="flex min-w-0 flex-col p-5 sm:p-7">
          <p className="eyebrow">
            Step {step + 1} of {setupSteps.length}
          </p>
          <h2
            className="section-title mt-1 outline-none"
            ref={heading}
            tabIndex={-1}
            aria-live="polite"
          >
            {current}
          </h2>
          <div className="mt-4 flex-1 space-y-4 text-sm leading-relaxed wrap-anywhere text-muted [&_code]:text-[0.93em] [&_code]:text-ink [&_dt]:mb-0.5 [&_strong]:text-ink">
            <SetupInstructions step={current} check={check} />
          </div>
          <div className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => openStep(step - 1)}
              className="btn btn-ghost"
            >
              <ArrowLeft aria-hidden="true" className="size-4" /> Back
            </button>
            {step < setupSteps.length - 1 ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => openStep(step + 1)}
              >
                Next <ArrowRight aria-hidden="true" className="size-4" />
              </button>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}
