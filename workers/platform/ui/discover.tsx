import { sourceIcon } from './source-text'
import { useEffect, useState, useRef } from 'react'
import { ArrowUpRight, ListChecks, MessageSquareText, Search, SlidersHorizontal } from 'lucide-react'
import { api, useApp, useRead, useRemote } from './use'
import { Button, Empty, Load, PageTitle, SearchBox, Select, Status, Subhead, When } from './parts'
import { capitalize, type Row } from './types'

export default function Discover() {
  const { ws, project, go } = useApp()
  const p = project ?? ws.projects[0]
  if (!p)
    return (
      <Empty title="No projects to search">
        <Button onClick={() => go('projects')}>Projects</Button>
      </Empty>
    )
  return <ProjectSearch key={p.id} project={p.id} />
}
const unavailable: Record<string, string> = {
  cache_miss: 'The cached query expired. Submit it again for meaning search.',
  unavailable: 'Meaning search is temporarily unavailable.',
  limit: 'The daily input limit has been reached.',
  off: 'Meaning search is off.',
  restricted: 'This connection can use text search only.',
  filtered: 'The query was withheld from the model.',
  not_indexed: 'There are no indexed notes yet.',
  notes_only: 'Only shared notes are indexed by meaning.',
}
function ProjectSearch({ project }: { project: string }) {
  const { ws, go, queryDraft } = useApp()
  const [q, edit] = useState(queryDraft.current),
    [kind, setKind] = useState('all'),
    [mode, setMode] = useState('terms')
  const [request, submit] = useState<Row>(),
    [run, tick] = useState(0)
  useEffect(() => {
    queryDraft.current = ''
  }, [queryDraft])
  const status = useRead('search.status', { project })
  const canAsk = status.data?.allowed && (kind === 'note' || kind === 'all')
  const queryMode = mode === 'hybrid' && !canAsk ? 'terms' : mode
  const matches = request?.q === q.trim() && request?.mode === queryMode && request?.kind === kind
  useEffect(() => {
    if (request && !matches) submit(undefined)
  }, [request, matches])
  return (
    <div className="document">
      <PageTitle
        title="Project search"
        meta="Search current tasks, shared sources and selected session entries."
      >
        <Button icon={SlidersHorizontal} onClick={() => go('settings', 'context', { scope: project })}>
          Project context
        </Button>
      </PageTitle>
      <form
        className="search-filters"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) {
            submit({ q: q.trim(), kind, project, mode: queryMode, limit: 20, budget: 8000 })
            tick((n) => n + 1)
          }
        }}
      >
        <SearchBox value={q} set={(v) => edit(v.slice(0, 192))} placeholder="Search this project" focus />
        <Button type="submit" icon={Search} variant="primary" disabled={!q.trim()}>
          Search
        </Button>
        <div className="flex wrap">
          <Select
            label="Search project"
            value={project}
            options={ws.projects.map((x) => [x.id, x.name])}
            change={(id) => go('find', undefined, { project: id })}
          />
          <Select
            label="Content type"
            value={kind}
            options={[
              ['all', 'All content'],
              ['task', 'Tasks'],
              ['note', 'Notes'],
              ['file', 'Files'],
              ['skill', 'Skills'],
              ['agent', 'Agent profiles'],
              ['entry', 'Session entries'],
            ]}
            change={(v) => {
              setKind(v)
              if (v !== 'all' && v !== 'note' && mode === 'hybrid') setMode('terms')
            }}
          />
          <Select
            label="Match"
            value={queryMode}
            change={setMode}
            options={[
              ['terms', 'All words'],
              ['phrase', 'Exact phrase'],
              ['any', 'Any word'],
              ...(canAsk ? [['hybrid', 'Meaning and text'] as [string, string]] : []),
            ]}
          />
        </div>
      </form>
      <Load data={status}>
        {(s) => (
          <div className="search-hint">
            {queryMode === 'hybrid' ? (
              <>
                Cloudflare Workers AI will process this query. Meaning search covers {s.indexed} of{' '}
                {s.notes} shared notes. Other records use text only.
              </>
            ) : s.backfill ? (
              'The text index is catching up. Some older results may be missing.'
            ) : s.enabled && s.allowed ? (
              'Text search stays in the workspace. Choose Meaning and text to include related notes.'
            ) : (
              'Text search stays in the workspace.'
            )}
          </div>
        )}
      </Load>
      {request && matches ? (
        <Results key={run} request={request} />
      ) : (
        <Empty
          icon={Search}
          title="Search the project"
          description="Use up to 16 words. Choose a content type or search for an exact phrase."
        />
      )}
    </div>
  )
}
function Results({ request }: { request: Row }) {
  const { go } = useApp()
  const sent = useRef(false)
  const remote = useRemote(() => {
    const cacheOnly = sent.current
    sent.current = true
    return api.read<Row>('search', { ...request, cacheOnly })
  }, JSON.stringify(request))
  const earliest = Math.min(...(remote.data?.items || []).map((x: Row) => x.expires || Infinity))
  useEffect(() => {
    if (!Number.isFinite(earliest)) return
    const id = setTimeout(remote.reload, Math.max(500, Math.min(86400000, earliest - Date.now() + 200)))
    return () => clearTimeout(id)
  }, [earliest, remote.data])
  const open = (item: Row) => {
    const p = { project: request.project }
    if (item.kind === 'entry') go('transcript', item.id, { ...p, around: String(item.seq) })
    else go(item.kind === 'task' ? 'task' : 'note', item.id, p)
  }
  return (
    <Load data={remote}>
      {(r) => (
        <>
          {r.semantic && r.semantic !== 'ready' && (
            <div className="banner warning">{unavailable[r.semantic]} Showing text matches.</div>
          )}
          <Subhead title="Results" count={r.items.length}>
            {r.more && (
              <small>
                {r.broad
                  ? 'Recent matches and exact titles · Refine to narrow the list'
                  : 'Top matches · Refine to narrow the list'}
              </small>
            )}
          </Subhead>
          {!r.items.length ? (
            <Empty
              title="No matching results"
              description="Try fewer words, another project or a different matching option."
            />
          ) : (
            r.items.map((row: Row) => {
              const Icon =
                row.kind === 'task'
                  ? ListChecks
                  : row.kind === 'entry'
                    ? MessageSquareText
                    : sourceIcon(row.kind)
              return (
                <button
                  key={row.kind + row.id + row.seq}
                  className="discovery-result"
                  onClick={() => open(row)}
                  type="button"
                >
                  <Icon size={15} />
                  <span>
                    <span className="flex wrap">
                      <b>{row.kind === 'entry' ? capitalize(row.title) : row.title}</b>
                      {row.state && <Status state={row.state} />}
                    </span>
                    <span className="search-excerpt">{row.excerpt}</span>
                    <small>
                      {row.kind === 'entry' ? (
                        <>
                          Session entry #{row.seq} · Expires <When at={row.expires} />
                        </>
                      ) : (
                        <>
                          {capitalize(row.kind)} · v{row.version}
                        </>
                      )}
                      {' · '}
                      {row.match === 'semantic'
                        ? 'Meaning'
                        : row.match === 'both'
                          ? 'Meaning and text'
                          : 'Text'}
                    </small>
                  </span>
                  <ArrowUpRight size={14} />
                </button>
              )
            })
          )}
        </>
      )}
    </Load>
  )
}
