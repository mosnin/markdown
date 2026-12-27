import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleStop,
  CornerDownRight,
  FileCheck2,
  FileCode2,
  FileJson2,
  GitBranch,
  Link2,
  ListTree,
  Menu,
  RotateCcw,
  Route,
  Search,
  X,
} from 'lucide-react'
import {
  buildIndex,
  docs,
  filtered,
  groupLabel,
  groupsFor,
  labels,
  locator,
  repo,
  sourceLink,
  states,
  types,
  views,
  web,
  webLink,
  type Inventory,
  type Item,
  type Position,
  type Procedure,
  type Section,
} from './map-model'
const icons = {
  paths: Route,
  capabilities: ListTree,
  components: Boxes,
  evidence: FileCheck2,
  operations: FileCode2,
}
type Props = {
  data: Inventory
  position: Position
  go: (p: Position) => void
  offline?: boolean
  openCapability?: (id: string) => void
}
const View = createContext<Props>(null!)
const useReader = () => useContext(View)
const longName = (s: string) => s.replaceAll('_', ' ')
function local(e: MouseEvent<HTMLAnchorElement>, p: Position, go: Props['go']) {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return
  e.preventDefault()
  go(p)
}
function Jump({
  tab,
  id = '',
  children,
  active,
  cls,
  title,
}: {
  tab: Section
  id?: string
  children: ReactNode
  active?: boolean
  cls?: string
  title?: string
}) {
  const { go, offline } = useReader()
  const to = { tab, root: id }
  return (
    <a
      className={cls}
      title={title}
      aria-current={active ? 'page' : undefined}
      href={offline ? '#' + locator(to) : webLink(to)}
      onClick={(e) => local(e, to, go)}
    >
      {children}
    </a>
  )
}
function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="pm-external" target="_blank" rel="noopener noreferrer" href={href}>
      {children}
      <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  )
}
function Source({ at, file }: { at: string; file: string }) {
  const href = sourceLink(at, file)
  return <span className="pm-code">{href ? <External href={href}>{file}</External> : file}</span>
}
const filename = 'Poggle-blueprint.json'
function saveJSON(data: Inventory) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
function CopyLink({ position }: { position: Position }) {
  const [status, set] = useState('')
  const link = webLink(position)
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => set(''), 1700)
    return () => clearTimeout(timer)
  }, [status])
  const press = async () => {
    try {
      await navigator.clipboard.writeText(link)
      set('copied')
    } catch {
      set('manual')
    }
  }
  return (
    <div className="pm-copy">
      <button
        className="pm-mini"
        aria-label="Copy workspace link"
        title="Copy workspace link"
        onClick={press}
      >
        {status === 'copied' ? (
          <>
            <Check size={15} />
            Copied
          </>
        ) : (
          <Link2 size={16} />
        )}
      </button>
      {status === 'manual' && (
        <input
          readOnly
          aria-label="Workspace link"
          value={link}
          autoFocus
          onFocus={(e) => e.target.select()}
          onBlur={() => set('')}
        />
      )}
    </div>
  )
}
function Meta() {
  const { data: d, offline } = useReader()
  const [open, toggle] = useState(false)
  return (
    <div className="pm-meta">
      <button className="pm-flat" aria-expanded={open} onClick={() => toggle(!open)}>
        Revision {d.revision}
        <ChevronDown size={13} />
      </button>
      {open && (
        <section className="pm-about" aria-label="Map revision">
          <div className="pm-line">
            <strong>Engineering inventory</strong>
            <button className="pm-mini" aria-label="Close revision" onClick={() => toggle(false)}>
              <X size={15} />
            </button>
          </div>
          <p>
            {d.date} · {d.stage === 'in_review' ? 'Owner review open' : longName(d.stage)}
          </p>
          <p>
            Sources, observations and local trials describe specific revisions. Check live access, workspace
            policy and current evidence before proceeding.
          </p>
          <dl className="pm-pairs">
            <dt>Source</dt>
            <dd>
              <External href={repo + 'commit/' + d.source}>{d.source.slice(0, 10)}</External>
            </dd>
            <dt>Audit</dt>
            <dd>
              <span className="pm-code">{d.digest}</span>
            </dd>
          </dl>
          <div className="pm-links">
            <button className="pm-flat" onClick={() => saveJSON(d)}>
              <FileJson2 size={14} />
              Save inventory
            </button>
            <External href={docs + '/blueprint'}>Guide</External>
          </div>
        </section>
      )}
      {!offline && (
        <a
          href="/product-map/poggle.html"
          download="Poggle-product-map.html"
          className="pm-flat pm-offline"
          aria-label="Download offline map"
          title="Download offline map"
        >
          <ArrowDownToLine size={15} />
          <span>Offline map</span>
        </a>
      )}
    </div>
  )
}
export function Reader(props: Props) {
  const { data, position, offline } = props
  const { tab, root } = position
  const rows = useMemo(() => buildIndex(data), [data])
  const items = rows[tab]
  const selected = root ? items.find((i) => i.key === root) : items[0]
  const [browse, show] = useState(false)
  const main = useRef<HTMLElement>(null)
  const nav = useRef<HTMLElement>(null)
  const start = useRef(true)
  const [query, search] = useState('')
  const found = useMemo(() => filtered(items, query), [items, query])
  const change = (p: Position) => {
    show(false)
    if (tab !== p.tab || !found.some((i) => i.key === p.root)) search('')
    if (tab === p.tab && root === p.root) main.current?.focus({ preventScroll: true })
    else props.go(p)
  }
  useEffect(() => {
    const keyboard = (e: globalThis.KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector('[role="dialog"]')
      )
        return
      const target = e.target as HTMLElement
      if (e.key === '/' && !target.closest('input,textarea,select,[contenteditable]')) {
        e.preventDefault()
        show(true)
        requestAnimationFrame(() => nav.current?.querySelector('input')?.focus())
      } else if (e.key === 'Escape' && browse) {
        show(false)
        main.current?.focus()
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [browse])
  useLayoutEffect(() => {
    if (start.current) {
      start.current = false
      return
    }
    show(false)
    if (!nav.current?.contains(document.activeElement) || !nav.current?.offsetHeight)
      main.current?.focus({ preventScroll: true })
    const parent = main.current?.closest('main')
    if (parent) parent.scrollTo(0, 0)
    else window.scrollTo(0, 0)
    main.current?.scrollTo(0, 0)
  }, [tab, root])
  useEffect(() => {
    if (root && !found.some((i) => i.key === root)) search('')
  }, [tab, root])
  const current = { tab, root: selected?.key || root }
  return (
    <View.Provider value={{ ...props, go: change }}>
      <div
        className={'pm-reader' + (offline ? ' pm-local' : '') + (browse ? ' pm-browsing' : '')}
        data-tab={tab}
      >
        <div className="pm-switch">
          <nav aria-label="Product map sections" className="pm-tabs">
            {views.map((key) => {
              const Icon = icons[key]
              return (
                <Jump key={key} tab={key} active={tab === key}>
                  <Icon size={14} aria-hidden="true" />
                  {labels[key]}
                  <span>{rows[key].length}</span>
                </Jump>
              )
            })}
          </nav>
          <div className="pm-picker">
            <select
              aria-label="Product map section"
              value={tab}
              onChange={(e) => change({ tab: e.target.value as Section, root: '' })}
            >
              {views.map((key) => (
                <option key={key} value={key}>
                  {labels[key]} · {rows[key].length}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <Meta key={tab + root} />
        </div>
        <div className="pm-layout">
          <button
            className="pm-drawer"
            aria-expanded={browse}
            aria-controls="map-directory"
            onClick={() => show(!browse)}
          >
            {browse ? <ArrowLeft size={15} /> : <Menu size={15} />}{' '}
            {browse ? 'Back to selection' : 'Browse ' + labels[tab].toLowerCase()}
            <span>{items.length}</span>
          </button>
          <nav className="pm-nav" id="map-directory" ref={nav} aria-label={labels[tab]}>
            <Index key={tab} chosen={selected} found={found} query={query} search={search} />
          </nav>
          <article
            className="pm-body"
            tabIndex={-1}
            ref={main}
            aria-label={selected?.title ?? 'Unknown reference'}
          >
            {selected ? (
              <Detail key={tab + '/' + selected.key} item={selected} position={current} />
            ) : (
              <>
                <h2>Reference unavailable</h2>
                <p>Check the revision and choose a record from this directory.</p>
                <Jump tab={tab}>Open {labels[tab].toLowerCase()}</Jump>
              </>
            )}
          </article>
        </div>
      </div>
    </View.Provider>
  )
}

function Index({
  chosen,
  found,
  query,
  search,
}: {
  chosen?: Item
  found: Item[]
  query: string
  search: (v: string) => void
}) {
  const {
    data: d,
    position: { tab },
  } = useReader()
  const groups = useMemo(() => groupsFor(found), [found])
  const [hidden, toggle] = useState<Set<string>>(
    () => new Set(tab === 'operations' ? groups.map((g) => g[0]).filter((g) => g !== chosen?.group) : []),
  )
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (chosen)
      toggle((prev) => {
        if (!prev.has(chosen.group)) return prev
        const copy = new Set(prev)
        copy.delete(chosen.group)
        return copy
      })
  }, [chosen])
  useLayoutEffect(() => {
    const parent = scroll.current
    if (!parent) return
    const pick = parent.querySelector<HTMLElement>('a[aria-current]')
    if (query) {
      parent.scrollTop = 0
      return
    }
    if (!pick) return
    const rect = pick.getBoundingClientRect()
    const frame = parent.getBoundingClientRect()
    if (rect.top < frame.top || rect.bottom > frame.bottom)
      parent.scrollTop += rect.top - frame.top - frame.height * 0.35
  }, [chosen, query, hidden])
  function branch(group: string) {
    const changed = new Set(hidden)
    if (changed.has(group)) changed.delete(group)
    else changed.add(group)
    toggle(changed)
  }
  function keyboard(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    const target = e.target as HTMLElement
    const options = [...e.currentTarget.querySelectorAll<HTMLElement>('a,button')]
    const index = options.indexOf(target)
    const step = ['ArrowDown', 'ArrowUp', 'End', 'Home'].indexOf(e.key)
    if (step !== -1) {
      e.preventDefault()
      const pick = [index + 1, index - 1, options.length - 1, 0][step]
      if (pick < 0) input.current?.focus()
      else options[pick]?.focus()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const parent = target.closest('.pm-list-group')?.querySelector<HTMLButtonElement>('button')
      if (!parent || parent.disabled) return
      e.preventDefault()
      if (target !== parent && e.key === 'ArrowLeft') parent.focus()
      else if (target === parent) {
        if ((e.key === 'ArrowLeft') === (parent.getAttribute('aria-expanded') === 'true')) parent.click()
        else if (e.key === 'ArrowRight') options[index + 1]?.focus()
      }
    }
  }
  return (
    <>
      <div className="pm-search">
        <Search size={15} aria-hidden="true" />
        <input
          value={query}
          placeholder={'Find ' + labels[tab].toLowerCase()}
          aria-label={'Find ' + labels[tab].toLowerCase()}
          ref={input}
          maxLength={96}
          autoComplete="off"
          spellCheck="false"
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              search('')
            }
            if (e.key === 'ArrowDown' || e.key === 'Enter') {
              e.preventDefault()
              const first = scroll.current?.querySelector<HTMLAnchorElement>('a')
              if (e.key === 'ArrowDown') first?.focus()
              else first?.click()
            }
          }}
        />
        {query ? (
          <button
            className="pm-mini"
            aria-label="Clear map search"
            onClick={() => {
              search('')
              input.current?.focus()
            }}
          >
            <X size={14} />
          </button>
        ) : (
          <kbd>/</kbd>
        )}
      </div>
      {query && (
        <div className="pm-found" role="status">
          {found.length} {found.length === 1 ? 'match' : 'matches'}
        </div>
      )}
      <div className="pm-scroll" ref={scroll} onKeyDown={keyboard}>
        {!found.length && <p className="pm-empty">Try a shorter term or choose another section.</p>}
        {groups.map(([group, items]) => {
          const open = !!query || !hidden.has(group)
          const name = groupLabel(d, group)
          return (
            <div key={group} className="pm-list-group">
              {query ? (
                <div className="pm-group">
                  {name} <span>{items.length}</span>
                </div>
              ) : (
                <button className="pm-group" aria-expanded={open} onClick={() => branch(group)}>
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {name}
                  <span>{items.length}</span>
                </button>
              )}
              {open &&
                items.map((i) => (
                  <div key={i.key}>
                    <Jump tab={tab} id={i.key} active={i === chosen} title={i.title} cls="pm-leaf">
                      {tab === 'capabilities' && <span className="pm-code">{i.key}</span>}
                      <span dir="auto">{i.title}</span>
                    </Jump>
                  </div>
                ))}
            </div>
          )
        })}
      </div>
    </>
  )
}
function Detail({ item: i, position: p }: { item: Item; position: Position }) {
  const { data: d } = useReader()
  const { tab } = p
  const Icon = icons[tab]
  return (
    <>
      <div className="pm-line pm-context">
        <span>
          <Icon size={15} />
          {groupLabel(d, i.group)}
        </span>
        <CopyLink position={p} />
      </div>
      <h2>{i.title}</h2>
      {tab === 'paths' ? (
        <PathView path={d.paths.find((x) => x.id === i.key)!} />
      ) : tab === 'capabilities' ? (
        <CapabilityView id={i.key} />
      ) : tab === 'components' ? (
        <ComponentView id={i.key} />
      ) : tab === 'evidence' ? (
        <FactView id={i.key} />
      ) : (
        <OperationView id={i.ref!} />
      )}
      <footer className="pm-footer">
        <span>
          Revision {d.revision} · {d.date}
        </span>
        <External href={repo + 'commit/' + d.source}>{d.source.slice(0, 8)}</External>
      </footer>
    </>
  )
}
function PathView({ path: p }: { path: Procedure }) {
  const { data: d } = useReader()
  return (
    <>
      <div className="pm-description">{p.goal}</div>
      <div className="pm-owner">
        <span>{p.role}</span>
        <span className="pm-code">{p.id}</span>
      </div>
      <div className="pm-work">
        <section>
          <h3>
            Steps <span>{p.steps.length}</span>
          </h3>
          <ol className="pm-steps">
            {p.steps.map((id, j) => {
              const step = d.nodes[id]
              return (
                <li key={id + j}>
                  <details>
                    <summary>
                      <span className="pm-index">{j + 1}</span>
                      <span>{step.name}</span>
                      <ChevronRight size={14} />
                    </summary>
                    <div className="pm-step">
                      <p>{step.job}</p>
                      <Info name="Check">{step.acceptance}</Info>
                      <Info name="If blocked">{step.failure}</Info>
                      <Jump tab="components" id={id} cls="pm-flat">
                        Inspect component <ChevronRight size={13} />
                      </Jump>
                    </div>
                  </details>
                </li>
              )
            })}
          </ol>
        </section>
        <aside className="pm-review">
          <Info name="Start" icon={<GitBranch size={15} />}>
            {p.trigger}
          </Info>
          <Info name="Evidence required" icon={<CircleCheck size={15} />}>
            {p.proof}
          </Info>
          <Info name="When to stop" icon={<CircleStop size={15} />}>
            <span>{p.interruption}</span>
            <span>{p.stop}</span>
          </Info>
          <Info name="Resume" icon={<RotateCcw size={15} />}>
            {p.resume}
          </Info>
        </aside>
      </div>
      {p.transfers.length > 0 && (
        <section>
          <h3>Handoffs</h3>
          {p.transfers.map((t, i) => (
            <details className="pm-fold" key={i}>
              <summary>
                <CornerDownRight size={14} />
                {t.owner} · {d.nodes[t.step]?.name ?? t.step}
                <ChevronRight size={14} />
              </summary>
              <dl className="pm-pairs">
                <dt>Carry</dt>
                <dd>{t.carry}</dd>
                <dt>Return to</dt>
                <dd>{t.return_to}</dd>
                <dt>Fallback</dt>
                <dd>{t.fallback}</dd>
              </dl>
            </details>
          ))}
        </section>
      )}
      <section>
        <h3>Capabilities</h3>
        {p.capabilities.map((key) => (
          <Jump key={key} tab="capabilities" id={key} cls="pm-related">
            <span className="pm-code">{key}</span>
            <span>{d.records[key].title}</span>
            <small>{d.states[d.records[key].state]}</small>
            <ChevronRight size={14} />
          </Jump>
        ))}
      </section>
      <section>
        <h3>Agent skills</h3>
        {p.skills.map((skill) => (
          <div className="pm-skill" key={skill}>
            <External href={web + '/skills/' + skill + '/SKILL.md'}>
              <BookOpen size={14} />
              {skill}
            </External>
            <p>{d.skills[skill]}</p>
          </div>
        ))}
        <p className="pm-notice">Check the current role, grant and approvals before taking action.</p>
      </section>
    </>
  )
}
function Info({ name, icon, children }: { name: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="pm-info">
      <h4>
        {icon}
        {name}
      </h4>
      <div>{children}</div>
    </div>
  )
}

