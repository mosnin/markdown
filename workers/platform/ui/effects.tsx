import { useState, type ReactNode } from 'react'
import { Plus, RefreshCw, Download, ScanSearch, ArrowUpRight } from 'lucide-react'
import { checkEffectProof } from '../shared/attest'
import { conditions, documentTargets } from '../shared/effect-types'
import { api, useApp, useNow, useRead, useRemote } from './use'
import { admins, type Row, number, capitalize, managed, short } from './types'
import {
  BackTo,
  Block,
  Button,
  Copy,
  Empty,
  Facts,
  Identifier,
  Load,
  PageTitle,
  Pager,
  Select,
  Status,
  When,
} from './parts'
import { Records } from './records'
import { downloadJson } from './lists'
const sources: Record<string, string> = {
  poggle: 'Poggle',
  admetos: 'Admetos graph',
  public_document: 'Public page',
}
function Verdict({ result }: { result: string }) {
  return (
    <Status
      state={
        result === 'verified'
          ? 'pass'
          : result === 'refuted'
            ? 'fail'
            : result === 'unknown'
              ? 'hold'
              : 'waiting'
      }
      label={result ? capitalize(result) : 'Unchecked'}
    />
  )
}
export default function Effects() {
  const { route } = useApp()
  return route.view === 'effect' && route.id ? (
    <Inspection key={route.id + ':' + (route.params.observation || '')} id={route.id} />
  ) : (
    <Overview />
  )
}
function Overview() {
  const { ws, project, go, catalog, route, open } = useApp()
  const retired = route.params.tab === 'retired',
    offset = Math.max(0, Number(route.params.at) || 0)
  const page = (at: number, tab = retired ? 'retired' : 'active') =>
    go('effects', undefined, { project: project?.id, tab, at: String(at) }, true)
  const result = useRead('effects', { project: project?.id, offset, retired })
  const manager = admins(ws.actor)
  return (
    <>
      <PageTitle
        title="Effect checks"
        meta="Check expected changes against their source. A matching state alone cannot tell you who caused it."
      >
        {manager && (
          <Button
            variant="primary"
            icon={Plus}
            disabled={!ws.projects.some((p) => p.status === 'active')}
            onClick={() => open('effectAction', { action: 'create', project: project?.id })}
          >
            New effect check
          </Button>
        )}
      </PageTitle>
      <div className="toolbar">
        <Select
          label="Condition state"
          value={retired ? 'retired' : 'active'}
          options={['active', 'retired']}
          change={(v) => page(0, v)}
        />
        {manager && (
          <Button variant="ghost" onClick={() => go('settings', 'connections', { scope: project?.id })}>
            Connections
          </Button>
        )}
      </div>
      <Load data={result}>
        {({ items, next }) => (
          <>
            {items.length ? (
              <Records
                items={items}
                heading="Condition"
                subject={(x) => x.name}
                summary={(x) => sources[x.source]}
                icon={() => <ScanSearch size={15} />}
                open={(x) => go('effect', x.id, { project: x.project })}
                columns={[
                  { name: 'Source', width: '16%', hide: 'desktop', show: (x) => sources[x.source] },
                  { name: 'Project', width: '19%', hide: 'tablet', show: (x) => catalog(x.project) },
                  { name: 'Latest result', width: '122px', show: (x) => <Verdict result={x.result} /> },
                  {
                    name: 'Checked',
                    width: '110px',
                    hide: 'tablet',
                    show: (x) => (x.checked ? <When at={x.checked} /> : '—'),
                  },
                ]}
              />
            ) : (
              <Empty
                icon={ScanSearch}
                title={retired ? 'No retired conditions' : 'No effect checks yet'}
                description={
                  retired
                    ? 'Previous checks stay available for review.'
                    : 'An administrator can approve a task status, record, message, deletion or page to check.'
                }
              />
            )}
            <Pager offset={offset} next={next} count={items.length} change={page} />
          </>
        )}
      </Load>
    </>
  )
}
function Inspection({ id }: { id: string }) {
  const [prior, pages] = useState<number[]>([])
  const result = useRead('effect', { id, limit: 8, before: prior.at(-1) })
  return (
    <Load data={result}>
      {(r) => (
        <Detail
          r={r}
          earlier={r.next ? () => pages([...prior, r.next]) : undefined}
          later={prior.length ? () => pages(prior.slice(0, -1)) : undefined}
        />
      )}
    </Load>
  )
}
function Detail({ r, earlier, later }: { r: Row; earlier?: () => void; later?: () => void }) {
  const { ws, route, catalog, open, go } = useApp()
  const now = useNow()
  const p = ws.projects.find((x) => x.id === r.project)
  const action = (action: string) =>
    open('effectAction', { action, rule: r, session: route.params.session })
  const choice = r.condition
  const url = documentTargets[choice.target as keyof typeof documentTargets]
  const selected = route.params.observation || r.latest
  const condition = conditions[choice.effect as keyof typeof conditions]
  const pin = { id: r.id, digest: r.digest }
  const active = r.state === 'active'
  const ready =
    active && p?.status === 'active' && !ws.policy.pause && r.available <= now && r.used < r.daily
  const wait = Math.max(0, Math.ceil((r.available - now) / 1000))
  const facts: [string, ReactNode][] = [
    ['Condition', condition],
    ['Source', sources[r.source]],
    [
      'Target',
      url ? (
        <a className="text-link read-target" href={url} target="_blank" rel="noreferrer">
          {url} <ArrowUpRight size={13} />
        </a>
      ) : (
        <span className="flex wrap">
          <code className="read-target">{choice.urn}</code>
          <Copy compact value={choice.urn} label="Copy target" />
        </span>
      ),
    ],
  ]
  if (choice.field)
    facts.push([
      'Expected field',
      <code className="read-target">
        {choice.field} = {String(choice.value)}
      </code>,
    ])
  if (url)
    facts.push([
      'Expected response',
      choice.contains ? 'HTTP 200 with “' + choice.contains + '”' : 'HTTP 200',
    ])
  if (choice.event_id) facts.push(['Occurrence', <Identifier id={choice.event_id} />])
  if (!url) facts.push(['Source update', choice.requireNewer ? 'After approval' : 'Any recorded time'])
  return (
    <div className="document">
      <PageTitle
        title={r.name}
        crumb={<BackTo fallback="effects" project={r.project} />}
        meta={
          <>
            <Status state={r.state} />
            <span>{catalog(r.project)}</span>
            <span>
              {number(r.number)} {r.number === 1 ? 'observation' : 'observations'}
            </span>
          </>
        }
      >
        {active && r.manage && (
          <Button variant="ghost" onClick={() => action('retire')}>
            Retire
          </Button>
        )}
        {active && managed(p, ws.actor) && (
          <Button onClick={() => open('suite', { project: r.project, pin })}>Use in standard</Button>
        )}
        {active && (
          <Button variant="primary" icon={ScanSearch} disabled={!ready} onClick={() => action('check')}>
            {wait ? 'Ready in ' + wait + 's' : 'Check source'}
          </Button>
        )}
      </PageTitle>
      {!active ? (
        <p className="banner">This condition was retired. Existing observations are historical.</p>
      ) : r.used >= r.daily ? (
        <p className="banner">The daily allowance is used. Checks resume at midnight UTC.</p>
      ) : ws.policy.pause || p?.status !== 'active' ? (
        <p className="banner">Resume the project and workspace to check the source.</p>
      ) : null}
      <div className="split-detail">
        <div className="sections">
          <Block title="Expected effect">
            <Facts items={facts} />
          </Block>
          {selected ? (
            <Signed key={selected} id={selected} r={r} />
          ) : (
            <Block title="Evidence">
              <p>Run the first check to record a signed observation. Missing evidence stays unknown.</p>
            </Block>
          )}
          {!!r.history.length && (
            <Block title="Observation history">
              <div className="effect-list">
                {r.history.map((x: Row) => (
                  <button
                    type="button"
                    key={x.id}
                    aria-current={x.id === selected ? 'true' : undefined}
                    onClick={() => go('effect', r.id, { project: r.project, observation: x.id }, true)}
                  >
                    <span>#{x.number}</span>
                    <Verdict result={x.result} />
                    <span>
                      <When full at={x.at} />
                    </span>
                    <code>{short(x.digest)}</code>
                  </button>
                ))}
              </div>
              {(earlier || later) && (
                <div className="flex">
                  <Button small disabled={!later} onClick={later}>
                    Newer
                  </Button>
                  <Button small disabled={!earlier} onClick={earlier}>
                    Older
                  </Button>
                </div>
              )}
            </Block>
          )}
        </div>
        <div className="sections">
          <Block title="Approval">
            <Facts
              items={[
                ['Condition ID', <Identifier id={r.id} />],
                ['Digest', <Identifier id={r.digest} />],
                ['Approver', <Identifier id={r.author} />],
                ['Approved', <When full at={r.created} />],
                ['Daily checks', number(r.used) + ' of ' + number(r.daily)],
                ['Valid for', number(r.ttl) + ' seconds'],
                ['Assignment', r.sessionOnly ? 'Required' : 'Optional'],
              ]}
            />
            <Copy label="Copy condition for agents" value={JSON.stringify(pin)} />
          </Block>
          <Block title="Reading a result">
            <p>
              Verified means the approved source matched at the time shown. Refuted means the source
              contradicted it. Unknown means there was too little evidence.
            </p>
            <p>
              For a task, run the check with your active session. The standard checks freshness again at
              submission.
            </p>
          </Block>
        </div>
      </div>
    </div>
  )
}
function Signed({ r, id }: { r: Row; id: string }) {
  const { ws, go } = useApp()
  const now = useNow()
  const signed = useRemote(
    async () => {
      const [response, keys] = await Promise.all([api.read('effect.proof', { id }), api.read('proof.key')])
      const proof = await checkEffectProof(response, keys.keys, {
        id,
        org: ws.actor.org,
        project: r.project,
        rule: r.id,
        digest: r.digest,
      })
      return { response, proof }
    },
    'obs:' + id + ':' + r.state + ':' + r.head,
    false,
  )
  return (
    <Block title="Signed observation">
      <Load data={signed}>
        {({ proof, response }) => {
          const record = response.record
          const fresh = proof.current && proof.expires > now
          return (
            <>
              <div className="effect-result">
                <Verdict result={proof.result} />
                <span>#{record.number}</span>
                <span>
                  <When full at={record.at} />
                </span>
              </div>
              {record.evidence.map((e: Row, i: number) => (
                <p key={i} className="read-target">
                  {e.detail}
                </p>
              ))}
              <Facts
                items={[
                  ['Signature', proof.expires > now ? 'Verified' : 'Verified at read time'],
                  ['Valid until', fresh ? <When at={proof.expires} full /> : 'Not current'],
                  ['Observation', <Identifier id={record.id} />],
                  ['Record digest', <Identifier id={proof.recordDigest as string} />],
                  ['Signing key', <Identifier id={proof.key} />],
                  [
                    'Assignment',
                    record.task ? (
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() => go('task', record.task, { project: r.project })}
                      >
                        Open task
                      </button>
                    ) : (
                      'Standalone'
                    ),
                  ],
                ]}
              />
              <div className="flex wrap">
                <Button small icon={RefreshCw} onClick={signed.reload}>
                  Verify again
                </Button>
                <Button small icon={Download} onClick={() => downloadJson(response, 'poggle-effect-' + id)}>
                  Export evidence
                </Button>
                {fresh && <Copy value={JSON.stringify({ observation: id })} label="Copy result" />}
              </div>
              <details className="effect-raw">
                <summary>Observed data and signed receipt</summary>
                <pre>{JSON.stringify(response, null, 2)}</pre>
              </details>
            </>
          )
        }}
      </Load>
    </Block>
  )
}
