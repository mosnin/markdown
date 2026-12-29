import type { preferences, policy, Principal, Row } from '../src/model'
import type { z } from 'zod'
export type Prefs = z.infer<typeof preferences>
export type Limits = z.infer<typeof policy>
export type { Principal, Row }
export interface Project {
  id: string
  name: string
  goal: string
  status: 'active' | 'paused' | 'archived'
  author: string
  version: number
  source: string | null
  budget: number
  spent: number
  max_active: number
  updated: number
  created: number
}
export interface Workspace {
  actor: Principal
  policy: Limits
  policyVersion: number
  readers?: Row
  processors?: { enabled: boolean; used: number; daily: number; resume: number | null }
  preferences: Prefs
  preferencesVersion: number
  projects: Project[]
  moreProjects: boolean
  cursor: number
  read: number
  now: number
  toolsWaiting?: number
  activeIncidents?: number
  counts: Record<string, number>
  activity: { active: number | null; sessions: number; actors: number }
  budget?: {
    used: { tokens: number; cents: number }
    reserved: { tokens: number; cents: number }
    tokens: number | null
    cents: number | null
    active: number
  }
}
export interface Feed {
  seq: number
  project: string | null
  kind: string
  ref: string
  actor: string
  name: string
  created: number
  detail: Row
  request: string
}
export type View =
  | 'library'
  | 'find'
  | 'transcript'
  | 'effects'
  | 'effect'
  | 'tools'
  | 'tool'
  | 'workflows'
  | 'workflow'
  | 'capacity'
  | 'builder'
  | 'instance'
  | 'rollouts'
  | 'rollout'
  | 'map'
  | 'spaces'
  | 'overview'
  | 'projects'
  | 'work'
  | 'sessions'
  | 'handoffs'
  | 'review'
  | 'notes'
  | 'changes'
  | 'change'
  | 'activity'
  | 'graph'
  | 'analytics'
  | 'settings'
  | 'standards'
  | 'runs'
  | 'agents'
  | 'monitor'
  | 'task'
  | 'note'
  | 'run'
  | 'project'
  | 'suite'
export type Route = { view: View; id?: string; params: Record<string, string> }
export type Modal =
  | 'folder'
  | 'sourceNew'
  | 'sourceLink'
  | 'libraryTransfer'
  | 'relation'
  | 'sourcePlan'
  | 'effectAction'
  | 'streamSettings'
  | 'meaningSettings'
  | 'historyPolicy'
  | 'recall'
  | 'record'
  | 'eraseHistory'
  | 'libraryCheckpoint'
  | 'search'
  | 'new'
  | 'project'
  | 'task'
  | 'note'
  | 'suite'
  | 'shortcuts'
  | 'alerts'
  | 'objective'
  | 'incident'
  | 'check'
  | 'deliveries'
  | 'resultsFile'
  | 'verifyRunner'
  | 'access'
  | 'assign'
  | 'revoke'
  | 'editProject'
  | 'revise'
  | 'decision'
  | 'step'
  | 'share'
  | 'startRollout'
  | 'steer'
  | 'toolDecision'
  | 'flowAction'
  | 'rolloutAction'
  | 'proposal'
  | 'rules'
  | 'vote'
  | 'batch'
  | 'export'
  | 'none'
export type Popup = { type: Modal; data?: Row }
export type Channel = 'connecting' | 'live' | 'offline' | 'polling'
export type Notice = {
  title: string
  incident?: string
  message?: string
  severity?: 'error' | 'success' | 'normal'
  action?: { label: string; run: () => void }
}
export const admins = (actor: Principal) => ['owner', 'admin'].includes(actor.role)
export const managed = (project: Project | undefined, actor: Principal) =>
  !!project && (admins(actor) || project.author === actor.actor)
export const sections: Record<View, string> = {
  library: 'Library',
  find: 'Project search',
  effects: 'Effect checks',
  effect: 'Effect checks',
  tools: 'Tool calls',
  transcript: 'Session history',
  tool: 'Tool calls',
  workflows: 'Workflows',
  workflow: 'Workflows',
  capacity: 'Capacity',
  builder: 'Edit workflow',
  instance: 'Workflow run',
  rollouts: 'Rollouts',
  rollout: 'Rollouts',
  map: 'Product map',
  spaces: 'Personal Spaces',
  overview: 'Overview',
  projects: 'Projects',
  work: 'Work',
  sessions: 'Sessions',
  handoffs: 'Handoffs',
  review: 'Review queue',
  notes: 'Notes',
  activity: 'Activity feed',
  changes: 'Changes',
  change: 'Changes',
  graph: 'Work graph',
  analytics: 'Analytics',
  settings: 'Settings',
  standards: 'Standards',
  runs: 'Verifications',
  agents: 'Agents',
  monitor: 'Monitoring',
  task: 'Work',
  note: 'Notes',
  run: 'Verifications',
  project: 'Projects',
  suite: 'Standards',
}
export const listOf: Partial<Record<View, View>> = {
  task: 'work',
  project: 'projects',
  note: 'notes',
  change: 'changes',
  transcript: 'sessions',
  effect: 'effects',
  tool: 'tools',
  builder: 'workflows',
  workflow: 'workflows',
  capacity: 'workflows',
  instance: 'workflows',
  rollout: 'rollouts',
  run: 'runs',
  suite: 'standards',
}
export function locationRoute(start: View): Route {
  const [, app, page, arg, param] = location.pathname.split('/')
  const params = Object.fromEntries(new URLSearchParams(location.search))
  if (app === 'app' && page === 'evals' && arg === 'runs' && param)
    return { view: 'run', id: param, params }
  const view: View = page && Object.hasOwn(sections, page) ? (page as View) : start
  return { view, id: arg || undefined, params }
}
export function href(view: View, id?: string, params?: Record<string, string | undefined>) {
  const path = view === 'run' && id ? 'evals/runs' : view
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) if (v) query.set(k, v)
  return (
    '/app/' + path + (id ? '/' + encodeURIComponent(id) : '') + (query.size ? '?' + query.toString() : '')
  )
}
export const money = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n / 100)
export const number = (n: number | null | undefined) => new Intl.NumberFormat('en-US').format(n ?? 0)
export const short = (id: string | undefined | null) => id?.split('_').at(-1)?.slice(0, 8) ?? '—'
export function relative(ms: number, now = Date.now()): string {
  const delta = now - ms
  if (!Number.isFinite(delta)) return '—'
  if (delta < 0) return 'in ' + relative(now + delta, now)
  if (delta < 60000) return 'now'
  if (delta < 3600000) return Math.floor(delta / 60000) + 'm'
  if (delta < 86400000) return Math.floor(delta / 3600000) + 'h'
  if (delta < 86400000 * 14) return Math.floor(delta / 86400000) + 'd'
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
export const date = (value: number, tz?: string) =>
  new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz || 'UTC',
    timeZoneName: 'short',
  })
export const capitalize = (s: string) =>
  s ? String(s).slice(0, 1).toUpperCase() + String(s).slice(1).replaceAll('_', ' ') : '—'
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0])
    .join('')
    .toUpperCase()
export const defined = (v: FormDataEntryValue | null) => v?.toString().trim() || undefined
export const uniqueKey = () => crypto.randomUUID()
