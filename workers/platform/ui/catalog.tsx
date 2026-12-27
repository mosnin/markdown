import { useState, lazy, Suspense } from 'react'
import { ArrowUpRight, ChevronRight, Code2, Download, Route } from 'lucide-react'
import { catalog, groups, states, pathways, findCapabilities, type Capability } from '../shared/catalog'
import { useApp } from './use'
import { Button, Empty, PageTitle, SearchBox, Select, Subhead, Copy } from './parts'
import { admins, sections, type View } from './types'

const Blueprint = lazy(() => import('./blueprint'))
export default function ProductMap() {
  const { route, go } = useApp()
  const [q, search] = useState('')
  const [group, choose] = useState('')
  const [state, status] = useState('')
  if (route.id === 'paths')
    return (
      <Suspense fallback={<p role="status">Opening product map…</p>}>
        <Blueprint />
      </Suspense>
    )
  const focus = route.id && catalog.records.find((r) => r.id === route.id)
  const list = findCapabilities({ q, group, state, id: focus ? focus.id : undefined })
  const options = (text: string, list: Record<string, string>): [string, string][] => [
    ['', text],
    ...Object.entries(list),
  ]
  return (
    <>
      <PageTitle
        title="Product map"
        meta={`${list.length} of ${catalog.records.length} capabilities · Revision ${catalog.revision}`}
      >
        <Button
          icon={Route}
          onClick={() =>
            go('map', 'paths', {
              tab: focus ? 'capabilities' : 'paths',
              root: focus ? focus.id : undefined,
            })
          }
        >
          Work paths
        </Button>
        <a className="btn" href={catalog.blueprint} target="_blank" rel="noreferrer">
          Blueprint
          <ArrowUpRight size={14} />
        </a>
        <a className="btn" href="/.well-known/poggle-map.json" download="poggle-map.json">
          <Download size={14} />
          JSON
        </a>
      </PageTitle>
      {focus ? (
        <div className="toolbar">
          <Button onClick={() => go('map')}>All capabilities</Button>
        </div>
      ) : (
        <div className="toolbar map-toolbar">
          <SearchBox
            value={q}
            set={(s) => search(s.slice(0, 96))}
            placeholder="Find a capability or command"
          />
          <Select
            label="Product area"
            value={group}
            change={choose}
            options={options('All areas', groups)}
          />
          <Select
            label="Availability"
            value={state}
            change={status}
            options={options(
              'All availability',
              Object.fromEntries(
                Object.entries(states).filter(([key]) => catalog.records.some((r) => r.state === key)),
              ),
            )}
          />
        </div>
      )}
      {!list.length && (
        <Empty title="No matching capabilities" description="Try a different term or clear the filters.">
          <Button
            onClick={() => {
              search('')
              choose('')
              status('')
            }}
          >
            Clear filters
          </Button>
        </Empty>
      )}
      <div className="map-groups">
        {Object.entries(groups).map(([name, title]) => {
          const rows = list.filter((r) => r.group === name)
          if (!rows.length) return null
          return (
            <section key={name}>
              <Subhead title={title} count={rows.length} />
              {rows.map((r) => (
                <Entry key={r.id + !!focus} record={r} focus={!!focus} />
              ))}
            </section>
          )
        })}
      </div>
    </>
  )
}

function Entry({ record: r, focus }: { record: Capability; focus: boolean }) {
  const { ws, go } = useApp()
  const [open, set] = useState(focus)
  const [page, id] = r.route?.split('/') ?? []
  const blocked =
    page === 'settings' && (id === 'connections' || id === 'activation') && !admins(ws.actor)
      ? id === 'connections'
        ? 'A workspace administrator can configure Connections.'
        : 'A workspace administrator can check service access.'
      : page === 'monitor' && !admins(ws.actor)
        ? 'A workspace administrator can open Monitoring.'
        : page === 'spaces' && !ws.actor.personal
          ? 'Choose the Personal workspace to open your library.'
          : undefined
  return (
    <div className="map-entry" data-record={r.id}>
      <button
        aria-controls={'feature-' + r.id}
        aria-expanded={open}
        className="map-toggle"
        onClick={() => set(!open)}
      >
        <ChevronRight size={14} aria-hidden />
        <span className="map-number">{r.id}</span>
        <span>{r.title}</span>
        <span className="map-state">{states[r.state]}</span>
      </button>
      <div className="map-body" id={'feature-' + r.id} hidden={!open}>
        <p>{r.description}</p>
        <p className="muted">{blocked ?? pathways[r.state]}</p>
        {!!r.commands?.length && (
          <div className="map-commands inline wrap">
            <Code2 size={14} />
            {r.commands.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
        )}
        <div className="map-actions inline wrap">
          {page && !blocked && (
            <Button small onClick={() => go(page as View, id)}>
              Open {sections[page as View]}
            </Button>
          )}
          <Button small onClick={() => go('map', 'paths', { tab: 'capabilities', root: r.id })}>
            Related paths
          </Button>
          <a href={catalog.docs + '/' + r.guide} target="_blank" rel="noreferrer" className="inline">
            Guide <ArrowUpRight size={13} />
          </a>
          <a href={catalog.code + r.source} target="_blank" rel="noreferrer" className="inline">
            Source <ArrowUpRight size={13} />
          </a>
          <Copy value={catalog.home + '/app/map/' + r.id} label="Copy link" />
        </div>
      </div>
    </div>
  )
}
