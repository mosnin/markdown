import { objectives, type Objective } from '../shared/objectives'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Client, explain } from './client'
import { sound, type Cue } from './sound'
import type {
  Channel,
  Feed,
  Modal,
  Notice,
  Popup,
  Prefs,
  Project,
  Route,
  Row,
  View,
  Workspace,
} from './types'
export const api = new Client()
export type Remote<T> = { data: T | undefined; error?: string; loading: boolean; reload: () => void }
export type Go = (
  view: View,
  id?: string,
  params?: Record<string, string | undefined>,
  replace?: boolean,
) => void
export type Context = {
  queryDraft: { current: string }
  ws: Workspace
  route: Route
  go: Go
  open: (type: Modal, data?: Row) => void
  close: (silent?: boolean) => void
  popup: Popup
  project: Project | undefined
  selectProject: (id: string) => void
  revision: number
  refresh: () => void
  notify: (n: Notice) => void
  play: (sound: Cue) => void
  channel: Channel
  prefs: Prefs
  unread: Feed[]
  feed: Feed[]
  seen: () => void
  savePrefs: (p: Prefs, version: number) => Promise<void>
  catalog: (project?: string | null) => string
  run: (action: () => Promise<unknown>, ok?: string, cue?: Cue) => Promise<boolean>
}
export const AppContext = createContext<Context>(null!)
export function useApp() {
  return useContext(AppContext)
}
export const useRemote = <T,>(f: () => Promise<T>, key: string, watch = true): Remote<T> => {
  const { revision } = useApp()
  const fresh = watch ? revision : 0
  const latest = useRef(f)
  latest.current = f
  const [attempt, setAttempt] = useState(0)
  const [cache, setCache] = useState<{ key: string; data?: T; error?: string }>()
  useEffect(() => {
    let current = true
    latest
      .current()
      .then((data) => {
        if (current) setCache({ key, data })
      })
      .catch((err) => {
        if (current) setCache({ key, error: explain(err) })
      })
    return () => {
      current = false
    }
  }, [fresh, attempt, key])
  return {
    data: cache?.key === key ? cache.data : undefined,
    error: cache?.key === key ? cache.error : undefined,
    loading: cache?.key !== key,
    reload: () => setAttempt((i) => i + 1),
  }
}
export function useRead<T = Row>(op: string, input: Row = {}, watch = true) {
  return useRemote(() => api.read<T>(op, input), op + JSON.stringify(input), watch)
}
export function useDebounce(s: string, ms = 170) {
  const [q, set] = useState(s)
  useEffect(() => {
    const n = setTimeout(() => set(s), ms)
    return () => clearTimeout(n)
  }, [s, ms])
  return q
}
export function useNow(ms = 1000) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const i = setInterval(() => set(Date.now()), ms)
    return () => clearInterval(i)
  }, [ms])
  return now
}
let edits = 0
export const allowNavigation = () => !edits || confirm('Discard unsaved changes?')
export function useUnsaved(dirty: boolean, guardNavigation = false) {
  useEffect(() => {
    if (!dirty) return
    if (guardNavigation) edits++
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', prevent)
    return () => {
      if (guardNavigation) edits--
      window.removeEventListener('beforeunload', prevent)
    }
  }, [dirty, guardNavigation])
}
export const eventName: Record<string, string> = {
  'project.created': 'Project created',
  'project.changed': 'Project updated',
  'project.suspended': 'Agent sessions suspended',
  'work.planned': 'Work planned',
  'work.handoff': 'Handoff ready',
  'work.review': 'Review requested',
  'reader.reserved': 'Evidence reading started',
  'reader.completed': 'Evidence ready for review',
  'reader.blocked': 'Evidence reader stopped',
  'reader.timeout': 'Evidence reader timed out',
  'work.accepted': 'Work accepted',
  'work.blocked': 'Work blocked',
  'work.cancel': 'Work cancelled',
  'work.reopen': 'Work reopened',
  'work.reopened': 'Inputs changed',
  'work.revise': 'Work revised',
  'session.expired': 'Assignment expired',
  'session.started': 'Session started',
  'session.checkpoint': 'Checkpoint saved',
  'review.accept': 'Review accepted',
  'review.return': 'Changes requested',
  'policy.changed': 'Workspace policy changed',
  'note.saved': 'Revision saved',
  'library.folder.create': 'Folder created',
  'library.folder.update': 'Folder updated',
  'library.folder.remove': 'Folder removed',
  'library.link.add': 'Source linked',
  'library.link.move': 'Source link moved',
  'library.link.remove': 'Source unlinked',
  'workflow.draft': 'Workflow draft saved',
  'effect.approved': 'Effect check approved',
  'effect.retired': 'Effect check retired',
  'effect.verified': 'Effect verified',
  'effect.unknown': 'Effect unconfirmed',
  'effect.refuted': 'Effect refuted',
  'stream.created': 'Subscription created',
  'stream.held': 'Delivery stopped',
  'stream.paused': 'Delivery paused',
  'stream.active': 'Delivery resumed',
  'stream.retired': 'Subscription retired',
  'workflow.held': 'Workflow needs attention',
  'workflow.paused': 'Workflow paused',
  'workflow.archived': 'Workflow archived',
  'workflow.active': 'Workflow activated',
  'workflow.started': 'Workflow run started',
  'workflow.skipped': 'Workflow start skipped',
  'workflow.complete': 'Workflow completed',
  'workflow.cancelled': 'Workflow run cancelled',
  'workflow.invalidated': 'Changed inputs cancelled workflow runs',
  'library.source': 'Source added',
  'library.relation.added': 'Related source added',
  'library.relation.removed': 'Related source removed',
  'library.export': 'Library export started',
  'library.import': 'Library imported',
  'library.staged': 'Library import started',
  'change.requested': 'Note review requested',
  'change.approve': 'Note change approved',
  'change.promote': 'Note changes published',
  'change.withdraw': 'Note change withdrawn',
  'change.return': 'Note changes requested',
  'change.comment': 'Review comment added',
  'change.undone': 'Note changes reversed',
  'change.rules': 'Note review rules updated',
  'reproduction.started': 'Independent check started',
  'reproduction.expired': 'Independent check expired',
  'reproduction.matched': 'Result reproduced',
  'reproduction.mismatch': 'Reproduction did not match',
  'suite.published': 'Standard published',
  'preferences.changed': 'Settings updated',
  'verification.pass': 'Checks passed',
  'tool.pending': 'Tool approval requested',
  'tool.approved': 'Tool approved',
  'tool.started': 'Tool taken by runner',
  'tool.rejected': 'Tool request rejected',
  'tool.reported': 'Tool result reported',
  'tool.unknown': 'Check tool outcome',
  'tool.confirmed': 'Tool effect confirmed',
  'tool.no_effect': 'No tool effect',
  'tool.expired': 'Tool approval expired',
  'tool.cancelled': 'Tool request cancelled',
  'search.policy': 'Search settings updated',
  'history.appended': 'Session entry shared',
  'history.erased': 'Session history erased',
  'history.policy': 'History settings updated',
  'session.advise': 'Session guidance sent',
  'session.confirm': 'Acknowledgement requested',
  'session.acknowledged': 'Guidance acknowledged',
  'session.pause': 'Session paused',
  'session.resume': 'Session resumed',
  'session.stop': 'Session stopped',
  'rollout.open': 'Rollout opened',
  'rollout.step': 'Rollout step recorded',
  'rollout.submit': 'Rollout ready for review',
  'rollout.approve': 'Rollout approved',
  'rollout.canary': 'Canary started',
  'rollout.resume': 'Rollout resumed',
  'rollout.sample': 'Measurement recorded',
  'rollout.complete': 'Rollout checks completed',
  'rollout.halted': 'Rollout stopped',
  'verification.fail': 'Checks failed',
  'verification.hold': 'Checks on hold',
  'grant.revoked': 'Access revoked',
  'incident.opened': 'Incident opened',
  'incident.acknowledged': 'Incident acknowledged',
  'incident.recovered': 'Recovered',
  'incident.resolved': 'Incident resolved',
  'incident.disabled': 'Incident ended with rule disabled',
  'objective.saved': 'Alert rule saved',
  'objective.disabled': 'Alert rule turned off',
}
export const eventTitle = (e: Feed) => {
  const title = eventName[e.kind] || e.kind.replaceAll('.', ' ')
  if (e.kind.startsWith('incident.') && e.detail && Object.hasOwn(objectives, e.detail.kind))
    return title + ' · ' + objectives[e.detail.kind as Objective].title
  return title
}
export function destination(e: Feed, go: Go) {
  if (e.kind.startsWith('incident.')) return go('monitor', 'incidents', { incident: e.ref })
  if (e.kind.startsWith('objective.')) return go('monitor', 'rules')
  if (e.kind.startsWith('library.link.') && e.detail.target)
    return go('note', e.detail.target, { project: e.project || undefined })
  if (e.kind.startsWith('library.') && !e.ref.startsWith('note_'))
    return go('library', undefined, { project: e.project || undefined })
  if (e.kind.startsWith('history.') && e.detail.session)
    return go('transcript', e.detail.session, { project: e.project || undefined })
  if (e.kind.startsWith('tool.') && e.detail.call)
    return go('tool', e.detail.call, { project: e.project || undefined })
  if (e.ref.startsWith('eff_'))
    return go('effect', e.ref, { project: e.project || undefined, observation: e.detail.observation })
  if (e.kind.startsWith('stream.')) return go('settings', 'connections', { scope: e.project || undefined })
  if (e.ref.startsWith('flw_')) return go('workflow', e.ref, { project: e.project || undefined })
  if (e.ref.startsWith('wfr_')) return go('instance', e.ref, { project: e.project || undefined })
  if (e.ref.startsWith('rol_')) return go('rollout', e.ref, { project: e.project || undefined })
  if (e.ref.startsWith('chg_')) return go('change', e.ref, { project: e.project || undefined })
  if (e.kind === 'change.rules') return go('changes', undefined, { project: e.project || undefined })
  if (e.ref.startsWith('tsk_')) return go('task', e.ref)
  if (e.ref.startsWith('note_')) return go('note', e.ref)
  if (e.ref.startsWith('prj_')) return go('project', e.ref)
  if (e.ref.startsWith('run_')) return go('run', e.ref)
  if (e.kind === 'suite.published') return go('suite', e.detail.slug, { project: e.project || undefined })
  if (e.kind.startsWith('grant.')) return go('settings', 'access')
  if (e.kind === 'policy.changed') return go('settings', 'workspace')
  go('settings', 'appearance')
}
export function category(e: Feed): Prefs['notify'][number] | null {
  switch (e.kind) {
    case 'incident.opened':
    case 'incident.recovered':
    case 'incident.resolved':
    case 'incident.disabled':
      return 'incidents'
    case 'incident.acknowledged':
    case 'objective.saved':
    case 'objective.disabled':
      return null
    case 'tool.pending':
    case 'session.confirm':
    case 'rollout.submit':
    case 'rollout.approve':
    case 'change.requested':
    case 'change.return':
    case 'change.approve':
    case 'change.comment':
    case 'reproduction.matched':
    case 'work.review':
    case 'review.return':
      return 'review'
    case 'effect.refuted':
    case 'stream.held':
    case 'workflow.held':
    case 'workflow.cancelled':
    case 'workflow.invalidated':
    case 'tool.unknown':
    case 'tool.rejected':
    case 'session.stop':
    case 'session.pause':
    case 'rollout.halted':
    case 'reproduction.mismatch':
    case 'reproduction.unresolved':
    case 'reader.timeout':
    case 'reader.blocked':
    case 'work.blocked':
    case 'session.expired':
    case 'verification.fail':
      return 'blocked'
    case 'change.promote':
    case 'workflow.complete':
    case 'work.accepted':
    case 'review.accept':
      return 'accepted'
    case 'work.handoff':
      return 'handoff'
    case 'rollout.sample':
    case 'preferences.changed':
    case 'session.checkpoint':
      return null
    default:
      return 'updates'
  }
}
export function interested(ws: Workspace, e: Feed) {
  const event = category(e)
  return !!event && ws.actor.actor !== e.actor && ws.preferences.notify.includes(event)
}
export function announce(ws: Workspace, e: Feed, navigate?: () => void) {
  if (!interested(ws, e)) return
  const title = eventTitle(e)
  const p = ws.preferences
  const sub = ws.projects.find((x) => x.id === e.project)?.name
  if (
    document.hidden &&
    p.desktop &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      const notification = new Notification(title, {
        body: sub || ws.actor.workspace,
        tag: 'poggle-' + ws.actor.org,
        icon: '/icon.png',
        silent: true,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        navigate?.()
      }
    } catch {}
  }
  const topic = category(e)
  if (topic) sound(p.soundMap[topic], p)
}
export function useChannel(org: string, refresh: () => void) {
  const [channel, set] = useState<Channel>('connecting')
  const current = useRef(refresh)
  current.current = refresh
  useEffect(() => {
    let alive = true,
      ws: WebSocket | undefined,
      tries = 0,
      last = 0
    let next: ReturnType<typeof setTimeout>,
      poll: ReturnType<typeof setTimeout>,
      pulse: ReturnType<typeof setInterval>
    const reconnect = () => {
      if (!alive) return
      clearInterval(pulse)
      set(navigator.onLine ? 'polling' : 'offline')
      clearTimeout(next)
      next = setTimeout(start, Math.min(30000, 500 * 2 ** Math.min(tries++, 6)) + Math.random() * 650)
    }
    const start = () => {
      if (!alive) return
      if (!navigator.onLine) {
        reconnect()
        return
      }
      if (ws && ws.readyState <= 1) return
      const u = new URL('/live', location.href)
      u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      u.searchParams.set('workspace', org)
      try {
        const socket = new WebSocket(u)
        ws = socket
        socket.onmessage = (e) => {
          if (!alive || socket !== ws) return
          last = Date.now()
          if (e.data === 'ready') {
            set('live')
            tries = 0
            current.current()
            clearInterval(pulse)
            pulse = setInterval(() => {
              if (socket.readyState !== 1) return
              if (Date.now() - last > 65000) {
                socket.close()
                return
              }
              socket.send('ping')
            }, 25000)
          }
          if (e.data === 'changed') current.current()
        }
        socket.onerror = () => socket.close()
        socket.onclose = () => {
          if (socket === ws) reconnect()
        }
      } catch {
        reconnect()
      }
    }
    const fallback = () => {
      if (!alive) return
      if (!document.hidden && navigator.onLine && ws?.readyState !== 1) current.current()
      poll = setTimeout(fallback, 12000)
    }
    const visible = () => {
      if (!document.hidden && navigator.onLine) {
        current.current()
        start()
      }
    }
    const offline = () => {
      set('offline')
      ws?.close()
    }
    start()
    poll = setTimeout(fallback, 12000)
    window.addEventListener('online', visible)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      ws?.close()
      clearInterval(pulse)
      clearTimeout(poll)
      clearTimeout(next)
      window.removeEventListener('online', visible)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [org])
  return channel
}
