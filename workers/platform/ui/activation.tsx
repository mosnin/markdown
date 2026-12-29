import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, CheckCircle2, Circle, CircleAlert, Download, RefreshCw } from 'lucide-react'
import { allowNavigation, api, useApp } from './use'
import { Button, Copy, Failure, Field, Identifier, Wait, When } from './parts'
import { downloadJson } from './lists'
import { explain } from './client'
import {
  routes,
  defaultsFor,
  requirements,
  exportCheck,
  type Pathway,
  type Remediation,
} from './activation-model'
import { serviceReview, serviceReturn, type Activation, type Probe } from '../shared/activation'

const operator = 'https://admetos.si/operator/apps'
const manifest = 'https://poggle.admetos.si/.well-known/admetos-app.json'
const setup = 'https://docs.admetos.si/poggle/activation'
const testLabel = { graph: 'Test read scope', publish: 'Test publish scope', discovery: 'Check gateway' }
function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="text-link" target="_blank" rel="noreferrer" href={href}>
      {children}
      <ArrowUpRight size={13} />
    </a>
  )
}
const choice = (values: readonly string[], raw?: string) => (raw && values.includes(raw) ? raw : undefined)
export function ServiceAccess() {
  const { ws, route, go, project } = useApp()
  const path = defaultsFor(route.params.path ?? route.params.tab)
  const requested = route.params.scope ?? route.params.root
  const selected = requested
    ? choice(
        ws.projects.map((p) => p.id),
        requested,
      )
    : (project?.id ?? ws.projects.find((p) => p.status === 'active')?.id ?? ws.projects[0]?.id)
  const missing = !!requested && !selected
  const change = (next: Pathway, id = selected ?? (missing ? 'unavailable' : undefined)) =>
    go('settings', 'activation', { path: next, ...(id ? { scope: id } : {}) }, true)
  return (
    <div className="service-access">
      <div className="service-heading">
        <div>
          <h2>Service access</h2>
          <p>Check what this workspace needs to use a connection.</p>
        </div>
        <Link href={setup}>Setup guide</Link>
      </div>
      <div className="service-controls">
        <Field label="Connection path">
          <select value={path} onChange={(e) => change(defaultsFor(e.target.value))}>
            {Object.entries(routes).map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Access project">
          <select
            value={selected ?? ''}
            disabled={!ws.projects.length}
            onChange={(e) => change(path, e.target.value)}
          >
            {!selected && (
              <option value="" disabled>
                {ws.projects.length ? 'Choose project' : 'No projects'}
              </option>
            )}
            {ws.projects.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {missing ? (
        <p className="banner" role="alert">
          The selected project is unavailable here. Check the workspace and choose a project to continue.
        </p>
      ) : (
        <Snapshot
          key={JSON.stringify([ws.actor.org, selected, path, route.params.checked])}
          path={path}
          id={selected}
        />
      )}
    </div>
  )
}
function Snapshot({ path, id }: { path: Pathway; id?: string }) {
  const { ws, go, open } = useApp()
  const [data, set] = useState<Activation>()
  const [error, fail] = useState<string>()
  const [busy, pending] = useState(false)
  const [aged, expire] = useState(false)
  const serial = useRef(0)
  const check = useCallback(
    async (probe?: Probe) => {
      const index = ++serial.current
      pending(true)
      fail(undefined)
      try {
        const answer = await api.activation(id, probe)
        if (index !== serial.current) return
        if (answer.version !== 1 || !Array.isArray(answer.tools?.expected) || !answer.local)
          throw Error('The service response is incomplete. Refresh to check again.')
        set(answer)
        expire(false)
      } catch (e) {
        if (index === serial.current) {
          set(undefined)
          fail(explain(e))
        }
      } finally {
        if (index === serial.current) pending(false)
      }
    },
    [id],
  )
  useEffect(() => {
    void check()
    return () => {
      serial.current++
    }
  }, [check])
  useEffect(() => {
    if (!data) return
    const due = Date.now() + 300000
    const tick = () => {
      if (Date.now() >= due) expire(true)
    }
    const timeout = setTimeout(tick, 300000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [data])
  if (error) return <Failure message={error} reload={() => void check()} />
  if (!data) return <Wait />
  if (aged)
    return (
      <Failure
        message="The check is over five minutes old. Refresh to see current access."
        reload={() => void check()}
      />
    )
  const { rows, unmet, passed, runner, probe, testable } = requirements(data, path)
  const reviewLink = serviceReview(data.manifestPin)
  const slug = ws.actor.gateway?.slug
  const manage = slug
    ? 'https://admetos.si/orgs/' + encodeURIComponent(slug)
    : 'https://admetos.si/dashboard'
  const action = (a: Remediation | undefined) => {
    switch (a) {
      case 'operator':
        return <Link href={reviewLink ?? operator}>Operator review</Link>
      case 'install':
        return data.registration === 'current' && slug ? (
          <Link href={'https://admetos.si/install?app=poggle&org=' + encodeURIComponent(slug)}>
            Review installation
          </Link>
        ) : null
      case 'manager':
        return <Link href={manage}>Manage in Admetos</Link>
      case 'auth':
        return data.installation === 'active' ? (
          <Button
            small
            onClick={() => {
              if (allowNavigation())
                location.assign(
                  '/auth/start?workspace=' +
                    encodeURIComponent(ws.actor.org) +
                    '&next=' +
                    encodeURIComponent(serviceReturn(path, id)),
                )
            }}
          >
            Review sign-in
          </Button>
        ) : null
      case 'grant':
        return (
          <Button small disabled={busy} onClick={() => open('access', { project: id, activation: path })}>
            Connect agent
          </Button>
        )
      case 'access':
        return (
          <Button small onClick={() => go('settings', 'access')}>
            Agent access
          </Button>
        )
      case 'policy':
        return (
          <Button small onClick={() => go('settings', 'workspace')}>
            Review policy
          </Button>
        )
      case 'projects':
        return (
          <Button small onClick={() => go('projects')}>
            View projects
          </Button>
        )
      case 'service':
      case 'docs':
        return <Link href={setup}>Operator steps</Link>
      default:
        return null
    }
  }
  return (
    <div aria-busy={busy} className="service-report">
      <div className="service-toolbar">
        <div aria-live="polite">
          <b>{busy ? 'Checking…' : passed + ' of ' + rows.length + ' checks passed'}</b>
          <small>
            As of <When at={data.at} full />
          </small>
        </div>
        <div className="inline wrap">
          <Button small icon={RefreshCw} disabled={busy} onClick={() => void check()}>
            Refresh
          </Button>
          <Button
            small
            icon={Download}
            disabled={busy}
            onClick={() => downloadJson(exportCheck(data, path), 'poggle-access-' + data.at)}
          >
            Export check
          </Button>
        </div>
      </div>
      <ul className="service-checks">
        {rows.map((row) => {
          const Indicator =
            row.status === 'pass' ? CheckCircle2 : row.status === 'untested' ? Circle : CircleAlert
          return (
            <li key={row.name} data-status={row.status}>
              <Indicator size={14} aria-hidden />
              <div className="service-description">
                <h3>{row.name}</h3>
                <p>{row.detail}</p>
                {action(row.action)}
              </div>
              <span>{row.label}</span>
            </li>
          )
        })}
      </ul>
      {probe && (
        <div className="service-test">
          <div>
            <b>{probe === 'discovery' ? 'Gateway metadata' : 'Service authorization'}</b>
            <p>
              {probe === 'discovery'
                ? 'Check the team address and issuer without signing in to a runner.'
                : 'Request a fresh ' +
                  (probe === 'graph' ? 'read' : 'publish') +
                  ' grant through Accounts. No records are read or published.'}
            </p>
          </div>
          <Button small disabled={!testable || busy} onClick={() => void check(probe)}>
            {testLabel[probe]}
          </Button>
        </div>
      )}
      {path !== 'direct' && (
        <details className="service-details">
          <summary>Registration details</summary>
          <div className="service-data">
            <span>Application manifest</span>
            <Identifier id={manifest} full />
            {reviewLink && data.manifestPin && (
              <>
                <span>Manifest fingerprint</span>
                <Identifier id={data.manifestPin} full />
                <div className="service-handoff">
                  <div>
                    <Link href={reviewLink}>Review in Admetos</Link>
                    <Copy value={reviewLink} label="Copy operator link" />
                  </div>
                  <p>
                    A platform operator can compare this release before registration. If Admetos asks for an
                    origin, use <code>https://poggle.admetos.si</code>. Keep the browser sign-in client in
                    place.
                  </p>
                </div>
              </>
            )}
            <span>Expected tool policy digest</span>
            <Identifier id={data.tools.digest} full />
            <span>Declared tools</span>
            <code>{data.tools.expected.join(', ')}</code>
            <span>Aligned with this sign-in</span>
            <code>{data.tools.aligned.join(', ') || 'None'}</code>
            {path === 'graph' && (
              <p>
                {data.services.operate
                  ? 'Operate proof is configured for this workspace. Each occurrence still needs confirmation.'
                  : 'An operator must configure the separate Operate proof connection to confirm an occurrence.'}
              </p>
            )}
          </div>
        </details>
      )}
      {runner ? (
        <div className="service-next">
          <h3>Verify on the runner</h3>
          <p>
            {unmet ? 'Resolve outstanding requirements first. ' : ''}Use the Node settings in runner.env and
            inject the credential on the host. Run from the extracted kit. Check the project, permissions,
            expiration and signing key before assigning work.
          </p>
          <div className="service-command">
            <code>node --env-file=runner.env poggle/scripts/poggle.mjs doctor</code>
            <Copy
              compact
              label="Copy runner check"
              value="node --env-file=runner.env poggle/scripts/poggle.mjs doctor"
            />
          </div>
          <Button
            small
            onClick={() =>
              go('settings', 'agents', {
                scope: id ?? '',
                mode: path === 'direct' ? 'mcp' : 'admetos',
                path,
              })
            }
          >
            Open agent setup
          </Button>
          {id && data.local.project === 'active' && !data.local.paused && data.local.allowAgents && (
            <Button
              small
              variant="primary"
              className="runner-start"
              onClick={() => open('verifyRunner', { project: id, org: ws.actor.org, path })}
            >
              Verify a runner
            </Button>
          )}
        </div>
      ) : (
        <div className="service-next">
          <h3>{path === 'publish' ? 'Confirm delivery' : 'Check a source'}</h3>
          <p>
            Service authorization alone cannot confirm{' '}
            {path === 'publish'
              ? 'receipt at the destination. Check the acknowledgement on the subscription.'
              : 'a record. Open an approved condition and check its current result.'}
          </p>
          <Button small onClick={() => go('settings', 'connections', { scope: id ?? '' })}>
            Open connections
          </Button>
        </div>
      )}
      <p className="service-caption">
        Refresh after changing access. The export includes status, grant counts and tool names. It omits
        account and project identifiers, names and credentials.
      </p>
    </div>
  )
}
