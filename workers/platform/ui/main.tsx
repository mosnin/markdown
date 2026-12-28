import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BookOpen,
  Wrench,
  ScanSearch,
  AlertCircle,
  Bell,
  Box,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleCheck,
  CircleHelp,
  ClipboardCheck,
  ListStart,
  GitPullRequest,
  Clock,
  ExternalLink,
  FileText,
  FolderKanban,
  LibraryBig,
  Globe2,
  LayoutGrid,
  ListChecks,
  PanelLeft,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Users,
  Workflow,
  Waypoints,
  X,
  Activity,
  ArrowRightLeft,
  UserRound,
  Building2,
  type LucideIcon,
} from 'lucide-react'
import {
  allowNavigation,
  api,
  AppContext,
  useApp,
  useChannel,
  useRemote,
  interested,
  announce,
  eventTitle,
  type Context,
  type Go,
} from './use'
import { explain } from './client'
import { sound, media, type Cue } from './sound'
import {
  admins,
  href,
  initials,
  listOf,
  locationRoute,
  sections,
  type Feed,
  type Modal,
  type Notice,
  type Prefs,
  type Row,
  type View,
  type Workspace,
} from './types'
import { Button, IconButton, Load, Wait, SearchBox } from './parts'
import { Overview } from './overview'
import './style.css'
import './map-reader.css'
import './rubric.css'
const Library = lazy(() => import('./library'))
const Discover = lazy(() => import('./discover'))
const History = lazy(() => import('./memory'))
const Effects = lazy(() => import('./effects'))
const Tools = lazy(() => import('./tools'))
const Workflows = lazy(() => import('./workflows'))
const Rollouts = lazy(() => import('./rollouts'))
const ProductMap = lazy(() => import('./catalog'))
const Changes = lazy(() => import('./changes'))
const Spaces = lazy(() => import('./spaces'))
const Lists = lazy(() => import('./lists'))
const Detail = lazy(() => import('./detail'))
const Settings = lazy(() => import('./settings'))
const Dialogs = lazy(() => import('./dialogs'))
const Graph = lazy(() => import('./graph'))
const Verify = lazy(() => import('./verify'))
const Content = ({ view }: { view: View }) => {
  if (view === 'library') return <Library />
  if (view === 'find') return <Discover />
  if (view === 'spaces') return <Spaces />
  if (view === 'transcript') return <History />
  if (view === 'effects' || view === 'effect') return <Effects />
  if (view === 'tools' || view === 'tool') return <Tools />
  if (['workflows', 'workflow', 'builder', 'instance', 'capacity'].includes(view)) return <Workflows />
  if (view === 'rollout' || view === 'rollouts') return <Rollouts />
  if (view === 'map') return <ProductMap />
  if (view === 'change' || view === 'changes') return <Changes />
  if (view === 'overview' || view === 'analytics') return <Overview analytics={view === 'analytics'} />
  if (view === 'settings' || view === 'monitor') return <Settings />
  if (view === 'graph') return <Graph />
  if (view === 'run' || view === 'suite') return <Verify />
  if (view === 'task' || view === 'note' || view === 'project') return <Detail />
  return <Lists />
}
class ErrorBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false }
  static getDerivedStateFromError() {
    return { broken: true }
  }
  render() {
    if (this.state.broken)
      return (
        <div className="fatal">
          <AlertCircle />
          <h2>Couldn’t open this view</h2>
          <p>Reload Poggle to retrieve the latest saved version.</p>
          <Button onClick={() => location.reload()}>Reload</Button>
        </div>
      )
    return this.props.children
  }
}
function start() {
  const root = createRoot(document.getElementById('root')!)
  root.render(
    <ErrorBoundary>
      <Bootstrap />
    </ErrorBoundary>,
  )
}
function Bootstrap() {
  const [data, setData] = useState<Workspace>(),
    [error, setError] = useState(''),
    [changed, setChanged] = useState(false)
  useEffect(() => {
    api.onSession = (reason) => {
      if (reason === 'expired') location.replace('/?auth=expired')
      else setChanged(true)
    }
    api
      .workspace()
      .then(setData)
      .catch((e) => setError(explain(e)))
  }, [])
  if (changed || error)
    return (
      <main className="fatal">
        <h2>{changed ? 'Workspace changed' : 'Couldn’t open Poggle'}</h2>
        <p>
          {changed ? 'You changed workspaces in another tab. Reload to see the current workspace.' : error}
        </p>
        <Button onClick={() => location.reload()}>Reload</Button>
        <a href="/?auth=retry">Sign in again</a>
      </main>
    )
  if (!data)
    return (
      <div className="fatal">
        <Wait />
      </div>
    )
  return <Shell initial={data} />
}
function Shell({ initial }: { initial: Workspace }) {
  const [ws, setWs] = useState(initial),
    [route, setRoute] = useState(() => locationRoute(initial.preferences.start))
  const [revision, setRevision] = useState(0),
    [feed, setFeed] = useState<Feed[]>([]),
    [projectId, setProject] = useState(route.params.project || '')
  const [notice, setNotice] = useState<Notice>(),
    [popup, setPopup] = useState<Context['popup']>({ type: 'none' }),
    [drawer, setDrawer] = useState(false)
  const [compact, setCompact] = useState(initial.preferences.sidebar === 'compact')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const request = useRef(false),
    refreshAgain = useRef(false),
    wsRef = useRef(ws),
    projectRef = useRef(projectId)
  const feedCursor = useRef<number | null>(null)
  const top = useRef<HTMLElement>(null)
  wsRef.current = ws
  projectRef.current = projectId
  const notify = useCallback((message: Notice) => setNotice(message), [])
  const play = useCallback((cue: Cue) => sound(cue, wsRef.current.preferences), [])
  const refresh = useCallback(() => {
    if (timer.current) return
    timer.current = setTimeout(async () => {
      timer.current = undefined
      if (request.current) {
        refreshAgain.current = true
        return
      }
      request.current = true
      const requested = projectRef.current
      try {
        const [next, events] = await Promise.all([
          api.workspace(requested || undefined),
          api.read<{ items: Feed[] }>('events', { limit: 100 }),
        ])
        if (requested !== projectRef.current) {
          refreshAgain.current = true
          return
        }
        const recent = events.items.filter(
          (e) => e.seq > (feedCursor.current ?? Number.MAX_SAFE_INTEGER) && interested(next, e),
        )
        // A simultaneous batch of task updates must not suppress an incident.
        // Keep only its latest transition, so a quick recovery isn't reported as still open.
        const transitions = recent.filter((e) => e.kind.startsWith('incident.'))
        const first =
          transitions.find(
            (e, i) => e.kind === 'incident.opened' && transitions.findIndex((t) => t.ref === e.ref) === i,
          ) ??
          transitions[0] ??
          recent[0]
        if (first) {
          const view = () => {
            if (wsRef.current.actor.org !== next.actor.org) return
            if (first.kind.startsWith('incident.')) go('monitor', 'incidents', { incident: first.ref })
            else setPopup({ type: 'alerts' })
          }
          announce(next, first, view)
          if (!document.hidden)
            notify({
              title: eventTitle(first),
              incident: first.kind.startsWith('incident.') ? first.ref : undefined,
              message: first.name,
              action: { label: 'View', run: view },
            })
        }
        feedCursor.current = events.items[0]?.seq ?? 0
        setFeed(events.items)
        setWs(next)
        setRevision((n) => n + 1)
      } catch (e) {
        if (requested) {
          setProject('')
          refreshAgain.current = true
        }
        notify({ title: 'Couldn’t refresh', message: explain(e), severity: 'error' })
      } finally {
        request.current = false
        if (refreshAgain.current) {
          refreshAgain.current = false
          refresh()
        }
      }
    }, 190)
  }, [notify])
  const channel = useChannel(initial.actor.org, refresh)
  const prefs = ws.preferences
  const project =
    ws.projects.find((x) => x.id === projectId) ?? (route.view === 'library' ? ws.projects[0] : undefined)
  const unread = feed.filter((e) => e.seq > ws.read && interested(ws, e))
  const close = useCallback(
    (silent = false) => {
      setPopup({ type: 'none' })
      if (!silent) play('close')
    },
    [play],
  )
  const open = useCallback(
    (type: Modal, data?: Row) => {
      setDrawer(false)
      setPopup({ type, data })
      play('popup-open')
    },
    [play],
  )
  const go = useCallback<Go>((view, id, params = {}, replace = false) => {
    if (!allowNavigation()) return
    const detail = [
      'task',
      'note',
      'run',
      'suite',
      'change',
      'effect',
      'rollout',
      'tool',
      'transcript',
      'workflow',
      'capacity',
      'instance',
      'builder',
    ].includes(view)
    const filter =
      !['settings', 'monitor', 'map'].includes(view) && params.project === undefined
        ? projectRef.current
        : params.project
    const next = href(view, id, { ...params, project: filter })
    if (location.pathname + location.search !== next) {
      if (replace) history.replaceState(history.state, '', next)
      else {
        const previous = locationRoute(wsRef.current.preferences.start)
        const current = history.state || {}
        const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-record]')
          ?.dataset.record
        history.replaceState(
          {
            ...current,
            selection: projectRef.current,
            scroll: top.current?.scrollTop || 0,
            row,
            scope: wsRef.current.actor.org,
          },
          '',
        )
        history.pushState(
          {
            from: previous.view,
            scope: wsRef.current.actor.org,
            selection: detail ? projectRef.current : filter || '',
          },
          '',
          next,
        )
      }
    }
    setPopup({ type: 'none' })
    setRoute(locationRoute(view))
    setDrawer(false)
    if (!detail && params.project !== undefined) setProject(params.project || '')
    top.current?.scrollTo(0, 0)
  }, [])
  const selectProject = (id: string) => {
    setProject(id)
    const view = listOf[route.view] || route.view
    const destination = ['settings', 'monitor'].includes(view) ? 'overview' : view
    go(destination, undefined, { project: id })
    play('radio-select')
  }
  const savePrefs = async (p: Prefs, version: number) => {
    const r = await api.write('preferences.save', { expected: version, values: p })
    setCompact(r.data.sidebar === 'compact')
    setWs((prev) => ({ ...prev, preferences: r.data, preferencesVersion: r.version }))
    refresh()
  }
  const toggleNav = () => {
    if (matchMedia('(max-width:820px)').matches) {
      setDrawer((d) => !d)
      play(drawer ? 'close' : 'sidebar-open')
    } else {
      const next = !compact
      setCompact(next)
      play(next ? 'close' : 'sidebar-open')
      void savePrefs({ ...prefs, sidebar: next ? 'compact' : 'full' }, ws.preferencesVersion).catch((e) => {
        setCompact(!next)
        notify({ title: 'Couldn’t save layout', message: explain(e), severity: 'error' })
      })
    }
  }
  const seen = () => {
    const cursor = feed[0]?.seq || 0
    if (cursor <= ws.read) return
    api
      .write('events.seen', { cursor })
      .then((r) => setWs((prev) => ({ ...prev, read: r.cursor })))
      .catch((e) => notify({ title: 'Couldn’t mark as read', message: explain(e), severity: 'error' }))
  }
  const run: Context['run'] = async (action, ok, cue) => {
    try {
      await action()
      refresh()
      if (ok) notify({ title: ok, severity: 'success' })
      if (cue) play(cue)
      return true
    } catch (e) {
      notify({ title: 'Action not completed', message: explain(e), severity: 'error' })
      play('error')
      return false
    }
  }
  useEffect(() => {
    const el = document.documentElement
    el.dataset.theme = prefs.theme
    el.dataset.density = prefs.density
    el.dataset.accent = prefs.accent
    el.dataset.motion = prefs.motion
  }, [prefs.theme, prefs.density, prefs.accent, prefs.motion])
  useEffect(() => {
    const fn = () => {
      if (!allowNavigation()) {
        history.go(1)
        return
      }
      const next = locationRoute(wsRef.current.preferences.start)
      setPopup({ type: 'none' })
      setDrawer(false)
      setRoute(next)
      setProject(
        history.state?.scope === wsRef.current.actor.org && typeof history.state?.selection === 'string'
          ? history.state.selection
          : next.params.project || '',
      )
      const target = top.current
      if (!target) return
      const previous = history.state?.scope === wsRef.current.actor.org ? history.state : {}
      target.scrollTo(0, 0)
      if (!previous?.scroll && !previous?.row) return
      const page = location.href
      const until = performance.now() + 2400
      const restore = () => {
        if (page !== location.href) return
        const row = previous.row
          ? target.querySelector<HTMLElement>('[data-record="' + CSS.escape(previous.row) + '"] button')
          : null
        if (
          !row &&
          performance.now() < until &&
          (target.querySelector('.waiting') || !target.querySelector('.content h1'))
        ) {
          requestAnimationFrame(restore)
          return
        }
        target.scrollTo(0, previous.scroll || 0)
        if (previous.row)
          (row || target.querySelector('input[type=search]') || target).focus({ preventScroll: true })
      }
      requestAnimationFrame(() => requestAnimationFrame(restore))
    }
    window.addEventListener('popstate', fn)
    return () => window.removeEventListener('popstate', fn)
  }, [])
  useEffect(() => {
    document.title =
      (route.view === 'builder' && !route.id ? 'New workflow' : sections[route.view]) +
      ' · ' +
      ws.actor.workspace +
      ' · Poggle'
  }, [route.view, ws.actor.workspace])
  useEffect(() => {
    refresh()
  }, [projectId, refresh])
  useEffect(() => {
    if (sessionStorage.getItem('poggle-switched') === ws.actor.org) {
      sessionStorage.removeItem('poggle-switched')
      play('account-switch')
    }
  }, [play, ws.actor.org])
  useEffect(() => {
    if (!notice) return
    if (
      notice.incident &&
      route.view === 'monitor' &&
      route.id === 'incidents' &&
      route.params.incident === notice.incident
    ) {
      setNotice(undefined)
      return
    }
    const n = setTimeout(() => setNotice(undefined), notice.severity === 'error' ? 8000 : 4800)
    return () => clearTimeout(n)
  }, [notice, route.view, route.id, route.params.incident])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (popup.type !== 'none') return
      if (e.key === 'Escape') {
        setDrawer(false)
        setNotice(undefined)
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        open('search')
        return
      }
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable]'))
      )
        return
      if (
        e.key === '/' &&
        route.view === 'map' &&
        route.id === 'paths' &&
        document.getElementById('map-directory')
      )
        return
      if (e.key === '?' || e.key === '/') {
        e.preventDefault()
        open(e.key === '?' ? 'shortcuts' : 'search')
      }
      if (e.key === 'c') {
        e.preventDefault()
        open('new')
      }
      if (e.key === '[') {
        e.preventDefault()
        toggleNav()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  const queryDraft = useRef('')
  const ctx: Context = {
    queryDraft,
    ws,
    route,
    go,
    open,
    close,
    popup,
    project,
    selectProject,
    revision,
    refresh,
    notify,
    play,
    channel,
    prefs,
    unread,
    feed,
    seen,
    savePrefs,
    catalog: (key) => ws.projects.find((x) => x.id === key)?.name || (key ? 'Project' : 'Private'),
    run,
  }
  return (
    <AppContext.Provider value={ctx}>
      <div className={'shell' + (compact ? ' collapsed' : '') + (drawer ? ' drawer' : '')}>
        <a className="skip" href="#workspace-content">
          Skip to content
        </a>
        {drawer && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close menu"
            className="scrim"
            onClick={toggleNav}
          />
        )}
        <Sidebar toggle={toggleNav} compact={compact} drawer={drawer} />
        <div className="body-panel" inert={drawer || undefined}>
          <Topbar toggle={toggleNav} />
          <main
            id="workspace-content"
            tabIndex={-1}
            ref={top}
            onClickCapture={(e) => {
              const row = (e.target as HTMLElement).closest('[data-record]')
              if (row) row.querySelector('button')?.focus({ preventScroll: true })
            }}
          >
            <div className="content">
              {channel !== 'live' && channel !== 'connecting' && (
                <div className="network-note" role="status">
                  {channel === 'offline'
                    ? 'Offline. Reconnect to save changes.'
                    : 'Reconnecting to live updates. Checking every 12 seconds.'}
                  <Button variant="ghost" small onClick={refresh} icon={RefreshCw}>
                    Refresh
                  </Button>
                </div>
              )}
              <ErrorBoundary key={route.view + '-' + (route.id || '')}>
                <Suspense fallback={<Wait />}>
                  <Content view={route.view} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </main>
        </div>
        {popup.type !== 'none' && (
          <Suspense
            fallback={
              <div className="toast">
                <Wait />
              </div>
            }
          >
            <Dialogs key={popup.type} />
          </Suspense>
        )}
        {notice && popup.type === 'none' && (
          <div className="toast" role={notice.severity === 'error' ? 'alert' : 'status'}>
            {notice.severity === 'error' ? (
              <AlertCircle size={16} />
            ) : notice.severity === 'success' ? (
              <Check size={16} />
            ) : (
              <Bell size={16} />
            )}
            <div>
              <b>{notice.title}</b>
              {notice.message && <span>{notice.message}</span>}
            </div>
            {notice.action && (
              <Button
                small
                onClick={() => {
                  notice.action!.run()
                  setNotice(undefined)
                }}
              >
                {notice.action.label}
              </Button>
            )}
            <IconButton icon={X} label="Dismiss" size={14} onClick={() => setNotice(undefined)} />
          </div>
        )}
      </div>
    </AppContext.Provider>
  )
}

