import { Collection } from './collection'
import { IncidentBoard, MonitorTabs } from './incidents'
import { Economics, Outcomes, Pressure, pressureAlerts } from './health'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowUpRight, Clock, Download, History, RefreshCw, ShieldCheck } from 'lucide-react'
import { api, useApp, useRemote } from './use'
import {
  IconButton,
  Button,
  Block,
  Facts,
  Identifier,
  Load,
  PageTitle,
  Segments,
  Select,
  Subhead,
  When,
} from './parts'
import { capitalize, date, number, type Row } from './types'
import { downloadJson } from './lists'

const duration = (ms: number | null) => (ms == null ? '—' : number(ms) + ' ms')
function Breakdown({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section>
      <Subhead title={title} />
      {!rows.length ? (
        <p className="muted meta-note">Waiting for a complete observation window.</p>
      ) : (
        <div className="table-frame">
          <table className="list-table metrics">
            <thead>
              <tr>
                <th>{title === 'By channel' ? 'Channel' : 'Operation'}</th>
                <th>Calls</th>
                <th className="hide-small">Denied</th>
                <th className="tablet">Conflicts</th>
                <th className="tablet">Replays</th>
                <th>Errors</th>
                <th className="hide-small">Mean</th>
                <th>p95 ≤</th>
              </tr>
            </thead>
            <tbody>
              {rows
                .sort((a, b) => b.calls - a.calls)
                .map((r) => (
                  <tr key={r.name}>
                    <td className="subject">{r.name === 'mcp' ? 'MCP' : capitalize(r.name)}</td>
                    <td>{number(r.calls)}</td>
                    <td className="hide-small">{number(r.denied)}</td>
                    <td className="tablet">{number(r.conflicts)}</td>
                    <td className="tablet">{number(r.replays)}</td>
                    <td className={r.errors ? 'error' : ''}>{number(r.errors)}</td>
                    <td className="hide-small">{duration(r.average)}</td>
                    <td>{duration(r.p95UpperMs)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
function Traffic({ data }: { data: Row }) {
  const [field, set] = useState('calls')
  const [hover, select] = useState<number | null>(null)
  const { prefs } = useApp()
  const buckets = useMemo(() => {
    const step = data.group * 60000
    const start = Math.floor(data.since / step) * step
    const end = data.since + data.minutes * 60000
    const map = new Map<number, Row>(
      data.series.map((item: Row) => [Number(item.name), { ...item, ...item.signals }]),
    )
    const all: Row[] = []
    for (let stamp = start; stamp <= end && all.length < 150; stamp += step)
      all.push(map.get(stamp) || { name: String(stamp) })
    return all
  }, [data])
  const maximum = Math.max(1, ...buckets.map((r) => r[field] || 0))
  const current = hover != null ? buckets[hover] : buckets.findLast((x) => x[field] != null)
  const label = (r: Row) =>
    date(Number(r.name), prefs.timezone) +
    ' · ' +
    (r[field] == null
      ? 'No sample'
      : field === 'p95UpperMs'
        ? duration(r[field])
        : number(r[field]) + ' ' + field)
  return (
    <section>
      <Subhead title="Observed traffic">
        <Select
          label="Monitoring metric"
          options={[
            ['calls', 'Calls'],
            ['errors', 'Service errors'],
            ['denied', 'Denied requests'],
            ['replays', 'Replays'],
            ['p95UpperMs', 'p95 upper bound'],
            ['claims', 'Leases started'],
            ['submissions', 'Submissions'],
            ['passed', 'Verification passes'],
            ['failed', 'Verification failures'],
            ['expired', 'Expired leases'],
            ['completed', 'Workflows completed'],
            ['tokens', 'Reported tokens'],
            ['cents', 'Reported cents'],
            ['incidentsOpened', 'Incidents opened'],
            ['incidentsAcknowledged', 'Incidents acknowledged'],
            ['incidentsRecovered', 'Automatic recoveries'],
            ['incidentsResolved', 'Manual resolutions'],
            ['incidentsStopped', 'Ended on rule change'],
          ]}
          value={field}
          change={set}
        />
      </Subhead>
      <div
        className="latency-plot"
        role="group"
        aria-label="Observation windows"
        onMouseLeave={() => select(null)}
      >
        {buckets.map((r, i) => (
          <button
            key={r.name}
            type="button"
            aria-label={label(r)}
            onFocus={() => select(i)}
            onBlur={() => select(null)}
            onMouseEnter={() => select(i)}
            onClick={() => select(i)}
            aria-pressed={hover === i}
          >
            <span
              style={{
                height: r[field] ? Math.max(2, (100 * r[field]) / maximum) + '%' : '2px',
                background: r[field] ? 'var(--chart)' : 'var(--strong)',
              }}
            />
          </button>
        ))}
      </div>
      <div className="flex between wrap plot-caption">
        <small>{current ? label(current) : 'No sample'}</small>
        <small>{data.group} min intervals</small>
      </div>
    </section>
  )
}
function Report({ data: r }: { data: Row }) {
  const { channel, go } = useApp()
  const b = r.summary,
    q = r.queue
  const delayed = q.pending > 0 && (q.oldest ?? q.next) < Date.now() - 150000
  const reliable = r.collection?.status === 'matched'
  const warnings = [
    ...r.warnings,
    ...(r.collection?.status === 'review'
      ? ['Some telemetry receipts do not agree. Open Receipt comparison before using the totals.']
      : []),
    ...(r.collection?.status === 'waiting'
      ? ['Receipts are pending. Totals can change until delivery is complete.']
      : []),
    ...(r.collection?.status === 'unavailable' && !r.unavailable
      ? ['The complete receipt history could not be verified. Refresh the selected period.']
      : []),
    ...(q.live ? pressureAlerts(q.live) : []),
    ...(delayed
      ? ['A telemetry window is waiting for delivery. Check the queue and the last verified receipt.']
      : []),
  ]
  return (
    <>
      <div className="flex wrap between status-line">
        <span className={'inline ' + (warnings.length ? 'warning' : 'muted')}>
          {warnings.length ? (
            <AlertTriangle size={15} />
          ) : r.lastReceipt ? (
            <ShieldCheck size={15} />
          ) : (
            <Clock size={15} />
          )}
          {warnings.length
            ? number(warnings.length) + (warnings.length === 1 ? ' active warning' : ' active warnings')
            : r.lastReceipt
              ? 'Admetos received metrics'
              : 'Waiting for first receipt'}
        </span>
        <small className="inline">
          Last receipt {r.lastReceipt ? <When full at={r.lastReceipt} /> : '—'}
        </small>
      </div>
      {warnings.map((w) => (
        <div key={w} className="banner warning">
          {w}
        </div>
      ))}
      {!r.unavailable && (
        <div className="stat-line">
          <div>
            <span>Calls</span>
            <strong>{number(b.calls)}</strong>
          </div>
          <div>
            <span>Service errors</span>
            <strong>{number(b.errors)}</strong>
          </div>
          <div>
            <span>p95 upper bound</span>
            <strong>{duration(b.p95UpperMs)}</strong>
          </div>
          <div>
            <span>Replayed safely</span>
            <strong>{number(b.replays)}</strong>
          </div>
        </div>
      )}
      <Collection data={r.collection} />
      <div className="monitor-sections">
        {r.signals?.incidentsOpened > 0 ||
        r.signals?.incidentsAcknowledged > 0 ||
        r.signals?.incidentsRecovered > 0 ||
        r.signals?.incidentsResolved > 0 ||
        r.signals?.incidentsStopped > 0 ? (
          <Block
            title="Incident activity"
            description="Changes acknowledged by Admetos during this period. An incident can span more than one period."
          >
            <Facts
              items={[
                ['Opened', number(r.signals.incidentsOpened)],
                ['Acknowledged', number(r.signals.incidentsAcknowledged)],
                ['Recovered', number(r.signals.incidentsRecovered)],
                ['Resolved after review', number(r.signals.incidentsResolved)],
                ['Ended when disabled', number(r.signals.incidentsStopped)],
              ]}
            />
            <Button small onClick={() => go('monitor', 'incidents')}>
              Review incidents
            </Button>
          </Block>
        ) : null}
        {q.live && <Pressure live={q.live} />}
        {q.live && <Outcomes report={r} />}
        {!r.unavailable && (
          <>
            {r.series?.length > 0 ? (
              <Traffic data={r} />
            ) : (
              <p className="muted">
                Charts populate after Admetos confirms the first complete minute of requests.
              </p>
            )}
            {r.signals &&
              Object.keys(r.signals).length > 0 &&
              (reliable ? (
                <Economics signals={r.signals} />
              ) : (
                <p className="muted">Cost estimates resume when receipts for this period match.</p>
              ))}
            <Breakdown title="By channel" rows={[...r.channels]} />
            <Breakdown title="By operation" rows={[...r.operations]} />
          </>
        )}
        <Block
          title="Delivery and collection"
          description="Poggle groups counts and timings into minute windows. Admetos stores the aggregate, reads it back and returns a digest. Failed deliveries retry automatically."
        >
          <Facts
            items={[
              ['Workspace stream', <span className={'channel ' + channel}>{capitalize(channel)}</span>],
              ['Waiting for receipt', number(q.pending) + (q.pending === 1 ? ' window' : ' windows')],
              ['Oldest pending', q.oldest ? <When full at={q.oldest} /> : '—'],
              ['Delivery retries', number(q.attempts)],
              ['Next delivery', q.next ? <When full at={q.next} /> : 'Queue empty'],
              ['Last local acknowledgement', q.lastDelivery ? <When full at={q.lastDelivery} /> : '—'],
              ['Receipt digest', q.lastDigest ? <Identifier id={q.lastDigest} full /> : '—'],
              ['Denied calls', b ? number(b.denied) : '—'],
              ['Other client errors', b ? number(b.conflicts) : '—'],
              ['Mean duration', duration(b?.average)],
              ['Peak duration', duration(b?.peak)],
            ]}
          />
        </Block>
        <Block
          title="Coverage"
          description="Authenticated workspace calls are counted by channel, operation type and result. A batched command uses its request’s elapsed time. The p95 value is the upper edge of the measured latency bucket."
        >
          <p>
            Admetos keeps these metrics for 30 days. The windows contain no note bodies, outputs,
            credentials or raw workspace IDs. Authentication failures without a verified workspace stay
            outside this report.
          </p>
          <div className="flex wrap account-actions">
            <Button small icon={History} onClick={() => go('settings', 'audit')}>
              Access history
            </Button>
            <Button
              small
              variant="ghost"
              icon={ArrowUpRight}
              onClick={() => go('activity', undefined, { project: '' })}
            >
              Workspace activity
            </Button>
          </div>
        </Block>
      </div>
    </>
  )
}
export default function Monitoring() {
  const { route } = useApp()
  return route.id === 'rules' || route.id === 'incidents' ? <IncidentBoard /> : <Overview />
}
function Overview() {
  const { ws, revision, route, go } = useApp()
  const minutes = ['360', '1440'].includes(route.params.minutes ?? '') ? route.params.minutes! : '60'
  const slug = ws.actor.gateway?.slug
  const [live, auto] = useState(true)
  const source = useRemote(() => api.monitor(Number(minutes)), minutes, false)
  const [fresh, update] = useState<Row>()
  const revisionNow = useRef(revision)
  revisionNow.current = revision
  const server = source.data?.queue
  const latest = server && fresh && fresh.live.at > server.live.at ? fresh : server
  const current = source.data ? { ...source.data, queue: latest } : undefined
  // A burst of live changes refreshes only local pressure. Leave confirmed
  // history on its minute cadence and skip reads in hidden tabs.
  useEffect(() => {
    if (!live || !server?.live) return
    let active = true,
      inflight = false,
      last = revisionNow.current
    const timer = setInterval(async () => {
      if (inflight || last === revisionNow.current || document.hidden || !navigator.onLine) return
      inflight = true
      const from = revisionNow.current
      try {
        const value = await api.monitorLive()
        if (active) {
          update(value)
          last = from
        }
      } catch {
        if (active) {
          last = from
          source.reload()
        }
      } finally {
        inflight = false
      }
    }, 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [live, server])
  useEffect(() => {
    if (!live) return
    const tick = () => {
      if (!document.hidden && navigator.onLine) source.reload()
    }
    const clock = setInterval(tick, 60000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(clock)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [minutes, live])
  return (
    <div className="monitor">
      <PageTitle
        title="Monitoring"
        meta={
          <>
            <span>{ws.actor.workspace}</span>
            <span>/</span>
            {source.data?.source || 'Admetos telemetry'}
          </>
        }
      >
        {slug && (ws.actor.role === 'owner' || ws.actor.role === 'admin') && (
          <a
            className="btn"
            href={
              'https://admetos.si/dashboard/products/poggle?org=' +
              encodeURIComponent(slug) +
              '&view=health&minutes=' +
              minutes
            }
            rel="noreferrer"
            target="_blank"
          >
            Admetos health <ArrowUpRight size={14} aria-hidden />
          </a>
        )}
        <Button
          icon={Download}
          disabled={!source.data}
          onClick={() => downloadJson(current, 'poggle-metrics-' + Date.now())}
        >
          Export JSON
        </Button>
        <IconButton label="Refresh" icon={RefreshCw} onClick={source.reload} />
      </PageTitle>
      <MonitorTabs />
      <div className="flex wrap between">
        <Segments
          label="Monitoring window"
          value={minutes}
          options={[
            ['60', '1 hour'],
            ['360', '6 hours'],
            ['1440', '24 hours'],
          ]}
          change={(value) => go('monitor', undefined, { minutes: value }, true)}
        />
        <label className="check-line">
          <input type="checkbox" checked={live} onChange={(e) => auto(e.target.checked)} />
          Live updates
        </label>
      </div>
      <Load data={{ ...source, data: current }}>{(data) => <Report data={data} />}</Load>
    </div>
  )
}
