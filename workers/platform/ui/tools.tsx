import { ArrowUpRight, ShieldCheck, Wrench } from 'lucide-react'
import { useApp, useNow, useRead } from './use'
import {
  BackTo,
  Block,
  Button,
  DataBlock,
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
import { type Row, capitalize } from './types'

const names: Record<string, string> = {
  pending: 'Needs review',
  started: 'In progress',
  reported: 'Reported',
  unknown: 'Uncertain',
  no_effect: 'No effect',
  confirmed: 'Confirmed',
}
function State({ state }: { state: string }) {
  return (
    <Status
      state={
        state === 'unknown'
          ? 'hold'
          : state === 'pending'
            ? 'review'
            : state === 'started'
              ? 'active'
              : state === 'confirmed'
                ? 'accepted'
                : state
      }
      label={names[state] || capitalize(state)}
    />
  )
}
export default function Tools() {
  const { route, project, go, catalog } = useApp()
  const offset = Math.max(0, Number(route.params.at) || 0),
    filter = route.params.tab ?? ''
  const single = route.view === 'tool' && route.id
  const data = useRead(
    single ? 'tool' : 'tools',
    single ? { id: route.id } : { project: project?.id, offset, state: filter || undefined },
  )
  const page = (at: number, tab = filter) =>
    go('tools', undefined, { project: project?.id, tab, at: String(at) }, true)
  if (single) return <Load data={data}>{(r) => <Detail r={r} key={r.id} />}</Load>
  return (
    <>
      <PageTitle
        title="Tool calls"
        meta="Review a runner’s proposed action and reconcile uncertain results."
      />
      <div className="toolbar">
        <Select
          label="Tool status"
          value={filter}
          change={(v) => page(0, v)}
          options={[
            ['', 'All calls'],
            ['attention', 'Needs attention'],
            ['active', 'Open calls'],
            ['pending', 'Needs review'],
            ['started', 'In progress'],
            'approved',
            'rejected',
            'reported',
            'confirmed',
            ['no_effect', 'No effect'],
            ['unknown', 'Uncertain'],
            'expired',
            'cancelled',
          ]}
        />
      </div>
      <Load data={data}>
        {({ items, next }) => (
          <>
            {items.length ? (
              <Records
                items={items}
                heading="Tool"
                icon={() => <Wrench size={15} />}
                open={(r) => go('tool', r.id, { project: r.project })}
                subject={(r) => r.tool}
                summary={(r) => r.title}
                columns={[
                  { name: 'Agent', width: '16%', hide: 'desktop', show: (r) => r.name },
                  { name: 'Project', width: '20%', hide: 'tablet', show: (r) => catalog(r.project) },
                  { name: 'Status', width: '138px', show: (r) => <State state={r.state} /> },
                  {
                    name: 'Updated',
                    width: '100px',
                    hide: 'hide-small',
                    right: true,
                    show: (r) => <When at={r.updated} />,
                  },
                ]}
              />
            ) : (
              <Empty
                icon={ShieldCheck}
                title={filter ? 'No matching calls' : 'No tool requests yet'}
                description="A runner with work and tool permissions can request an exact action on a live task. A separate project lead checks it before use."
              >
                <Button onClick={() => go('sessions')}>View sessions</Button>
              </Empty>
            )}
            <Pager offset={offset} count={items.length} next={next} change={page} />
          </>
        )}
      </Load>
    </>
  )
}
const description: Record<string, string> = {
  pending: 'An independent project lead must review the target, arguments and reason.',
  approved: 'The runner may take this approval once during its active lease.',
  rejected: 'The request was declined. A different action needs a new request.',
  expired: 'The approval window closed before the runner took this call.',
  cancelled: 'This request closed without authorization to start.',
  started:
    'The runner took this approval. Wait for the result. Never repeat the action using this receipt.',
  reported: 'The runner recorded a provider receipt. Verify the effect with the receiving product.',
  unknown:
    'An outcome is missing. Keep the task and its targets reserved. Check the original effect key with the provider.',
  confirmed: 'A project lead confirmed the effect at the receiving product.',
  no_effect: 'No effect was reported. Check the evidence before trying again.',
}
function Detail({ r }: { r: Row }) {
  const { catalog, go, open } = useApp()
  const now = useNow()
  const waiting = ['pending', 'approved'].includes(r.state),
    aged = waiting && (r.expired || now >= r.expires)
  const state = aged ? 'expired' : r.state
  const act = (kind: string) => open('toolDecision', { kind, r })
  const edited = r.originalDigest && r.digest !== r.originalDigest
  return (
    <div className="document">
      <PageTitle
        title={r.tool}
        crumb={<BackTo fallback="tools" project={r.project} />}
        meta={
          <>
            <State state={state} />
            <span>{catalog(r.project)}</span>
            <span>{r.name}</span>
            <span>v{r.version}</span>
          </>
        }
      >
        {r.can.reject && !aged && <Button onClick={() => act('reject')}>Reject request</Button>}
        {r.can.approve && !aged && (
          <Button variant="primary" onClick={() => act('approve')}>
            Approve once
          </Button>
        )}
        {r.can.resolve && (
          <Button variant="primary" onClick={() => act('resolve')}>
            Resolve outcome
          </Button>
        )}
      </PageTitle>
      <p className={state === 'unknown' ? 'banner warning' : 'run-guidance'}>{description[state]}</p>
      <div className="split-detail">
        <div className="sections">
          <Block title="Request">
            <button
              className="inline-link tool-target"
              onClick={() => go('task', r.task, { project: r.project, session: r.session })}
            >
              {r.title} <ArrowUpRight size={13} />
            </button>
            {r.target ? (
              <>
                <p className="prose">{r.reason}</p>
                <code className="tool-target">{r.target}</code>
              </>
            ) : (
              <p>Only the assigned runner and project leads can read the submitted arguments.</p>
            )}
            {r.arguments && (
              <DataBlock
                value={r.arguments}
                startOpen
                title={edited ? 'Original arguments' : 'Arguments'}
              />
            )}
          </Block>
          {r.decision && (
            <Block title={r.state === 'rejected' ? 'Rejection' : 'Approval'}>
              <p className="prose">{r.decision}</p>
              <small className="tool-target">
                {r.reviewer} · <When at={r.reviewed} full />
              </small>
              {edited && <DataBlock value={r.resolvedArguments} title="Approved arguments" startOpen />}
            </Block>
          )}
          {(r.evidence || r.resolution || r.effect) && (
            <Block title="Outcome">
              {r.evidence && <p className="prose">{r.evidence}</p>}
              {r.resolution && (
                <>
                  <p className="prose">{r.resolution}</p>
                  <small className="tool-target">
                    {r.resolver} · <When at={r.resolved} full />
                  </small>
                </>
              )}
              {r.effect && <DataBlock title="Provider receipt" startOpen value={r.effect} />}
            </Block>
          )}
        </div>
        <aside className="facts-panel">
          <Block title="Call details">
            <Facts
              items={[
                ['Effect key', <Identifier id={r.id} />],
                ['Session', <Identifier id={r.session} />],
                ['Runner', <Identifier id={r.requester} />],
                ['Task', <Identifier id={r.task} />],
                ['Requested', <When full at={r.created} />],
                [
                  waiting && !aged ? 'Time left' : 'Window end',
                  waiting && !aged ? (
                    Math.max(0, Math.ceil((r.expires - now) / 1000)) + 's'
                  ) : (
                    <When full at={r.expires} />
                  ),
                ],
                ['Started', r.started ? <When full at={r.started} /> : '—'],
                ['Reviewer', r.reviewer ? <Identifier id={r.reviewer} /> : '—'],
                ['Call digest', <Identifier id={r.digest} />],
              ]}
            />
          </Block>
          <p className="requirement">
            An approval permits the specified runner to request this action. The provider controls execution
            and access.
          </p>
        </aside>
      </div>
    </div>
  )
}
