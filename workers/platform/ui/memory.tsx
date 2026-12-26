import { useEffect } from 'react'
import { ArrowLeft, ArrowRight, FileSearch, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { Button, Empty, Identifier, Load, PageTitle, Subhead, When } from './parts'
import { useApp, useRead } from './use'
import { capitalize, type Row } from './types'

export default function History() {
  const { route, go } = useApp()
  const { id, params: p } = route
  const where = p.around
    ? { around: Number(p.around) }
    : p.before
      ? { before: Number(p.before) }
      : p.after
        ? { after: Number(p.after) }
        : {}
  const result = useRead('transcript', { session: id, ...where, budget: 16384, limit: 16 })
  const expiry = Math.min(...(result.data?.items ?? []).map((x: Row) => x.expires))
  useEffect(() => {
    if (!Number.isFinite(expiry)) return
    const timer = setTimeout(
      () => result.reload(),
      Math.min(86400000, Math.max(1000, expiry - Date.now() + 250)),
    )
    return () => clearTimeout(timer)
  }, [expiry, result.data])
  if (result.error)
    return (
      <Empty title="Session history unavailable" description={result.error}>
        {id && (p.around || p.after || p.before) && (
          <Button onClick={() => go('transcript', id)}>Latest entries</Button>
        )}
        <Button onClick={() => go('sessions')}>All sessions</Button>
      </Empty>
    )
  return <Load data={result}>{(r) => <Log r={r} />}</Load>
}
function Log({ r }: { r: Row }) {
  const { route, go, open, catalog } = useApp()
  const page = (arg: Row = {}) => go('transcript', r.session, { project: r.project, ...arg }, true)
  const project = catalog(r.project)
  const focus = Number(route.params.around)
  const disabled = r.policy.mode === 'off'
  const settings = (
    <Button icon={SlidersHorizontal} onClick={() => open('historyPolicy', { project: r.project })}>
      History settings
    </Button>
  )
  return (
    <div className="document history-document">
      <PageTitle
        title="Session history"
        crumb={
          <button
            type="button"
            className="inline-link log-link"
            onClick={() => go('task', r.task, { project: r.project, session: r.session })}
          >
            <ArrowLeft size={13} />
            {r.title}
          </button>
        }
        meta={
          <>
            {project}
            <span>·</span>
            {r.name}
            <Identifier id={r.session} />
          </>
        }
      >
        <Button icon={FileSearch} onClick={() => open('recall', { project: r.project })}>
          Find by file
        </Button>
        {r.can.manage && settings}
        {r.can.append && (
          <Button variant="primary" icon={Plus} onClick={() => open('record', { r })}>
            Add entry
          </Button>
        )}
      </PageTitle>
      <Subhead title="Shared entries" count={r.count}>
        {r.before && (
          <Button small icon={ArrowLeft} onClick={() => page({ before: String(r.before) })}>
            Earlier
          </Button>
        )}
        {r.after && (
          <Button small icon={ArrowRight} onClick={() => page({ after: String(r.after) })}>
            Later
          </Button>
        )}
        {(r.after || focus > 0 || route.params.after) && (
          <Button small variant="ghost" onClick={() => page()}>
            Latest
          </Button>
        )}
      </Subhead>
      {!r.count ? (
        <Empty
          title={r.sealed ? 'History erased' : disabled ? 'Session history is off' : 'No shared entries'}
          description={
            r.sealed
              ? 'This log is closed. Checkpoints and verification records remain on the task.'
              : disabled
                ? r.can.manage
                  ? 'Enable selected summaries or excerpts in history settings. Each entry is shared with the project.'
                  : 'Only a project owner or workspace administrator can enable it.'
                : 'Only the assigned worker can add selected entries during an active session.'
          }
        />
      ) : (
        r.items.map((x: Row) => (
          <article key={x.seq} className="log-entry" data-focus={x.seq === focus || undefined}>
            <div className="log-position">
              <button
                type="button"
                className="inline-link"
                title="Show nearby entries"
                onClick={() => page({ around: String(x.seq) })}
              >
                #{x.seq}
              </button>
            </div>
            <div className="log-body">
              <div className="flex wrap">
                <b>{capitalize(x.kind.replaceAll('_', ' '))}</b>
                <small>
                  <When at={x.at} full />
                </small>
              </div>
              <p className="prose">{x.text}</p>
              {!!x.files?.length && (
                <div className="flex wrap">
                  {x.files.map((path: string) => (
                    <button
                      key={path}
                      type="button"
                      className="log-file"
                      title="Find related decisions"
                      onClick={() => open('recall', { project: r.project, path })}
                    >
                      {path}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <small className="log-expiry">
              Expires <When at={x.expires} />
            </small>
          </article>
        ))
      )}
      {r.count > 0 && (
        <div className="log-footer flex wrap between">
          <small>
            {disabled
              ? 'New entries are off.'
              : r.policy.mode === 'decisions'
                ? 'Summaries and file notes'
                : 'Summaries, file notes and selected excerpts'}{' '}
            · {r.items.length} shown
          </small>
          {r.can.erase && (
            <Button small variant="ghost" icon={Trash2} onClick={() => open('eraseHistory', { r })}>
              Erase history
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
