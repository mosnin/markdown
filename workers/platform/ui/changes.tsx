import { useState } from 'react'
import { FileText, GitPullRequest, MessageSquare, Settings2, Check, Undo2, ArrowRight } from 'lucide-react'
import { useApp, useRead } from './use'
import {
  BackTo,
  Button,
  Empty,
  Identifier,
  Load,
  PageTitle,
  Pager,
  Segments,
  Status,
  Subhead,
  When,
} from './parts'
import { Records } from './records'
import { type Row } from './types'
import { Markdown, Comparison } from './note'

export default function Changes() {
  const { route } = useApp()
  return route.view === 'change' && route.id ? <Review id={route.id} key={route.id} /> : <Queue />
}
function ProjectRules({ id }: { id: string }) {
  const result = useRead('change.policy', { project: id }),
    { open } = useApp()
  return (
    <Load data={result}>
      {(r) =>
        r.manager ? (
          <Button icon={Settings2} onClick={() => open('rules', r)}>
            Review rules
          </Button>
        ) : (
          <small>{r.protected ? 'Review required' : 'Direct edits allowed'}</small>
        )
      }
    </Load>
  )
}
function Queue() {
  const { go, project, catalog, route } = useApp()
  const { note, tab, at } = route.params,
    offset = Math.max(Number.parseInt(at || '0', 10) || 0, 0)
  const filter = ['all', 'pending', 'promoted', 'returned'].includes(tab || '') ? tab! : 'pending'
  const changes = useRead('changes', {
    project: project?.id,
    note,
    state: filter === 'all' ? undefined : filter,
    offset,
  })
  const page = (tab: string, offset: number) =>
    go('changes', undefined, { project: project?.id, note, tab, at: String(offset) }, true)
  return (
    <>
      <PageTitle
        title="Changes"
        meta={
          note
            ? 'Proposals for the selected note.'
            : 'Review proposed revisions before they affect shared work.'
        }
        crumb={note ? <BackTo fallback="note" id={note} project={project?.id} /> : undefined}
      >
        {project && project.status === 'active' && <ProjectRules id={project.id} />}
        <Button icon={FileText} onClick={() => go('notes')}>
          Open notes
        </Button>
      </PageTitle>
      <div className="flex wrap between change-tools">
        <Segments
          label="Change state"
          value={filter}
          options={['pending', ['promoted', 'Published'], 'returned', 'all']}
          change={(v) => page(v, 0)}
        />
        {note && (
          <Button
            variant="ghost"
            small
            onClick={() => go('changes', undefined, { project: project?.id, tab: filter })}
          >
            Clear note filter
          </Button>
        )}
      </div>
      <Load data={changes}>
        {({ items, next }) => (
          <>
            {items.length ? (
              <Records
                items={items}
                heading="Proposal"
                open={(r) => go('change', r.id, { project: r.project })}
                subject={(r) => r.title}
                icon={() => <GitPullRequest size={14} />}
                summary={(r) => r.count + ' notes · ' + r.approvals + '/' + r.quorum + ' approvals'}
                columns={[
                  { name: 'Project', width: '20%', hide: 'tablet', show: (r) => catalog(r.project) },
                  { name: 'Notes', width: '10%', hide: 'desktop', show: (r) => r.count },
                  {
                    name: 'Approvals',
                    width: '13%',
                    hide: 'hide-small',
                    show: (r) => r.approvals + ' / ' + r.quorum,
                  },
                  { name: 'State', width: '114px', show: (r) => <Status state={r.state} /> },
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
                title={filter === 'pending' ? 'No changes waiting for review' : 'No matching proposals'}
                icon={GitPullRequest}
                description={
                  project
                    ? 'Open a shared note and choose Propose change. You can include multiple notes.'
                    : 'Choose a project to review its rules, or open a shared note to propose a change.'
                }
              >
                <Button onClick={() => go('notes')}>Browse notes</Button>
              </Empty>
            )}
            <Pager next={next} offset={offset} change={(n) => page(filter, n)} count={items.length} />
          </>
        )}
      </Load>
    </>
  )
}
function Review({ id }: { id: string }) {
  const [before, page] = useState<number>()
  const result = useRead('change', { id, before })
  return <Load data={result}>{(r) => <Branch r={r} page={page} before={before} />}</Load>
}
const eventNames: Record<string, string> = {
  requested: 'Requested review',
  approve: 'Approved',
  return: 'Requested changes',
  comment: 'Commented',
  promote: 'Published',
  withdraw: 'Withdrew',
  undone: 'Reversed',
}
function Branch({ r, page, before }: { r: Row; page: (n?: number) => void; before?: number }) {
  const { go, catalog, open } = useApp()
  const [selection, set] = useState<string>()
  const choice = r.items.find((n: Row) => n.note === selection) || r.items[0]
  const command = (action: string) => open('vote', { change: r, action })
  const actions = r.can
  return (
    <>
      <PageTitle
        title={r.title}
        crumb={<BackTo fallback="changes" project={r.project} />}
        meta={
          <>
            <Status state={r.state} />
            <span>{catalog(r.project)}</span>
            <span>
              {r.approvals} of {r.quorum} approvals
            </span>
            <When at={r.created} />
          </>
        }
      >
        {actions.return && <Button onClick={() => command('return')}>Request changes</Button>}
        {actions.approve && (
          <Button variant="primary" icon={Check} onClick={() => command('approve')}>
            Approve change
          </Button>
        )}
        {actions.promote && (
          <Button variant="primary" icon={ArrowRight} onClick={() => command('promote')}>
            Publish change
          </Button>
        )}
        {actions.undo && (
          <Button icon={Undo2} onClick={() => command('undo')}>
            Propose undo
          </Button>
        )}
        {actions.withdraw && <Button onClick={() => command('withdraw')}>Withdraw</Button>}
      </PageTitle>
      {r.inverseOf && (
        <Button
          variant="ghost"
          icon={Undo2}
          onClick={() => go('change', r.inverseOf, { project: r.project })}
        >
          View original change
        </Button>
      )}
      {r.conflicts.length > 0 && ['open', 'approved'].includes(r.state) && (
        <div className="banner warning">
          <b>Publication blocked</b>
          <p>{r.conflicts.join(' ')}</p>
          <p>Review the current notes and submit a new proposal.</p>
        </div>
      )}
      <div className="split-detail">
        <div className="sections">
          <div>
            <Subhead title="Reason" />
            <p className="prose">{r.reason}</p>
          </div>
          <div>
            <Subhead title="Proposed revisions" count={r.items.length} />
            <div className="change-files">
              {r.items.map((x: Row) => (
                <button
                  key={x.note}
                  type="button"
                  aria-current={x.note === choice.note ? 'true' : undefined}
                  onClick={() => set(x.note)}
                >
                  <FileText size={14} />
                  <span>{x.title}</span>
                  <small>
                    v{x.base} → v{x.base + 1}
                  </small>
                  {x.verdict && <Status state={x.verdict} />}
                </button>
              ))}
            </div>
            <Preview id={r.id} choice={choice} project={r.project} key={choice.note} />
          </div>
          <div>
            <Subhead title="Review history">
              {actions.comment && (
                <Button small icon={MessageSquare} onClick={() => command('comment')}>
                  Comment
                </Button>
              )}
            </Subhead>
            {r.history.map((x: Row) => (
              <div key={x.version} className="change-log">
                <div className="flex wrap between">
                  <span>
                    {x.name} · {eventNames[x.action]}
                  </span>
                  <When at={x.created} />
                </div>
                {x.action === 'undone' ? (
                  <Button
                    variant="ghost"
                    small
                    onClick={() => go('change', x.reason, { project: r.project })}
                  >
                    View reversal
                  </Button>
                ) : (
                  x.action !== 'requested' && <p className="prose">{x.reason}</p>
                )}
              </div>
            ))}
            <div className="flex wrap">
              {before && (
                <Button small variant="ghost" onClick={() => page()}>
                  Latest activity
                </Button>
              )}
              {r.before && (
                <Button small variant="ghost" onClick={() => page(r.before)}>
                  Older activity
                </Button>
              )}
            </div>
          </div>
        </div>
        <aside className="context-rail">
          <Subhead title="Review details" />
          <div className="rail-facts">
            <div>
              <small>Proposed by</small>
              {r.authorName && <span>{r.authorName}</span>}
              <Identifier id={r.actor} full />
            </div>
            <div>
              <small>Approval threshold</small>
              <span>
                {r.quorum} independent {r.quorum === 1 ? 'reviewer' : 'reviewers'}
              </span>
            </div>
            <div>
              <small>Required standard</small>
              {r.gate ? (
                <button
                  className="inline-link"
                  onClick={() =>
                    go('suite', r.gate, { version: String(r.gateVersion), project: r.project })
                  }
                >
                  {r.gate} · v{r.gateVersion}
                </button>
              ) : (
                <span>Independent review only</span>
              )}
            </div>
            <div>
              <small>Change ID</small>
              <Identifier id={r.id} full />
            </div>
            <div>
              <small>Proposal digest</small>
              <Identifier id={r.digest} full />
            </div>
          </div>
        </aside>
      </div>
    </>
  )
}
function Preview({ choice: x, id, project }: { choice: Row; id: string; project: string }) {
  const [mode, set] = useState('compare'),
    { go } = useApp()
  const result = useRead('change', { id, note: x.note, limit: 1 }, false)
  return (
    <Load data={result}>
      {({ preview }) => (
        <>
          <div className="flex wrap between change-preview">
            <Segments label="Review view" value={mode} options={['compare', 'preview']} change={set} />
            <div className="flex wrap">
              {x.run && (
                <Button variant="ghost" small onClick={() => go('run', x.run, { project })}>
                  Check result
                </Button>
              )}
              <Button variant="ghost" small onClick={() => go('note', x.note, { project })}>
                Open note · v{x.current}
              </Button>
            </div>
          </div>
          {mode === 'compare' ? (
            <Comparison
              first={{ ...preview, version: x.base + 1 + ' proposed', id: x.note }}
              version={x.base}
            />
          ) : (
            <Markdown text={preview.body} />
          )}
        </>
      )}
    </Load>
  )
}
