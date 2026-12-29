import { useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight, Plus, RefreshCw } from 'lucide-react'
import { topicNames } from '../shared/stream-events'
import { api, useApp, useRead, useRemote } from './use'
import { capitalize, number, type Row } from './types'
import {
  Block,
  Button,
  Empty,
  Field,
  Facts,
  Identifier,
  Load,
  ModalForm,
  Select,
  Status,
  When,
} from './parts'
import { useSubmit, val } from './forms'

export function Connections() {
  const { ws, project, route, go, open } = useApp()
  const [selected, choose] = useState(route.params.scope || project?.id || '')
  const p = ws.projects.find((p) => p.id === selected) ?? ws.projects[0]
  const access = useRemote(() => api.connections(), 'events:' + ws.actor.org, false)
  const slug = ws.actor.gateway?.slug
  if (!p)
    return (
      <Empty title="Create a project first" description="Each subscription follows one project.">
        <Button onClick={() => go('projects')}>Projects</Button>
        <Button onClick={() => go('settings', 'activation', { path: 'graph' })}>Service access</Button>
      </Empty>
    )
  return (
    <div className="settings-sections">
      <div className="flex between wrap">
        <Select
          label="Subscription project"
          value={p.id}
          change={choose}
          options={ws.projects.map((x) => [x.id, x.name])}
        />
        <div className="inline wrap">
          <Button onClick={() => go('settings', 'activation', { path: 'graph', scope: p.id })}>
            Service access
          </Button>
          <Button icon={RefreshCw} onClick={access.reload}>
            Check access
          </Button>
        </div>
      </div>
      <Block
        title="Admetos Events"
        description="Each workspace controls which products can exchange events. You choose what this project shares."
      >
        <Load data={access}>
          {(r) => (
            <>
              <div className="channel-list">
                <div>
                  <strong>Publish verification results</strong>
                  <Status
                    state={r.publish ? 'active' : 'inactive'}
                    label={r.publish ? 'Available' : 'Off'}
                  />
                </div>
                <div>
                  <strong>Read the work graph</strong>
                  <Status state={r.read ? 'active' : 'inactive'} label={r.read ? 'Available' : 'Off'} />
                </div>
              </div>
              {!r.configured ? (
                <p>Product registration is pending. You can connect a project agent now.</p>
              ) : (!r.publish || !r.read) && slug ? (
                <a
                  className="text-link"
                  target="_blank"
                  rel="noreferrer"
                  href={'https://admetos.si/install?app=poggle&org=' + encodeURIComponent(slug)}
                >
                  Review access in Admetos <ArrowUpRight size={14} />
                </a>
              ) : null}
            </>
          )}
        </Load>
      </Block>
      <Block
        title="Cross-product checks"
        description="Compare graph records with their sources. Review a read-only plan before handing it to a project agent."
      >
        <div className="source-entry">
          <Button onClick={() => open('sourcePlan', { project: p.id, urn: p.source ?? '' })}>
            Compare sources
          </Button>
          <a
            className="text-link"
            target="_blank"
            rel="noreferrer"
            href="https://docs.admetos.si/poggle/products"
          >
            Supported records <ArrowUpRight size={13} />
          </a>
        </div>
      </Block>
      <Subscriptions
        project={p.id}
        active={p.status === 'active'}
        bus={!!access.data?.publish}
        key={p.id}
      />
    </div>
  )
}
function Subscriptions({ project, active, bus }: { project: string; active: boolean; bus: boolean }) {
  const { open } = useApp()
  const [retired, choose] = useState(false),
    [after, step] = useState<string>()
  const list = useRead('streams', { project, retired, after })
  const [current, select] = useState('')
  const [local, saved] = useState<Record<string, Row>>({})
  const committed = (r: Row) => {
    saved((v) => ({ ...v, [r.id]: r }))
    list.reload()
  }
  return (
    <Block
      title="Event subscriptions"
      description="Only new activity is delivered. Each receiver confirms events in order. Private notes, prompts and outputs stay in Poggle."
    >
      <div className="flex wrap between stream-toolbar">
        <Select
          label="Subscription status"
          value={retired ? 'retired' : 'current'}
          change={(v) => {
            step(undefined)
            choose(v === 'retired')
            select('')
          }}
          options={['current', 'retired']}
        />
        <div className="flex wrap">
          <Button onClick={() => open('access', { project, receiver: true })} disabled={!active}>
            Connect receiver
          </Button>
          <Button
            variant="primary"
            icon={Plus}
            disabled={!active || retired || !list.data || list.data.items.length >= 32}
            onClick={() =>
              open('streamSettings', {
                project,
                bus: bus && !list.data?.items.some((r: Row) => r.destination === 'admetos'),
                action: 'create',
              })
            }
          >
            New subscription
          </Button>
        </div>
      </div>
      <Load data={list}>
        {(data) => (
          <>
            {data.items.length === 0 && (
              <Empty
                compact
                title={retired ? 'No retired subscriptions' : 'No subscriptions yet'}
                description={
                  !retired
                    ? 'Grant a project agent permission to receive batches, then subscribe it to one or more topics.'
                    : undefined
                }
              />
            )}
            {data.items.map((row: Row) => {
              const r = local[row.id]?.version > row.version ? local[row.id]! : row
              if ((r.state === 'retired') !== retired) return null
              const status =
                r.state !== 'active'
                  ? r.state
                  : r.paused
                    ? 'paused'
                    : r.inFlight
                      ? 'in flight'
                      : r.pending
                        ? r.ready
                          ? 'ready'
                          : 'retrying'
                        : 'active'
              const expanded = current === r.id
              const Toggle = expanded ? ChevronDown : ChevronRight
              return (
                <div className="stream-row" key={r.id}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={expanded ? 'subscription-' + r.id : undefined}
                    onClick={() => select(expanded ? '' : r.id)}
                  >
                    <Toggle size={15} />
                    <span>
                      <b>{r.name}</b>
                      <small>
                        {r.destination === 'admetos' ? 'Admetos' : 'Agent'} ·{' '}
                        {r.topics.map(capitalize).join(', ')}
                      </small>
                    </span>
                    <small>{number(r.delivered)} confirmed</small>
                    <Status state={r.state} label={capitalize(status)} />
                  </button>
                  {expanded && (
                    <div id={'subscription-' + r.id}>
                      <Facts
                        items={[
                          ['Subscription', <Identifier id={r.id} />],
                          ['Receiver', r.agent ? <Identifier id={r.agent} /> : 'Admetos Events'],
                          ['Last confirmation', r.confirmed ? <When full at={r.confirmed} /> : 'None'],
                          ['Cursor', number(r.cursor)],
                          ...(r.pending
                            ? ([
                                ['Attempts', number(r.attempts) + ' of 8'],
                                [
                                  r.inFlight ? 'Claim ends' : 'Next attempt',
                                  r.due ? <When full at={r.due} /> : 'On hold',
                                ],
                              ] as [string, any][])
                            : []),
                          ...(r.reason
                            ? ([['Last issue', capitalize(r.reason.replaceAll('_', ' '))]] as [
                                string,
                                string,
                              ][])
                            : []),
                        ]}
                      />
                      {r.state !== 'retired' && (
                        <div className="flex wrap">
                          <Button
                            onClick={() =>
                              open('streamSettings', {
                                r,
                                project,
                                committed,
                                action: r.state === 'active' ? 'pause' : 'resume',
                                bus,
                              })
                            }
                            disabled={
                              r.state !== 'active' && (!active || (r.destination === 'admetos' && !bus))
                            }
                          >
                            {r.state === 'active' ? 'Pause' : 'Resume'}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() =>
                              open('streamSettings', { r, project, committed, action: 'retire' })
                            }
                          >
                            Retire
                          </Button>
                        </div>
                      )}
                      {!!r.head && <Receipts id={r.id} bus={!r.agent} />}
                    </div>
                  )}
                </div>
              )
            })}
            {!!(after || data.next) && (
              <div className="flex wrap">
                {after && <Button onClick={() => step(undefined)}>First page</Button>}
                {data.next && <Button onClick={() => step(data.next)}>Next page</Button>}
              </div>
            )}
          </>
        )}
      </Load>
    </Block>
  )
}
function Receipts({ id, bus }: { id: string; bus: boolean }) {
  const [before, step] = useState<number>()
  const data = useRead('stream', { id, before, limit: 4 })
  return (
    <Load data={data}>
      {(r) => (
        <div className="stream-receipts">
          <h3>{bus ? 'Admetos receipts' : 'Receiver reports'}</h3>
          {!bus && (
            <p>
              Confirmation records what the agent reported. Check the destination separately for any
              resulting action.
            </p>
          )}
          {r.receipts.map((x: Row) => (
            <div key={x.head} className="flex between wrap">
              <When full at={x.at} />
              <span>
                {number(x.accepted.length)} {x.accepted.length === 1 ? 'event' : 'events'}
              </span>
              <Identifier id={x.head} />
            </div>
          ))}
          <div className="flex wrap">
            {before && (
              <Button small onClick={() => step(undefined)}>
                Latest
              </Button>
            )}
            {r.next && (
              <Button small onClick={() => step(r.next)}>
                Older receipts
              </Button>
            )}
          </div>
        </div>
      )}
    </Load>
  )
}
function Receiver({ project, agent }: { project: string; agent?: string }) {
  const [before, step] = useState<number>()
  const data = useRemote(
    () => api.grants('list', { receivers: true, project, before }),
    'receivers:' + project + ':' + (before || ''),
    false,
  )
  return (
    <div className="full">
      <Load data={data}>
        {(page) => {
          const grants = page.items.filter(
            (g: Row) =>
              g.project === project &&
              !g.revoked &&
              g.expires > Date.now() &&
              g.permissions.includes('deliver'),
          )
          return (
            <>
              <Field
                wide
                label="Delivery grant"
                hint={
                  !grants.length
                    ? 'No eligible grants on this page. Connect a receiver with delivery permission.'
                    : 'Confirm the project and receiver. An agent with this grant can also read project records.'
                }
              >
                <select
                  name="agent"
                  required
                  defaultValue={grants.some((g: Row) => g.actor === agent) ? agent : ''}
                >
                  <option value="" disabled>
                    Choose an agent
                  </option>
                  {grants.map((g: Row) => (
                    <option key={g.actor} value={g.actor}>
                      {g.name} · {g.id.slice(-8)}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="flex wrap">
                {before && (
                  <Button small onClick={() => step(undefined)}>
                    Recent grants
                  </Button>
                )}
                {page.next && (
                  <Button small onClick={() => step(page.next)}>
                    More grants
                  </Button>
                )}
              </div>
            </>
          )
        }}
      </Load>
    </div>
  )
}
export function SubscriptionDialog({ data }: { data: Row }) {
  const { project, r, action, bus } = data
  const { catalog } = useApp()
  const [destination, change] = useState(r?.destination || 'consumer')
  const { send, done } = useSubmit()
  const create = action === 'create',
    resume = action === 'resume',
    retire = action === 'retire'
  const host = destination === 'admetos'
  const title = create ? 'New subscription' : capitalize(action) + ' subscription'
  return (
    <ModalForm
      title={title}
      description={
        create ? catalog(project) + ' · Start with future changes.' : r.name + ' · ' + catalog(project)
      }
      danger={retire}
      action={create ? 'Subscribe' : capitalize(action) + ' subscription'}
      submit={async (f) => {
        const topics = f.getAll('topics').map(String)
        const agent = val(f, 'agent')
        if ((create || resume) && !host && !agent) throw Error('Choose a delivery grant for this project.')
        if (create && !host && !topics.length) throw Error('Select at least one topic.')
        const changed = await send(
          'stream.configure',
          create
            ? {
                project,
                action,
                name: val(f, 'name'),
                destination,
                agent,
                topics: host ? ['verification'] : topics,
              }
            : { id: r.id, expected: r.version, action, agent },
        )
        data.committed?.(changed)
        done(
          create
            ? 'Subscription created'
            : resume
              ? 'Subscription resumed'
              : retire
                ? 'Subscription retired'
                : 'Subscription paused',
        )
      }}
    >
      {create && (
        <>
          <Field label="Subscription name" wide>
            <input required name="name" maxLength={80} placeholder="Release updates" />
          </Field>
          <Field
            label="Destination"
            wide
            hint={
              bus
                ? undefined
                : 'Admetos requires publishing access and allows one subscription per project.'
            }
          >
            <select value={destination} onChange={(e) => change(e.target.value)}>
              <option value="consumer">Project agent</option>
              <option value="admetos" disabled={!bus}>
                Admetos Events
              </option>
            </select>
          </Field>
        </>
      )}
      {(create || resume) && !host && <Receiver project={project} agent={r?.agent} />}
      {create && !host && (
        <Field wide label="Topics">
          <div className="topic-grid">
            {topicNames.map((t) => (
              <label className="check-line" key={t}>
                <input type="checkbox" name="topics" value={t} defaultChecked={t === 'work'} />
                {capitalize(t)}
              </label>
            ))}
          </div>
        </Field>
      )}
      {(create || resume) && host && (
        <label className="check-line full">
          <input type="checkbox" required />
          Share task and run identifiers, suite name, time and pass or fail outcome with Admetos. Other
          authorized products can read these events.
        </label>
      )}
      {resume && (
        <p className="full">
          Resume from the last confirmed event. The receiver must ignore duplicate IDs, including deliveries
          started before the pause.
        </p>
      )}
      {!create && !resume && (
        <p className="full">
          {retire
            ? 'This permanently stops delivery and discards pending batches. Confirmation history is retained.'
            : 'Pending events will wait for you to resume. A batch already sent may still reach its receiver.'}
        </p>
      )}
    </ModalForm>
  )
}