function UsedIn({ paths, area = false }: { paths: Procedure[]; area?: boolean }) {
  if (!paths.length) return null
  return (
    <section>
      <h3>
        {area ? 'Other paths in this area' : 'Related work paths'} <span>{paths.length}</span>
      </h3>
      {paths.map((p) => (
        <Jump key={p.id} tab="paths" id={p.id} cls="pm-related">
          <Route size={14} />
          <span>{p.title}</span>
          <small>{p.role}</small>
          <ChevronRight size={14} />
        </Jump>
      ))}
    </section>
  )
}
function Components({ title, ids }: { title: string; ids: string[] }) {
  const { data: d } = useReader()
  if (!ids.length) return null
  return (
    <section>
      <h3>{title}</h3>
      {ids.map((k) => (
        <Jump key={k} tab="components" id={k} cls="pm-related">
          <Boxes size={14} />
          <span>{d.nodes[k].name}</span>
          <small>{d.nodes[k].owner}</small>
          <ChevronRight size={14} />
        </Jump>
      ))}
    </section>
  )
}
function ComponentView({ id }: { id: string }) {
  const { data: d } = useReader()
  const n = d.nodes[id]
  return (
    <>
      <div className="pm-description">{n.job}</div>
      <div className="pm-owner">
        <span>{n.owner}</span>
        <span className="pm-code">{id}</span>
      </div>
      <section className="pm-review">
        <Info name="Acceptance" icon={<CircleCheck size={15} />}>
          {n.acceptance}
        </Info>
        <Info name="Failure and recovery" icon={<RotateCcw size={15} />}>
          {n.failure}
        </Info>
      </section>
      <Components title="Depends on" ids={n.needs} />
      <Components title="Used by" ids={Object.keys(d.nodes).filter((k) => d.nodes[k].needs.includes(id))} />
      <section>
        <h3>Evidence</h3>
        {n.facts.map((k) => (
          <Jump tab="evidence" id={k} cls="pm-related" key={k}>
            <FileCheck2 size={14} />
            <span>{d.facts[k].title}</span>
            <small>{types[d.facts[k].kind]}</small>
            <ChevronRight size={14} />
          </Jump>
        ))}
      </section>
      <UsedIn paths={d.paths.filter((p) => p.steps.includes(id))} />
    </>
  )
}
function CapabilityView({ id }: { id: string }) {
  const { data: d, openCapability } = useReader()
  const c = d.records[id]
  return (
    <>
      <div className="pm-description">{c.description}</div>
      <div className="pm-owner">
        <span>{d.states[c.state]}</span>
        <span className="pm-code">{id}</span>
      </div>
      <div className="pm-links pm-buttons">
        {openCapability ? (
          <button className="pm-flat" onClick={() => openCapability(id)}>
            View in catalog <ChevronRight size={14} />
          </button>
        ) : (
          <External href={web + '/app/map/' + id}>View in Poggle</External>
        )}
        <External href={docs + '/' + c.guide}>Guide</External>
      </div>
      <dl className="pm-pairs">
        <dt>Source</dt>
        <dd>
          <Source at={d.source} file={c.source} />
        </dd>
        {c.route && (
          <>
            <dt>Entry</dt>
            <dd className="pm-code">/app/{c.route}</dd>
          </>
        )}
      </dl>
      {!!c.commands?.length && (
        <section>
          <h3>Commands and views</h3>
          {c.commands.map((k) => {
            const action = d.operations['command.' + k] ?? d.operations['view.' + k]
            return action ? (
              <Jump tab="operations" id={action.anchor} key={k} cls="pm-related">
                <FileCode2 size={14} />
                <span className="pm-code">{k}</span>
                <small>{action.binding?.tool ? 'MCP · ' + action.binding.tool : 'No MCP tool'}</small>
                <ChevronRight size={14} />
              </Jump>
            ) : (
              <p className="pm-code" key={k}>
                {k}
              </p>
            )
          })}
        </section>
      )}
      <UsedIn paths={d.paths.filter((p) => p.capabilities.includes(id))} />
    </>
  )
}
function FactView({ id }: { id: string }) {
  const { data: d } = useReader()
  const f = d.facts[id]
  return (
    <>
      <div className="pm-description">{f.finding}</div>
      <dl className="pm-pairs">
        <dt>Kind</dt>
        <dd>{types[f.kind]}</dd>
        <dt>Reference</dt>
        <dd>
          <Source at={f.revision} file={f.reference} />
        </dd>
        <dt>Recorded at</dt>
        <dd className="pm-code">{f.revision}</dd>
      </dl>
      <p className="pm-notice">
        {f.kind === 'simulation'
          ? 'This is a controlled exercise. Confirm current capacity and limits for your deployment.'
          : f.kind === 'customer'
            ? 'This describes the requested outcome. Check the implementation and tests separately.'
            : 'This finding applies to the cited revision. Check the current service before relying on it.'}
      </p>
      <Components
        title="Referenced by"
        ids={Object.keys(d.nodes).filter((k) => d.nodes[k].facts.includes(id))}
      />
    </>
  )
}
function OperationView({ id }: { id: string }) {
  const { data: d } = useReader()
  const op = d.operations[id]
  const a = Object.values(d.sections).filter((s) => s.operations.includes(id))
  const relevant = new Set(a.flatMap((s) => s.flows))
  const caps = Object.values(d.records).filter(
    (r) =>
      id === 'catalog.' + r.id ||
      (/^(view|command)\./.test(id) && r.commands?.includes(op.operation)) ||
      (id.startsWith('page.') && r.route?.split('/')[0] === op.operation),
  )
  const exact = d.paths.filter((p) => caps.some((c) => p.capabilities.includes(c.id)))
  const direct = id.startsWith('path.') ? d.paths.find((p) => p.id === id.substring(5)) : null
  return (
    <>
      <div className="pm-description">
        {a.map((s, j) => (
          <p key={j}>{s.reason}</p>
        ))}
      </div>
      <dl className="pm-pairs">
        <dt>Status</dt>
        <dd>{states[op.state] ?? op.state}</dd>
        {op.binding && (
          <>
            <dt>Direct MCP</dt>
            <dd>
              {op.binding.tool ? (
                <span className="pm-code">
                  {op.binding.tool}
                  {op.binding.field ? ' · ' + op.binding.field : ''}
                </span>
              ) : (
                'No project tool for this operation'
              )}
            </dd>
            {op.binding.required && (
              <>
                <dt>Minimum grant</dt>
                <dd>
                  {op.binding.required.join(' + ')}
                  {op.binding.standalone ? ' · Standalone read' : ''}
                </dd>
              </>
            )}
          </>
        )}
        <dt>Reference</dt>
        <dd>
          <Source at={op.revision} file={op.reference} />
        </dd>
        <dt>Revision</dt>
        <dd className="pm-code">{op.revision}</dd>
      </dl>
      {op.binding?.tool && (
        <p className="pm-notice">
          Verify your current grant and the live tool list. Workspace rules and team approvals still apply.
        </p>
      )}
      {op.state !== 'implementation' && (
        <p className="pm-notice">
          Confirm the applicable runtime and permissions before using this reference.
        </p>
      )}
      <section>
        {caps.map((r) => (
          <Jump key={r.id} tab="capabilities" id={r.id} cls="pm-related">
            <ListTree size={14} />
            <span>{r.title}</span>
            <small>{d.states[r.state]}</small>
            <ChevronRight size={14} />
          </Jump>
        ))}
      </section>
      <UsedIn
        area={!direct && !exact.length}
        paths={direct ? [direct] : exact.length ? exact : d.paths.filter((p) => relevant.has(p.id))}
      />
    </>
  )
}
