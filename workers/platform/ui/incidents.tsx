import { useEffect } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Download,
  Plus,
  RefreshCw,
  Settings2,
} from 'lucide-react'
import { api, useApp, useRemote } from './use'
import {
  objectives,
  kinds,
  interval,
  incidentActions,
  type Incident,
  type Incidents,
  type MonitorRule,
} from '../shared/objectives'
import { capitalize, number } from './types'
import { Block, Button, Empty, Facts, Identifier, Load, PageTitle, Subhead, When } from './parts'
import { measurement, condition, description, group } from './objectives'
import { downloadJson } from './lists'

export function MonitorTabs() {
  const { ws, route, go } = useApp()
  return (
    <nav aria-label="Monitoring sections" className="monitor-tabs">
      {[
        [undefined, 'Overview'],
        ['incidents', 'Incidents'],
        ['rules', 'Alert rules'],
      ].map(([id, title]) => (
        <button
          type="button"
          key={title}
          aria-current={id === route.id ? 'page' : undefined}
          onClick={() => go('monitor', id)}
        >
          {title}
          {id === 'incidents' && !!ws.activeIncidents && (
            <span className="count">{number(ws.activeIncidents)}</span>
          )}
        </button>
      ))}
    </nav>
  )
}
function RuleState({ r, active, now }: { r: MonitorRule; active?: Incident; now: number }) {
  if (!r.enabled) return <span className="muted">Off</span>
  const t = r.track
  const spec = objectives[r.kind]
  const stale = !!t && spec.source !== 'gauge' && now - t.last.at > interval * 2
  const label = !t
    ? 'Waiting for data'
    : stale
      ? 'No recent sample'
      : t.last.state === 'insufficient'
        ? 'Too few calls'
        : t.last.state === 'unset'
          ? 'No allowance'
          : t.last.state === 'breach'
            ? active
              ? 'Above limit'
              : t.streak + ' of ' + r.rule.sustained + ' minutes'
            : active
              ? spec.source === 'event'
                ? 'Needs review'
                : t.streak + ' of ' + r.rule.recovery + ' healthy'
              : 'Within limit'
  return (
    <div className="objective-sample">
      <span className={active || t?.last.state === 'breach' ? 'warning' : 'muted'}>{label}</span>
      {t && (
        <small>
          {measurement(r.kind, t.last)} · <When at={t.last.at} />
        </small>
      )}
    </div>
  )
}
function Rules({ data }: { data: Incidents }) {
  const { go, open } = useApp()
  const enabled = data.rules.filter((r) => r.enabled)
  return (
    <>
      <div className="incident-heading">
        <div>
          <h2>Workspace rules</h2>
          <p>Monitor a condition while the workspace is closed. Each rule can have one active incident.</p>
        </div>
        {enabled.length < kinds.length && (
          <Button variant="primary" icon={Plus} onClick={() => open('objective', { rules: data.rules })}>
            New alert rule
          </Button>
        )}
      </div>
      {data.rules.length > 0 && (
        <div className="objective-list">
          {[...data.rules]
            .sort((a, b) => Number(b.enabled) - Number(a.enabled))
            .map((r) => {
              const active = data.open.find((row) => row.kind === r.kind)
              return (
                <section className="objective-row" key={r.kind}>
                  <div className="objective-describe">
                    <h3>{objectives[r.kind].title}</h3>
                    <span>{condition(r.rule)}</span>
                  </div>
                  <RuleState r={r} now={data.at} active={active} />
                  <div className="inline wrap">
                    {active ? (
                      <Button small onClick={() => go('monitor', 'incidents', { incident: active.id })}>
                        Review incident
                      </Button>
                    ) : (
                      <Button small onClick={() => open('objective', { stored: r })}>
                        {r.enabled ? 'Edit' : 'Enable'}
                      </Button>
                    )}
                    {r.enabled && (
                      <Button
                        variant="ghost"
                        small
                        onClick={() => open('objective', { stored: r, active, disable: true })}
                      >
                        Turn off
                      </Button>
                    )}
                  </div>
                </section>
              )
            })}
        </div>
      )}
      {!enabled.length && (
        <div className="rule-presets">
          {['rate', 'event', 'gauge'].map((family) => (
            <Block title={group(family)} key={family}>
              {kinds
                .filter((k) => objectives[k].source === family)
                .map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => open('objective', { rules: data.rules, initial: k })}
                  >
                    <span>{objectives[k].title}</span>
                    <Plus size={14} aria-hidden />
                  </button>
                ))}
            </Block>
          ))}
        </div>
      )}
      <Block
        title="Notifications"
        description="Incidents appear here even when notifications are muted. Choose a personal alert sound and whether to show notifications while Poggle is open."
      >
        <Button icon={Bell} small onClick={() => go('settings', 'notifications')}>
          Notification settings
        </Button>
      </Block>
    </>
  )
}
function Outcome({ r }: { r: Incident }) {
  const text =
    r.ending === 'disabled'
      ? 'Rule disabled'
      : r.ending
        ? capitalize(r.ending)
        : r.acknowledged
          ? 'Acknowledged'
          : 'Open'
  const Icon =
    r.ending === 'disabled' ? CircleDot : r.ending ? CircleCheck : r.acknowledged ? Check : CircleAlert
  return (
    <span className={'inline ' + (!r.ending ? 'warning' : r.ending === 'recovered' ? 'success' : 'muted')}>
      <Icon size={14} />
      {text}
    </span>
  )
}
function Ledger({ items }: { items: Incident[] }) {
  const { go } = useApp()
  return (
    <div className="incident-list">
      {items.map((row) => (
        <button key={row.id} type="button" onClick={() => go('monitor', 'incidents', { incident: row.id })}>
          <Outcome r={row} />
          <span className="incident-name">
            {objectives[row.kind].title}
            <small>{condition(row.rule)}</small>
          </span>
          <span className="incident-last">
            <When at={row.ended || row.opened} />
          </span>
          <ArrowRight size={14} />
        </button>
      ))}
    </div>
  )
}
function Queue({ data }: { data: Incidents }) {
  const { go, route, ws } = useApp()
  const active = data.rules.filter((r) => r.enabled).length
  if (!data.open.length && !data.history.length && !active && !route.params.before)
    return (
      <Empty
        title="No alerts configured"
        icon={Bell}
        description="Choose when Poggle should open an incident. Only workspace owners and admins can see these records."
      >
        <Button variant="primary" icon={Settings2} onClick={() => go('monitor', 'rules')}>
          Configure alerts
        </Button>
      </Empty>
    )
  return (
    <>
      <section>
        <Subhead title="Active incidents" count={data.open.length}>
          <Button small icon={Settings2} onClick={() => go('monitor', 'rules')}>
            {active} {active === 1 ? 'rule' : 'rules'} enabled
          </Button>
        </Subhead>
        {data.open.length ? (
          <Ledger items={data.open} />
        ) : (
          <p className="muted meta-note">
            No incidents are open. See Alert rules for the latest measurements.
          </p>
        )}
      </section>
      <section>
        <Subhead title="Incident history" />
        {data.history.length ? (
          <Ledger items={data.history} />
        ) : (
          <p className="muted meta-note">No closed incidents on this page.</p>
        )}
        <div className="flex wrap between incident-pagination">
          <small>Closed incidents are kept for {ws.policy.retentionDays} days.</small>
          <div className="inline">
            {route.params.before && (
              <Button small onClick={() => go('monitor', 'incidents')}>
                Latest
              </Button>
            )}
            {data.cursor && (
              <Button small onClick={() => go('monitor', 'incidents', { before: String(data.cursor) })}>
                Earlier incidents
              </Button>
            )}
          </div>
        </div>
      </section>
    </>
  )
}
function Detail({ r, rules }: { r: Incident; rules: MonitorRule[] }) {
  const { go, open } = useApp()
  const d = objectives[r.kind]
  const live = rules.find((rule) => rule.kind === r.kind && rule.version === r.revision)
  const last = live?.track?.last
  const activity: [number, string, string][] = [
    [r.opened, 'Incident opened', measurement(r.kind, r.first) + ' · Rule version ' + r.revision],
  ]
  if (r.acknowledged) activity.push([r.acknowledged, 'Acknowledged', r.acknowledger!])
  if (r.lastBad.at > r.opened)
    activity.push([r.lastBad.at, 'Last breach observed', measurement(r.kind, r.lastBad)])
  if (r.ended)
    activity.push([
      r.ended,
      r.ending === 'disabled'
        ? 'Rule turned off'
        : r.ending === 'resolved'
          ? 'Resolved after review'
          : 'Automatic recovery',
      r.ending === 'recovered'
        ? measurement(r.kind, r.final!)
        : r.ending === 'disabled'
          ? 'No recovery recorded · ' + r.closer
          : incidentActions[r.reason!] + ' · ' + r.closer,
    ])
  return (
    <>
      <Button variant="ghost" small icon={ArrowLeft} onClick={() => go('monitor', 'incidents')}>
        All incidents
      </Button>
      <div className="incident-heading">
        <div>
          <h2>{d.title}</h2>
          <p>{d.description}</p>
        </div>
        <div className="inline wrap">
          <Outcome r={r} />
          {!r.ending && !r.acknowledged && (
            <Button
              variant="primary"
              small
              onClick={() => open('incident', { row: r, action: 'acknowledge' })}
            >
              Acknowledge
            </Button>
          )}
          {!r.ending && !!r.acknowledged && d.source === 'event' && (
            <Button variant="primary" small onClick={() => open('incident', { row: r, action: 'resolve' })}>
              Resolve incident
            </Button>
          )}
        </div>
      </div>
      <div className="incident-columns">
        <Block title="Timeline">
          <ol className="incident-timeline">
            {activity
              .sort((a, b) => a[0] - b[0])
              .map(([at, what, note]) => (
                <li key={what}>
                  <b>{what}</b>
                  <small>
                    <When full at={at} />
                  </small>
                  <span>{note}</span>
                </li>
              ))}
          </ol>
        </Block>
        <Block title="Trigger" description={description(r.rule)}>
          <Facts
            items={[
              ['Rule', condition(r.rule)],
              ['At opening', measurement(r.kind, r.first)],
              ...(r.peak.at !== r.first.at
                ? [['Highest observed', measurement(r.kind, r.peak)] as [string, string]]
                : []),
              ...(d.source === 'gauge'
                ? []
                : [['Breached minutes', number(r.breaches)] as [string, string]]),
              ['Last breach', <When full at={r.lastBad.at} />],
              ...(!r.ending &&
              last &&
              (last.at !== r.first.at || last.state !== r.first.state || last.n !== r.first.n)
                ? [['Latest sample', measurement(r.kind, last)] as [string, string]]
                : []),
              ['Incident', <Identifier full id={r.id} />],
            ]}
          />
          <div className="inline wrap">
            <Button small onClick={() => go('monitor', 'rules')}>
              View rules
            </Button>
            {['tokens', 'cents'].includes(r.kind) && (
              <Button small onClick={() => go('settings', 'workspace')}>
                Workspace limits
              </Button>
            )}
            {['lag', 'errors', 'denied', 'slow'].includes(r.kind) && (
              <Button small onClick={() => go('monitor')}>
                Service metrics
              </Button>
            )}
            {r.kind === 'reviews' && (
              <Button small onClick={() => go('review', undefined, { project: '' })}>
                Review queue
              </Button>
            )}
            {r.kind === 'unknown' && (
              <Button small onClick={() => go('tools', undefined, { project: '' })}>
                Tool calls
              </Button>
            )}
            {r.kind === 'deliveryHolds' && (
              <Button small onClick={() => go('settings', 'connections')}>
                Connections
              </Button>
            )}
            {['mismatch', 'effectsRefuted', 'failed', 'paused', 'expired'].includes(r.kind) && (
              <Button small onClick={() => go('activity', undefined, { project: '' })}>
                Workspace activity
              </Button>
            )}
          </div>
        </Block>
      </div>
    </>
  )
}
export function IncidentBoard() {
  const { ws, route, go, feed } = useApp()
  const selected = route.id === 'incidents' ? route.params.incident : undefined
  const before = Number(route.params.before)
  const input = selected ? { id: selected } : Number.isSafeInteger(before) && before > 0 ? { before } : {}
  const last = feed.find((e) => /^(incident|objective)\./.test(e.kind))?.seq
  const state = useRemote(
    () => api.read<Incidents>('incidents', input),
    JSON.stringify([ws.actor.org, route.id, input, last, ws.activeIncidents]),
    false,
  )
  const reload = state.reload
  useEffect(() => {
    const tick = () => {
      if (!document.hidden && navigator.onLine) reload()
    }
    const timer = setInterval(tick, 60000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [ws.actor.org])
  return (
    <div className="monitor">
      <PageTitle
        title="Monitoring"
        meta={
          <>
            {ws.actor.workspace}
            <span>/</span>Workspace administrators
          </>
        }
      >
        <Button
          icon={Download}
          disabled={!state.data}
          onClick={() => downloadJson(state.data?.focus || state.data, 'poggle-incidents-' + Date.now())}
        >
          {selected ? 'Export incident' : 'Export page'}
        </Button>
        <Button icon={RefreshCw} onClick={reload}>
          Refresh
        </Button>
      </PageTitle>
      <MonitorTabs />
      <div className="incident-board">
        {state.error && selected && (
          <Button small icon={ArrowLeft} onClick={() => go('monitor', 'incidents')}>
            All incidents
          </Button>
        )}
        <Load data={state}>
          {(data) =>
            data.focus ? (
              <Detail r={data.focus} rules={data.rules} />
            ) : route.id === 'rules' ? (
              <Rules data={data} />
            ) : (
              <Queue data={data} />
            )
          }
        </Load>
      </div>
    </div>
  )
}
