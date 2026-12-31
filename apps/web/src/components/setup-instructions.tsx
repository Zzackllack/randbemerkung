import type { SetupStatus } from '@randbemerkung/core'
import { Link } from '@tanstack/react-router'
import { formatDateTime } from '@/lib/format'
import {
  connectionProblems,
  type SetupCheck,
  type SetupStep,
} from '@/lib/setup'

function ReviewerConnection({ check }: { check: SetupCheck }) {
  return (
    <>
      {check.state !== 'connected' ? (
        <p role="alert" className="rounded-lg bg-warn-soft p-3 text-warn">
          {connectionProblems[check.state]}
        </p>
      ) : (
        <p className="text-good">
          The reviewer accepted an authenticated request from this web service.
        </p>
      )}
      <p>
        On the reviewer, generate a random <code>DASHBOARD_API_TOKEN</code> of
        at least 16 characters. Keep <code>/api/*</code> private.
      </p>
      <p>
        On the web service, set <code>REVIEWER_API_TOKEN</code> to the same
        value and <code>REVIEWER_API_URL</code> to the reviewer's private base
        URL, including its port. Leave off <code>/api</code>.
      </p>
      <p>
        Restart the services you changed, then select{' '}
        <strong>Check again</strong>. You can finish the remaining steps before
        starting a production reviewer.
      </p>
    </>
  )
}

function GitHubApp() {
  return (
    <>
      <p>
        <a
          className="text-accent underline"
          target="_blank"
          rel="noreferrer"
          href="https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app"
        >
          Register a GitHub App
        </a>{' '}
        under the account or organization that will own the reviewer. Keep
        dashboard sign-in separate.
      </p>
      <p>
        <Link className="text-accent underline" to="/branding">
          Edit branding
        </Link>{' '}
        to prepare a name, badge color and downloadable avatar for the App.
        Apply them separately on GitHub.
      </p>
      <p>
        Give Pull requests and Checks read and write access, and Contents read
        access. Subscribe to <strong>Pull request</strong> events.
      </p>
      <p>
        Enable webhooks. Route only <code>/webhooks/github</code> through your
        public HTTPS ingress to the reviewer.
      </p>
      <dl className="rounded-lg bg-paper p-4 [&_dd+dt]:mt-3">
        <dt>
          <code>GITHUB_APP_ID</code>
        </dt>
        <dd>Copy the numeric App ID from the app settings.</dd>
        <dt>
          <code>GITHUB_APP_PRIVATE_KEY</code>
        </dt>
        <dd>
          Generate a private key in the app settings. Store the complete
          unencrypted RSA PEM on the reviewer.
        </dd>
        <dt>
          <code>GITHUB_WEBHOOK_SECRET</code>
        </dt>
        <dd>
          Generate a separate random secret of at least 16 characters. Set it in
          both the webhook settings and the reviewer.
        </dd>
      </dl>
    </>
  )
}

function Runner() {
  return (
    <>
      <p>
        Deploy the runner in a dedicated Sysbox workspace with a pinned{' '}
        <code>RUNNER_IMAGE</code>. Keep personal workspaces and credentials out
        of it.
      </p>
      <p>
        Set <code>AGENT_RUNNER_URL</code> on the reviewer to the private runner
        base URL. Share a fresh <code>AGENT_RUNNER_TOKEN</code> between those
        two services. Use 16–512 printable ASCII characters without spaces.
      </p>
      <p>
        On the runner only, set <code>RUNNER_MODEL_PROVIDER</code> and the
        provider's <code>RUNNER_MODEL_API_KEY</code>. Set{' '}
        <code>RUNNER_MODEL_BASE_URL</code> for bridge or OpenAI-compatible
        endpoints.
      </p>
      <p>
        Use a separate production <code>DATABASE_PATH</code> to keep demo data
        out. Start the reviewer with <code>REVIEWER_MODE=production</code> and
        check again.
      </p>
    </>
  )
}

function InstallationAccess({ status }: { status?: SetupStatus }) {
  const webhook = status?.lastWebhook
  return (
    <>
      {status?.mode === 'production' ? (
        <div className="rounded-lg bg-paper p-4">
          <p>
            {status.installations.allowed} of {status.installations.active}{' '}
            active installations allowed
          </p>
          <p className="hint mt-1">
            {webhook ? (
              <>
                Last signed delivery since restart ·{' '}
                <code>{webhook.event}</code> ·{' '}
                {formatDateTime(webhook.receivedAt)}
              </>
            ) : (
              'No signed ping, installation or pull request event accepted since the reviewer started.'
            )}
          </p>
        </div>
      ) : (
        <p>
          Switch the reviewer to production before checking GitHub deliveries.
          Demo events do not count.
        </p>
      )}
      <p>
        Install the App on a test repository. Choose{' '}
        <strong>Check again</strong> after delivery. If nothing arrives, inspect
        recent deliveries in GitHub App settings, check the webhook URL and
        secret, then redeliver the event.
      </p>
      <p>
        New installations start blocked. Confirm the account and selected
        repositories before allowing reviews. The runner can execute code from
        those repositories.
      </p>
      {status?.mode === 'production' ? (
        <Link className="btn btn-sm" to="/installations">
          Manage installations
        </Link>
      ) : null}
    </>
  )
}

function FirstReview() {
  return (
    <>
      <p>
        Open a non-draft pull request from a branch in the test repository using
        a human account. Include a small change with a clear issue to review.
      </p>
      <p>
        Find the run in Reviews. Match its commit SHA to GitHub, then check the
        App identity, inline feedback, verdict and completed check on that
        commit.
      </p>
      <p>
        Push a fix and confirm a new review runs. Verify merge blocking
        separately with the check required in the test repository.
      </p>
      <p className="hint">
        A working dashboard connection or a signed webhook alone cannot verify
        model access, review publication or merge protection.
      </p>
      <Link className="btn btn-sm" to="/runs">
        Open reviews
      </Link>
    </>
  )
}

export function SetupInstructions({
  step,
  check,
}: {
  step: SetupStep
  check: SetupCheck
}) {
  switch (step) {
    case 'Reviewer connection':
      return <ReviewerConnection check={check} />
    case 'GitHub App':
      return <GitHubApp />
    case 'Isolated runner':
      return <Runner />
    case 'Installation access':
      return (
        <InstallationAccess
          status={check.state === 'connected' ? check.status : undefined}
        />
      )
    case 'First review':
      return <FirstReview />
  }
}
