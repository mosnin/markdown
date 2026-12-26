import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowUpRight, Clock, Download, History, RefreshCw, ShieldCheck } from 'lucide-react'
import { api, useApp, useRemote } from './use'
import { Button, Block, Facts, Identifier, Load, PageTitle, Segments, Select, Subhead, When } from './parts'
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
    const map = new Map<number, Row>(data.series.map((item: Row) => [Number(item.name), item]))
    const all: Row[] = []
    for (let stamp = start; stamp <= end && all.length < 150; stamp += step)
      all.push(map.get(stamp) || { name: String(stamp) })
    return all
  }, [data])
  const maximum = Math.max(1, ...buckets.map((r) => r[field] || 0))
  const current = hover != null ? buckets[hover] : buckets.findLast((x) => x.calls)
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
  const delayed = q.pending > 0 && q.next < Date.now() - 90000
  const warnings = [
    ...r.warnings,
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
            ? number(warnings.length) + ' active warnings'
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
      <div className="monitor-sections">
        {r.series?.length > 0 ? (
          <Traffic data={r} />
        ) : (
          <p className="muted">
            Charts populate after Admetos confirms the first complete minute of requests.
          </p>
        )}
        <Breakdown title="By channel" rows={[...r.channels]} />
        <Breakdown title="By operation" rows={[...r.operations]} />
        <Block
          title="Delivery and collection"
          description="Poggle groups counts and timings into minute windows. Admetos stores the aggregate, reads it back and returns a digest. Failed deliveries retry automatically."
        >
          <Facts
            items={[
              ['Workspace stream', <span className={'channel ' + channel}>{capitalize(channel)}</span>],
              ['Waiting for receipt', number(q.pending) + ' windows'],
              ['Next delivery', q.next ? <When full at={q.next} /> : 'Queue empty'],
              ['Last local acknowledgement', q.lastDelivery ? <When full at={q.lastDelivery} /> : '—'],
              ['Receipt digest', q.lastDigest ? <Identifier id={q.lastDigest} full /> : '—'],
              ['Denied calls', number(b.denied)],
              ['Other client errors', number(b.conflicts)],
              ['Mean duration', duration(b.average)],
              ['Peak duration', duration(b.peak)],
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
  const { ws } = useApp()
  const [minutes, set] = useState('60'),
    [live, auto] = useState(true)
  const source = useRemote(() => api.monitor(Number(minutes)), minutes, false)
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
        <Button
          icon={Download}
          disabled={!source.data}
          onClick={() => downloadJson(source.data, 'poggle-metrics-' + Date.now())}
        >
          Export JSON
        </Button>
        <Button icon={RefreshCw} onClick={source.reload}>
          Refresh
        </Button>
      </PageTitle>
      <div className="flex wrap between">
        <Segments
          label="Monitoring window"
          value={minutes}
          options={[
            ['60', '1 hour'],
            ['360', '6 hours'],
            ['1440', '24 hours'],
          ]}
          change={set}
        />
        <label className="check-line">
          <input type="checkbox" checked={live} onChange={(e) => auto(e.target.checked)} />
          Refresh every minute
        </label>
      </div>
      <Load data={source}>{(data) => <Report data={data} />}</Load>
    </div>
  )
}