type NavItem = [View, LucideIcon]
const topItems: NavItem[] = [
  ['overview', LayoutGrid],
  ['sessions', Clock],
  ['handoffs', ArrowRightLeft],
  ['activity', Globe2],
  ['analytics', ChartNoAxesColumn],
]
const groupItems: NavItem[] = [
  ['projects', FolderKanban],
  ['work', ListChecks],
  ['workflows', Workflow],
  ['notes', FileText],
  ['library', LibraryBig],
  ['graph', Waypoints],
  ['agents', Users],
]
const assuranceItems: NavItem[] = [
  ['review', ClipboardCheck],
  ['changes', GitPullRequest],
  ['standards', ShieldCheck],
  ['runs', CircleCheck],
  ['effects', ScanSearch],
  ['tools', Wrench],
  ['rollouts', ListStart],
  ['monitor', Activity],
]
function Sidebar({ toggle, compact, drawer }: { toggle: () => void; compact: boolean; drawer: boolean }) {
  const { ws, route, go, open, play, unread, project } = useApp()
  const selected = listOf[route.view] || route.view
  const wide = !compact || drawer
  const [work, setWork] = useState(true),
    [proof, setProof] = useState(true)
  const role = admins(ws.actor)
  const handoff = useRemote(
    () => api.read('handoffs', { project: project?.id, limit: 100 }),
    project?.id || '*',
  )
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    if (selected === 'spaces' || groupItems.some((i) => i[0] === selected)) setWork(true)
    if (assuranceItems.some((i) => i[0] === selected)) setProof(true)
  }, [selected])
  useEffect(() => {
    if (drawer) nav.current?.querySelector('button')?.focus()
  }, [drawer])
  useEffect(() => {
    nav.current
      ?.querySelector<HTMLElement>('.nav-menu [aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [selected, wide, proof, work])
  const item = ([view, Icon]: NavItem) => {
    if (view === 'monitor' && !role) return null
    const n =
      view === 'monitor'
        ? ws.activeIncidents
        : view === 'tools'
          ? ws.toolsWaiting
          : view === 'review'
            ? ws.counts.review
            : view === 'activity'
              ? unread.length
              : view === 'handoffs'
                ? handoff.data?.items?.length
                : 0
    return (
      <button
        key={view}
        type="button"
        className={'nav-item' + (selected === view ? ' selected' : '')}
        title={sections[view]}
        aria-label={sections[view]}
        aria-current={selected === view ? 'page' : undefined}
        onClick={() => {
          go(view, undefined, {
            project: view === 'spaces' ? '' : view === 'settings' ? undefined : project?.id,
          })
          play('click')
        }}
      >
        <Icon />
        <span>{sections[view]}</span>
        {Number(n) > 0 && <em>{n > 99 ? '99+' : n}</em>}
      </button>
    )
  }
  return (
    <aside className="sidebar" ref={nav} aria-label="Main navigation">
      <div className="brand-row">
        {wide && (
          <button
            className="brand"
            type="button"
            onClick={() => go('overview')}
            aria-label="Poggle overview"
          >
            {media && <img src="/icon.png" alt="" />}Poggle
          </button>
        )}
        <IconButton
          icon={drawer ? X : wide ? PanelLeft : PanelLeftOpen}
          size={16}
          label={wide ? 'Close sidebar' : 'Open sidebar'}
          onClick={toggle}
        />
      </div>
      <button
        className="nav-item nav-search"
        title="Search"
        aria-label="Search"
        type="button"
        onClick={() => open('search')}
      >
        <Search />
        <span>Search</span>
        <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <nav className="nav-menu">
        {topItems.map(item)}
        {wide && (
          <button
            className="nav-group"
            aria-expanded={work}
            type="button"
            onClick={() => {
              setWork(!work)
              play('click')
            }}
          >
            <span>Workspace</span>
            {work ? <ChevronDown /> : <ChevronRight />}
          </button>
        )}
        {(work || !wide) && (
          <div className="nav-block">
            {groupItems.map(item)}
            {ws.actor.personal && item(['spaces', BookOpen])}
          </div>
        )}
        {wide && (
          <button
            className="nav-group"
            aria-expanded={proof}
            type="button"
            onClick={() => {
              setProof(!proof)
              play('click')
            }}
          >
            <span>Assurance</span>
            {proof ? <ChevronDown /> : <ChevronRight />}
          </button>
        )}
        {(proof || !wide) && <div className="nav-block">{assuranceItems.map(item)}</div>}
      </nav>
      <div className="side-bottom">
        {item(['settings', Settings2])}
        <button
          type="button"
          className="nav-item"
          title="Help & shortcuts"
          aria-label="Help and shortcuts"
          onClick={() => open('shortcuts')}
        >
          <CircleHelp />
          <span>Help & shortcuts</span>
          <kbd>?</kbd>
        </button>
        <button
          type="button"
          className="nav-item profile"
          title={ws.actor.name}
          onClick={() => go('settings', 'account')}
        >
          <i className="avatar">{initials(ws.actor.name)}</i>
          <span>{ws.actor.name}</span>
          <ChevronsUpDown />
        </button>
      </div>
    </aside>
  )
}
function WorkspaceList() {
  const { ws, play } = useApp()
  const result = useRemote(() => api.workspaces(), 'workspaces', false)
  const [q, set] = useState('')
  return (
    <div className="popover-switch">
      <strong>Switch workspace</strong>
      <Load data={result}>
        {(d) => {
          const items = d.items.filter((i: Row) => i.name.toLowerCase().includes(q.toLowerCase()))
          return (
            <>
              {d.items.length > 6 && <SearchBox placeholder="Find workspace" value={q} set={set} />}
              {items.map((i: Row) => (
                <button
                  key={i.id}
                  className="menu-row"
                  data-current={i.id === ws.actor.org}
                  onClick={() => {
                    if (i.id === ws.actor.org) return
                    sessionStorage.setItem('poggle-switched', i.id)
                    play('button-click')
                    location.assign('/auth/start?workspace=' + encodeURIComponent(i.id))
                  }}
                  type="button"
                  disabled={i.id === ws.actor.org}
                >
                  {i.personal ? <UserRound size={16} /> : <Building2 size={16} />}
                  <span>
                    {i.name}
                    <small>{i.personal ? 'Personal' : i.role}</small>
                  </span>
                  {i.id === ws.actor.org && <Check size={15} />}
                </button>
              ))}
              {!items.length && <p className="muted">No matching workspaces</p>}
            </>
          )
        }}
      </Load>
      <hr />
      <a className="menu-row" href="https://admetos.si/" rel="noreferrer" target="_blank">
        <ExternalLink size={15} />
        Manage in Admetos
      </a>
    </div>
  )
}
function Topbar({ toggle }: { toggle: () => void }) {
  const { ws, route, open, project, selectProject, unread, play, channel } = useApp()
  const [menu, set] = useState(''),
    [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const choose = (which: string) => {
    set(menu === which ? '' : which)
    setQ('')
    play(menu === which ? 'close' : 'popup-open')
  }
  const workspace = ws.actor.workspace
  useEffect(() => {
    if (!menu) return
    const click = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) set('')
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') set('')
    }
    document.addEventListener('pointerdown', click)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', click)
      document.removeEventListener('keydown', esc)
    }
  }, [menu])
  useEffect(() => {
    set('')
  }, [route])
  return (
    <header className="topbar">
      <IconButton className="mobile-nav" icon={PanelLeft} label="Show navigation" onClick={toggle} />
      <div className="breadcrumb" ref={ref}>
        <button
          className="scope-btn"
          type="button"
          aria-label={'Switch workspace, ' + workspace}
          onClick={() => choose('workspace')}
          aria-expanded={menu === 'workspace'}
        >
          {media ? <img src="/admetos.png" alt="" /> : <Box size={16} />}
          <span>{workspace}</span>
          <ChevronDown size={12} />
        </button>
        <i
          className={
            !ws.projects.length ||
            [
              'settings',
              'monitor',
              'tool',
              'transcript',
              'builder',
              'workflow',
              'capacity',
              'instance',
              'effect',
              'rollout',
              'map',
              'project',
              'task',
              'note',
              'run',
              'suite',
              'change',
              'graph',
              'spaces',
            ].includes(route.view)
              ? 'hide-small'
              : undefined
          }
        >
          /
        </i>
        <span className="route-crumb">
          {route.view === 'builder' && !route.id ? 'New workflow' : sections[route.view]}
        </span>
        {![
          'settings',
          'monitor',
          'tool',
          'transcript',
          'builder',
          'workflow',
          'capacity',
          'instance',
          'effect',
          'rollout',
          'map',
          'project',
          'task',
          'note',
          'run',
          'suite',
          'change',
          'graph',
          'spaces',
        ].includes(route.view) &&
          !!ws.projects.length && (
            <>
              <i className="project-divider">/</i>
              <button
                className="scope-btn project-btn"
                type="button"
                onClick={() => choose('project')}
                aria-label="Filter by project"
                aria-expanded={menu === 'project'}
              >
                <span>{project?.name || 'All projects'}</span>
                <ChevronDown size={12} />
              </button>
            </>
          )}
        {menu && (
          <div className="popover">
            {menu === 'workspace' ? (
              <WorkspaceList />
            ) : (
              <div className="popover-switch">
                <strong>Filter by project</strong>
                {ws.projects.length > 5 && <SearchBox value={q} set={setQ} placeholder="Find project" />}
                {route.view !== 'library' && (
                  <button
                    type="button"
                    className="menu-row"
                    onClick={() => {
                      selectProject('')
                      set('')
                    }}
                  >
                    <LayoutGrid size={15} />
                    <span>All projects</span>
                    {!project && <Check size={14} />}
                  </button>
                )}
                {ws.projects
                  .filter((p) => p.name.toLowerCase().includes(q.toLowerCase()))
                  .map((p) => (
                    <button
                      className="menu-row"
                      type="button"
                      key={p.id}
                      onClick={() => {
                        selectProject(p.id)
                        set('')
                      }}
                    >
                      <Box size={15} />
                      <span>{p.name}</span>
                      {project?.id === p.id && <Check size={14} />}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="actions">
        <IconButton icon={Plus} label="Create" className="phone-create" onClick={() => open('new')} />
        <Button icon={Plus} className="create" small onClick={() => open('new')}>
          Create
        </Button>
        <IconButton
          icon={Search}
          label="Search everywhere"
          className="top-search"
          onClick={() => open('search')}
        />
        <button
          className="icon-button bell"
          aria-label={'Notifications' + (unread.length ? ', ' + unread.length + ' unread' : '')}
          title={'Notifications · ' + channel}
          type="button"
          onClick={() => open('alerts')}
        >
          <Bell size={16} />
          {!!unread.length && <b>{unread.length > 99 ? '99+' : unread.length}</b>}
        </button>
      </div>
    </header>
  )
}
start()
