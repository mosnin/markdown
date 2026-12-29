import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Building2,
  Check,
  Download,
  FileText,
  KeyRound,
  ListChecks,
  LogOut,
  Paintbrush,
  Play,
  Plus,
  RefreshCcw,
  RefreshCw,
  ShieldCheck,
  Search,
  SlidersHorizontal,
  Terminal,
  Cable,
  UserRound,
  Volume2,
  type LucideIcon,
} from 'lucide-react'
import { api, useApp, useRead, useRemote, useUnsaved } from './use'
import {
  Button,
  Block,
  Copy,
  Empty,
  Facts,
  Failure,
  Field,
  IconButton,
  Identifier,
  Load,
  PageTitle,
  SearchBox,
  Segments,
  Select,
  Status,
  Subhead,
  Toggle,
  When,
} from './parts'
import {
  admins,
  capitalize,
  date,
  initials,
  money,
  number,
  sections,
  type Limits,
  type Prefs,
  type Row,
  type View,
} from './types'
import { sound, soundAvailable, type Cue } from './sound'
import { cues, defaultSounds, topics, type Topic } from '../shared/cues'
import { explain } from './client'
import { downloadJson } from './lists'
import { defaultsFor } from './activation-model'
import { ServiceAccess } from './activation'
import { Connections } from './connections'
import Monitoring from './monitoring'
import { FleetSetup, AgentResources } from './fleet'
import { runnerEnvironment } from './fleet-groups'
import { ProjectPreferences } from './search-settings'

const pages: [string, string, LucideIcon][] = [
  ['account', 'Account', UserRound],
  ['appearance', 'Appearance', Paintbrush],
  ['defaults', 'Defaults', SlidersHorizontal],
  ['notifications', 'Notifications', Bell],
  ['workspace', 'Workspace', Building2],
  ['context', 'Project context', Search],
  ['agents', 'Agent setup', Terminal],
  ['access', 'Agent access', KeyRound],
  ['activation', 'Service access', ListChecks],
  ['connections', 'Connections', Cable],
  ['audit', 'Access history', ShieldCheck],
]
export default function Settings() {
  const { ws, route, go } = useApp()
  const admin = admins(ws.actor)
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.settings-nav')
    const tab = bar?.querySelector<HTMLElement>('[aria-current=page]')
    if (!bar || !tab || bar.scrollWidth <= bar.clientWidth) return
    const outer = bar.getBoundingClientRect(),
      inner = tab.getBoundingClientRect()
    if (inner.left < outer.left || inner.right > outer.right)
      bar.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2
  }, [route.id, admin])
  if (route.view === 'monitor')
    return admin ? (
      <Monitoring />
    ) : (
      <Empty
        title="Administrator access required"
        description="Workspace owners and administrators can open monitoring."
      />
    )
  const section = pages.some(([id]) => id === route.id) ? route.id! : 'account'
  const groups = pages.filter(
    ([key]) => admin || !['access', 'audit', 'activation', 'connections'].includes(key),
  )
  return (
    <>
      <PageTitle
        title="Settings"
        meta={
          <>
            {ws.actor.workspace}
            <span>/</span>
            {capitalize(ws.actor.role)}
          </>
        }
      />
      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings navigation">
          {groups.map(([id, name, Icon]) => (
            <button
              type="button"
              className={id === 'workspace' ? 'workspace-tab' : ''}
              key={id}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => go('settings', id)}
            >
              <Icon size={15} />
              {name}
            </button>
          ))}
        </nav>
        <div className="settings-panel" key={section}>
          {section === 'account' ? (
            <Account />
          ) : ['appearance', 'defaults', 'notifications'].includes(section) ? (
            <Personal panel={section} />
          ) : section === 'workspace' ? (
            <Policy />
          ) : section === 'context' ? (
            <ProjectPreferences />
          ) : section === 'agents' ? (
            <AgentSetup />
          ) : admin && section === 'activation' ? (
            <ServiceAccess />
          ) : admin && section === 'connections' ? (
            <Connections />
          ) : admin ? (
            <Grants audit={section === 'audit'} />
          ) : (
            <Empty title="Workspace owners and administrators only" />
          )}
        </div>
      </div>
    </>
  )
}
function Account() {
  const { ws, channel, run, play } = useApp()
  const user = ws.actor
  const choices = useRemote(() => api.workspaces(), 'workspaces', false)
  const row = choices.data?.items.find((x: Row) => x.id === user.org)
  const [busy, set] = useState(false)
  const logout = async () => {
    set(true)
    const ok = await run(() => api.logout())
    if (!ok) set(false)
  }
  return (
    <div className="settings-sections">
      <Block title="Account">
        <div className="profile-line">
          <i className="avatar">{initials(user.name)}</i>
          <div className="grow">
            <h3>{user.name}</h3>
            <p>Signed in through Admetos</p>
          </div>
          <span className={'channel ' + channel}>{capitalize(channel)}</span>
        </div>
        <Facts
          items={[
            ['Identity', <Identifier full id={user.actor} />],
            ['Workspace', <Identifier full id={user.org} />],
            ['Role', capitalize(user.role)],
            ['Access valid until', <When full at={user.expires} />],
          ]}
        />
        <div className="flex wrap account-actions">
          <a href="https://admetos.si/dashboard" target="_blank" className="btn" rel="noreferrer">
            Admetos account <ArrowUpRight size={14} />
          </a>
          <Button onClick={logout} icon={LogOut} variant="ghost" disabled={busy}>
            {busy ? 'Signing out…' : 'Sign out of Poggle'}
          </Button>
        </div>
      </Block>
      <Block
        title="Workspaces"
        description="Switching verifies your membership and access with Admetos. Saved settings apply to this workspace."
      >
        <Load data={choices}>
          {(res) => (
            <div className="setting-list">
              {res.items.map((x: Row) => (
                <div className="setting-row" key={x.id}>
                  {x.personal ? <UserRound size={16} /> : <Building2 size={16} />}
                  <div className="grow">
                    <h3>{x.name}</h3>
                    <p>{x.personal ? 'Personal' : capitalize(x.role)}</p>
                  </div>
                  {x.id === user.org ? (
                    <span className="inline muted">
                      <Check size={14} />
                      Current
                    </span>
                  ) : (
                    <Button
                      small
                      onClick={() => {
                        sessionStorage.setItem('poggle-switched', x.id)
                        play('button-click')
                        location.assign('/auth/start?workspace=' + encodeURIComponent(x.id))
                      }}
                    >
                      Switch
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Load>
        {row && (
          <a
            href={'https://admetos.si/orgs/' + encodeURIComponent(row.slug)}
            target="_blank"
            rel="noreferrer"
            className="text-link"
          >
            Manage workspace and membership <ArrowUpRight size={14} />
          </a>
        )}
      </Block>
      <Block
        title="Admetos products"
        description="Manage connected products or open your existing private Spaces library. Opening a link does not grant project access."
      >
        <div className="link-stack">
          <a
            className="text-link"
            href={
              'https://admetos.si/dashboard/products/poggle' +
              (row ? '?org=' + encodeURIComponent(row.slug) : '')
            }
            target="_blank"
            rel="noreferrer"
          >
            Poggle in Admetos <ArrowUpRight size={14} />
          </a>
          <a
            className="text-link"
            href="https://www.poggle.xyz/app/spaces"
            target="_blank"
            rel="noreferrer"
          >
            Personal Spaces <ArrowUpRight size={14} />
          </a>
        </div>
      </Block>
    </div>
  )
}
function useDraft<T extends Row>(current: T, revision: number) {
  const [form, set] = useState<T>(current),
    [base, setBase] = useState({ values: current, revision })
  const dirty = JSON.stringify(base.values) !== JSON.stringify(form)
  const changed = revision > base.revision
  const reset = () => {
    set(current)
    setBase({ values: current, revision })
  }
  const accept = (values: T, revision: number) => {
    set(values)
    setBase({ values, revision })
  }
  useEffect(() => {
    if (!dirty && changed) reset()
  }, [revision, dirty])
  useUnsaved(dirty, true)
  return {
    form,
    reset,
    accept,
    dirty,
    changed,
    patch: (next: Partial<T>) => set((p) => ({ ...p, ...next })),
    base: base.revision,
  }
}
function Actions({
  dirty,
  changed,
  pending,
  reset,
  error,
  label = 'Save changes',
}: {
  dirty: boolean
  changed: boolean
  pending: boolean
  reset: () => void
  error?: string
  label?: string
}) {
  return (
    <div className="settings-actions">
      {changed && dirty ? (
        <Failure
          message="Settings changed in another tab. Reload to edit the current version."
          reload={reset}
        />
      ) : (
        error && <Failure message={error} />
      )}
      <div className="flex wrap between">
        <small>{pending ? 'Saving…' : dirty ? 'Unsaved changes' : 'Up to date'}</small>
        <div className="actions">
          <Button small variant="ghost" onClick={reset} disabled={!dirty || pending}>
            Discard
          </Button>
          <Button small type="submit" variant="primary" disabled={pending || changed || !dirty}>
            {label}
          </Button>
        </div>
      </div>
    </div>
  )
}
function Setting({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <h3>{title}</h3>
        {detail && <p>{detail}</p>}
      </div>
      {children}
    </div>
  )
}
const topicsLabels: Record<Topic, [string, string]> = {
  review: ['Reviews', 'New submissions and requested changes.'],
  blocked: ['Blocked work', 'Failed checks, expired sessions and blockers.'],
  accepted: ['Accepted work', 'Tasks accepted by a reviewer or policy.'],
  handoff: ['Handoffs', 'Work ready for a successor.'],
  incidents: ['Monitoring incidents', 'A threshold was breached, recovered or closed.'],
  updates: ['Other activity', 'New plans, standards, notes and access changes.'],
}
function localTimezones() {
  try {
    return Array.from(
      new Set([
        'UTC',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...Intl.supportedValuesOf('timeZone'),
      ]),
    )
  } catch {
    return ['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone]
  }
}
function Personal({ panel }: { panel: string }) {
  const { prefs, savePrefs, ws, notify, play } = useApp()
  const draft = useDraft<Prefs>(prefs, ws.preferencesVersion)
  const { form: f, patch } = draft
  const [pending, busy] = useState(false),
    [error, show] = useState('')
  const [permission, mark] = useState<string>(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  )
  const options = useMemo(localTimezones, [])
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (pending || !draft.dirty || draft.changed) return
    busy(true)
    show('')
    try {
      await savePrefs(f, draft.base)
      draft.accept(f, draft.base + 1)
      notify({ title: 'Preferences saved', severity: 'success' })
      sound('confirmation', f)
    } catch (e) {
      show(explain(e))
      play('error')
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    if (panel !== 'appearance') return
    const t = document.documentElement.dataset
    t.theme = f.theme
    t.density = f.density
    t.accent = f.accent
    t.motion = f.motion
    return () => {
      t.theme = prefs.theme
      t.density = prefs.density
      t.accent = prefs.accent
      t.motion = prefs.motion
    }
  }, [panel, f, prefs])
  const desktop = async (v: boolean) => {
    if (!v) {
      patch({ desktop: false })
      return
    }
    if (typeof Notification === 'undefined') return
    try {
      const status = await Notification.requestPermission()
      mark(status)
      if (status === 'granted') patch({ desktop: true })
      else show('Enable notifications for this site in your browser settings.')
    } catch {
      show('The browser could not request notification access.')
    }
  }
  return (
    <form className="settings-sections" onSubmit={save}>
      {panel === 'appearance' ? (
        <>
          <Block title="Appearance" description="Preview changes here, then save them to this workspace.">
            <div className="setting-list">
              <Setting title="Theme">
                <Segments
                  label="Theme"
                  value={f.theme}
                  change={(v) => patch({ theme: v as Prefs['theme'] })}
                  options={['dark', 'light', 'system']}
                />
              </Setting>
              <Setting title="Accent" detail="Charts, links and selected controls.">
                <Select
                  label="Accent"
                  value={f.accent}
                  change={(v) => patch({ accent: v as Prefs['accent'] })}
                  options={['blue', 'green', 'amber', 'violet', 'graphite']}
                />
              </Setting>
              <Setting title="Density">
                <Segments
                  label="Density"
                  value={f.density}
                  change={(v) => patch({ density: v as Prefs['density'] })}
                  options={['compact', 'regular', 'roomy']}
                />
              </Setting>
              <Setting title="Sidebar" detail="Press [ to toggle it on desktop.">
                <Segments
                  label="Sidebar layout"
                  value={f.sidebar}
                  change={(v) => patch({ sidebar: v as Prefs['sidebar'] })}
                  options={[
                    ['full', 'Full'],
                    ['compact', 'Icons'],
                  ]}
                />
              </Setting>
              <Toggle
                title="Reduce motion"
                detail="Keep interactions still even when the system allows animation."
                checked={f.motion === 'reduced'}
                change={(v) => patch({ motion: v ? 'reduced' : 'system' })}
              />
            </div>
          </Block>
          <div className="appearance-preview">
            <div className="flex between wrap">
              <small>Preview</small>
              <span className="inline accent">
                <Activity size={14} />
                Verification
              </span>
            </div>
            <div className="flex between wrap">
              <span className="inline">
                <FileText size={15} />
                Check the release notes
              </span>
              <Status state="review" />
            </div>
            <progress aria-label="Example progress" value={3} max={4} />
          </div>
        </>
      ) : panel === 'defaults' ? (
        <Block title="Defaults" description="Choose how Poggle opens in this workspace.">
          <div className="setting-list">
            <Setting title="Start page">
              <Select
                label="Start page"
                value={f.start}
                change={(v) => patch({ start: v as Prefs['start'] })}
                options={(
                  [
                    'overview',
                    'work',
                    'workflows',
                    'library',
                    'sessions',
                    'projects',
                    'review',
                    'handoffs',
                    'notes',
                    'activity',
                  ] as View[]
                ).map((v) => [v, sections[v]])}
              />
            </Setting>
            <Setting title="Work order">
              <Select
                label="Work order"
                value={f.sort}
                options={[
                  ['priority', 'Priority'],
                  ['recent', 'Last updated'],
                  ['due', 'Due date'],
                ]}
                change={(v) => patch({ sort: v as Prefs['sort'] })}
              />
            </Setting>
            <Setting title="Overview time range">
              <Segments
                label="Overview time range"
                value={String(f.digestDays)}
                change={(v) => patch({ digestDays: Number(v) as 7 | 14 | 30 })}
                options={[
                  ['7', '7 days'],
                  ['14', '14 days'],
                  ['30', '30 days'],
                ]}
              />
            </Setting>
            <Setting
              title="Time zone"
              detail="Timestamps use this zone. Daily usage and budgets reset in UTC."
            >
              <Select
                label="Time zone"
                value={f.timezone}
                change={(v) => patch({ timezone: v })}
                options={[...new Set([f.timezone, ...options])].map((t) => [t, t])}
              />
            </Setting>
          </div>
          <p className="muted">Local display · {date(ws.now, f.timezone)}</p>
        </Block>
      ) : (
        <>
          <Block
            title="Notifications"
            description="Choose which updates from other people and agents appear in your inbox."
          >
            <div className="setting-list">
              <Toggle
                title="Desktop notifications"
                detail={
                  permission === 'unsupported'
                    ? 'Unsupported in this browser.'
                    : permission === 'denied'
                      ? 'Your browser currently blocks notifications.'
                      : 'Notify when Poggle is open in the background.'
                }
                checked={f.desktop && permission === 'granted'}
                disabled={permission === 'unsupported'}
                change={desktop}
              />
              <Toggle
                title="Sounds"
                detail={
                  soundAvailable
                    ? 'Play Product Pro cues for actions and updates.'
                    : 'Product audio is unavailable in this build.'
                }
                disabled={!soundAvailable}
                checked={f.sounds && soundAvailable}
                change={(v) => patch({ sounds: v })}
              />
              <Setting title="Volume" detail={f.volume + '%'}>
                <div className="flex">
                  <input
                    aria-label="Volume"
                    type="range"
                    value={f.volume}
                    disabled={!f.sounds || !soundAvailable}
                    min={0}
                    max={100}
                    onChange={(e) => patch({ volume: Number(e.target.value) })}
                  />
                  <IconButton
                    label="Preview sound"
                    icon={Volume2}
                    disabled={!f.sounds || !soundAvailable || !f.volume}
                    onClick={() => sound('confirmation', f, true)}
                  />
                </div>
              </Setting>
            </div>
          </Block>
          <Block title="Events and sounds">
            <div className="setting-list">
              {topics
                .filter((topic) => topic !== 'incidents' || admins(ws.actor))
                .map((topic) => {
                  const enabled = f.notify.includes(topic)
                  const [title, detail] = topicsLabels[topic]
                  return (
                    <div className="notification-row" key={topic}>
                      <Toggle
                        title={title}
                        detail={detail}
                        checked={enabled}
                        change={(v) =>
                          patch({ notify: v ? [...f.notify, topic] : f.notify.filter((t) => t !== topic) })
                        }
                      />
                      {enabled && f.sounds && soundAvailable && (
                        <div className="flex">
                          <Select
                            label={title + ' sound'}
                            value={f.soundMap[topic]}
                            options={cues.map((c) => [c, capitalize(c.replaceAll('-', ' '))])}
                            change={(cue) => {
                              patch({ soundMap: { ...f.soundMap, [topic]: cue as Cue } })
                              sound(cue as Cue, f, true)
                            }}
                          />
                          <IconButton
                            icon={Play}
                            size={13}
                            label={'Play ' + title.toLowerCase() + ' sound'}
                            disabled={!f.volume}
                            onClick={() => sound(f.soundMap[topic], f, true)}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>
            <Button
              variant="ghost"
              small
              icon={RefreshCcw}
              onClick={() => patch({ soundMap: defaultSounds, volume: 38 })}
            >
              Restore default sounds
            </Button>
          </Block>
        </>
      )}
      <Actions {...draft} pending={pending} error={error} />
    </form>
  )
}

function Policy() {
  const { ws, refresh, notify, play } = useApp()
  const admin = admins(ws.actor)
  const draft = useDraft<Limits>(ws.policy, ws.policyVersion)
  const { form: f, patch } = draft
  const [pending, busy] = useState(false),
    [error, show] = useState('')

  const dictation = useRead('voice.status')
  const b = ws.budget
  const danger =
    f.readersPerDay !== ws.policy.readersPerDay ||
    f.builtinsPerDay !== ws.policy.builtinsPerDay ||
    f.voiceMinutes > ws.policy.voiceMinutes ||
    (!f.humanReview && ws.policy.humanReview) ||
    f.reproduction !== ws.policy.reproduction ||
    (f.allowPlanning && !ws.policy.allowPlanning) ||
    f.allowAgents !== ws.policy.allowAgents
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!admin || pending || !draft.dirty || draft.changed) return
    if (f.maxPerActor > f.maxActive) {
      show('Per-worker sessions must fit inside the workspace limit.')
      return
    }
    if (
      danger &&
      !confirm(
        [
          ...(f.readersPerDay !== ws.policy.readersPerDay
            ? [
                f.readersPerDay
                  ? 'Allow approved evidence readers to send selected source text to Cloudflare Workers AI up to ' +
                    number(f.readersPerDay) +
                    ' times per UTC day. Reconcile costs with the Cloudflare invoice.'
                  : 'Turn off hosted reading and invalidate existing reading approvals. A new workflow revision will be required.',
              ]
            : []),
          ...(f.builtinsPerDay !== ws.policy.builtinsPerDay
            ? [
                f.builtinsPerDay
                  ? 'Allow Poggle to process approved workflow inputs automatically up to ' +
                    number(f.builtinsPerDay) +
                    ' times per day across this workspace. Waiting steps can resume.'
                  : 'Pause all built-in steps. Waiting work will remain in the queue.',
              ]
            : []),
          ...(f.voiceMinutes > ws.policy.voiceMinutes
            ? [
                'Allow people to send reviewed recordings to Cloudflare Workers AI for dictation within this workspace budget.',
              ]
            : []),
          'Review the change to agent access or acceptance rules. It takes effect across this workspace. Apply it now?',
        ].join('\n\n'),
      )
    )
      return
    busy(true)
    show('')
    try {
      const result = await api.write('policy.save', { expected: draft.base, values: f })
      draft.accept(result.data, result.version)

      refresh()
      play('confirmation')
      notify({ title: 'Workspace policy updated', severity: 'success' })
    } catch (e) {
      show(explain(e))
      play('error')
    } finally {
      busy(false)
    }
  }
  const integer = (key: keyof Limits, name: string, min: number, max: number, detail?: string) => (
    <Field label={name} hint={detail}>
      <input
        aria-label={name}
        value={String(f[key])}
        onChange={(e) => patch({ [key]: e.target.value === '' ? '' : Number(e.target.value) })}
        required
        min={min}
        max={max}
        type="number"
        step="1"
      />
    </Field>
  )
  if (!admin)
    return (
      <div className="settings-sections">
        <Block
          title="Workspace policy"
          description="Workspace owners and administrators control these settings."
        >
          <Facts
            items={[
              ['New assignments', f.pause ? 'Paused' : 'Enabled'],
              ['Agents', f.allowAgents ? 'Enabled' : 'Disabled'],
              ['Planning', f.allowPlanning ? 'People and authorized agents' : 'People only'],
              ['Review', f.humanReview ? 'Always independent' : 'Configured per task'],
              ['Reproduction', f.reproduction ? 'Required for new submissions' : 'Configured per task'],
              ['Concurrent sessions', number(f.maxActive)],
              ['Sessions per worker', number(f.maxPerActor)],
              ['Assignment length', f.leaseSeconds + ' seconds'],
              ['Daily budget', f.dailyCents ? money(f.dailyCents) : 'Uncapped'],
              ['Evidence reader', f.readersPerDay ? number(f.readersPerDay) + ' starts per day' : 'Off'],
              ['Dictation', f.voiceMinutes ? number(f.voiceMinutes) + ' minutes per day' : 'Off'],
              ['Daily tokens', f.dailyTokens ? number(f.dailyTokens) : 'Uncapped'],
              ['Activity retention', f.retentionDays + ' days for checkpoint and preference events'],
            ]}
          />
        </Block>
      </div>
    )
  return (
    <form className="settings-sections" onSubmit={save}>
      <Block
        title="Workspace policy"
        description={
          'These settings affect all ' +
          ws.actor.workspace +
          ' projects. Capacity is an upper limit on active assignments.'
        }
      >
        <div className="setting-list">
          <Toggle
            title="Pause new assignments"
            checked={f.pause}
            change={(v) => patch({ pause: v })}
            detail="Running sessions may still report progress or finish."
          />
          <Toggle
            title="Allow agents"
            checked={f.allowAgents}
            change={(v) => patch({ allowAgents: v, allowPlanning: v ? f.allowPlanning : false })}
            detail="Turning this off interrupts agent sessions. Existing project grants stay on file."
          />
          <Toggle
            title="Allow agents to plan"
            checked={f.allowPlanning}
            disabled={!f.allowAgents}
            change={(v) => patch({ allowPlanning: v })}
            detail="Also requires a plan grant. Agent-created tasks require independent review."
          />
          <Toggle
            title="Require independent review"
            checked={f.humanReview}
            change={(v) => patch({ humanReview: v })}
            detail="All tasks need another person to approve. Contributors and their sponsors cannot review."
          />
          <Toggle
            title="Require independent reproduction"
            checked={f.reproduction}
            change={(v) => patch({ reproduction: v })}
            detail="A separate runner must match each new submission from the same inputs. Set up a witness grant with a different sponsor first."
          />
        </div>
        {f.reproduction && !f.allowAgents && (
          <div className="banner warning">
            New submissions will wait until agent access is restored and a witness reproduces their outputs.
          </div>
        )}
        {!f.humanReview && (
          <div className="banner warning">
            Project owners can opt individual tasks into automatic acceptance after a passing standard. A
            missing standard, failed result or hold never permits automatic acceptance.
          </div>
        )}
      </Block>
      <Block
        title="Capacity"
        description="Presets change session limits and duration only. Review and budget rules stay in place."
      >
        <div className="preset-row flex wrap">
          {(
            [
              ['Individual', 2, 1, 900],
              ['Team', 32, 4, 300],
              ['Fleet', 512, 16, 180],
            ] as [string, number, number, number][]
          ).map(([title, maxActive, maxPerActor, leaseSeconds]) => (
            <Button
              key={title}
              small
              onClick={() => patch({ maxActive, maxPerActor, leaseSeconds })}
              aria-pressed={
                f.maxActive === maxActive &&
                f.maxPerActor === maxPerActor &&
                f.leaseSeconds === leaseSeconds
              }
            >
              {title}
            </Button>
          ))}
        </div>
        <div className="modal-grid">
          {integer('maxActive', 'Concurrent sessions', 1, 5000, '1 to 5,000 across projects.')}
          {integer('maxPerActor', 'Sessions per worker', 1, 128, '1 to 128 per identity.')}
          {integer(
            'leaseSeconds',
            'Assignment length (seconds)',
            30,
            3600,
            '30 to 3,600 between renewals.',
          )}
          {integer(
            'retentionDays',
            'Activity retention (days)',
            30,
            730,
            '30 to 730 for preference and checkpoint events.',
          )}
        </div>
        <p className="meta-note muted">
          Proofs, task history, decision reasons and retry keys are kept separately from these operational
          events.
        </p>
      </Block>
      <Block
        title="Built-in workflow steps"
        description="Poggle can calculate exact totals, reconcile records and collect source passages while the workspace is closed. Only reviewed workflow definitions can run."
      >
        <div className="modal-grid">
          {integer(
            'builtinsPerDay',
            'Built-in steps per day',
            0,
            50000,
            'Set zero to turn off. Up to 50,000 attempts per UTC day.',
          )}
          <Facts
            items={[
              ['Used today', number(ws.processors?.used ?? 0)],
              ['Daily limit', ws.policy.builtinsPerDay ? number(ws.policy.builtinsPerDay) : 'Off'],
            ]}
          />
        </div>
        <p className="meta-note muted">
          Each attempt counts, including blocked results. These steps run inside Poggle without model calls
          or external tools. Workspace review, project capacity and agent access still apply.
        </p>
        {!!f.builtinsPerDay && (!f.allowAgents || f.pause) && (
          <p className="banner warning">Resume dispatch and agent access to process approved steps.</p>
        )}
      </Block>
      <Block
        title="Evidence reader"
        description="Allow project owners and administrators to approve questions and shared source text for Cloudflare Workers AI. Every result requires review by a different person."
      >
        <div className="modal-grid">
          {integer(
            'readersPerDay',
            'Reader calls per day',
            0,
            5000,
            '0 turns reading off and invalidates existing approvals. Up to 5,000 per UTC day.',
          )}
          <Facts
            items={[
              [
                'Started today',
                number(ws.readers?.started ?? 0) + ' · ' + number(ws.readers?.pending ?? 0) + ' active',
              ],
              [
                'Outcomes',
                number(ws.readers?.complete ?? 0) +
                  ' submitted · ' +
                  number(ws.readers?.stopped ?? 0) +
                  ' stopped',
              ],
              ['Measured tokens', number((ws.readers?.input ?? 0) + (ws.readers?.output ?? 0))],
              ['Estimated cost', '$' + ((ws.readers?.micros ?? 0) / 1000000).toFixed(6)],
              ['Unconfirmed usage', number(ws.readers?.unknown ?? 0) + ' calls'],
            ]}
          />
        </div>
        <p className="meta-note muted">
          GLM-4.7 Flash selects up to eight quotations. Each attempt reserves 8,192 tokens and $0.01. Costs
          use catalog rates and exclude unconfirmed calls, which count at the full reservation. No automatic
          retries.
        </p>
        {!!f.readersPerDay && f.dailyTokens > 0 && f.dailyTokens < 8192 && (
          <p className="banner warning">The daily token budget cannot cover a reader reservation.</p>
        )}
        {!!f.readersPerDay && (!f.allowAgents || f.pause || f.reproduction) && (
          <p className="banner warning">
            Reading needs agent access and active dispatch. Use an assigned worker if independent
            reproduction is required.
          </p>
        )}
      </Block>
      <Block
        title="Daily budgets"
        description="At claim time Poggle reserves the allowed usage. Workers report cumulative usage. A zero limit leaves that category uncapped."
      >
        <div className="modal-grid">
          {integer('dailyTokens', 'Tokens per day', 0, 1000000000)}
          {integer('dailyCents', 'US cents per day', 0, 100000000)}
        </div>
        {b && (
          <div className="budget-facts">
            <Facts
              items={[
                ['Reported today', number(b.used.tokens) + ' tokens · ' + money(b.used.cents)],
                ['Reserved now', number(b.reserved.tokens) + ' tokens · ' + money(b.reserved.cents)],
                [
                  'Available today',
                  (b.tokens === null ? 'Uncapped tokens' : number(b.tokens) + ' tokens') +
                    ' · ' +
                    (b.cents === null ? 'Uncapped spend' : money(b.cents)),
                ],
              ]}
            />
          </div>
        )}
      </Block>
      <Block
        title="Dictation"
        description="People can review a recording in Notes and send it to Cloudflare Workers AI for transcription. The note stays in the editor until they save it."
      >
        <div className="modal-grid">
          {integer(
            'voiceMinutes',
            'Recording minutes per day',
            0,
            480,
            '0 turns dictation off. The workspace shares up to 480 minutes.',
          )}
          {dictation.data && (
            <p className="meta-note muted">
              {number(dictation.data.used)} seconds used today over {number(dictation.data.entries)}{' '}
              requests. Resets at midnight UTC.
            </p>
          )}
        </div>
        <p className="meta-note muted">
          A clip lasts up to 30 seconds. Each submission counts in whole seconds, including unsuccessful
          attempts. Poggle keeps usage records for 24 hours. It does not store recordings.
        </p>
      </Block>
      <Actions {...draft} pending={pending} error={error} label="Save policy" />
    </form>
  )
}
const endpoint = 'https://admetos.si/mcp/apps/poggle'
function RunnerConfig() {
  const { ws, project, go, route } = useApp()
  const [mode, set] = useState(route.params.tab === 'fleet' ? 'fleet' : 'mcp')
  const [via, choose] = useState(route.params.mode === 'admetos' ? 'team' : 'direct')
  const [api, setApi] = useState(false)
  const [attached, attach] = useState(false)
  const [selection, pick] = useState<string | undefined>(
    () => ws.projects.find((p) => p.status === 'active' && p.id === route.params.scope)?.id,
  )
  const projects = ws.projects.filter((p) => p.status === 'active')
  const current = projects.find((p) => p.id === (selection ?? project?.id))
  const gateway = ws.actor.gateway
  const team = via === 'team'
  const transport = team ? 'admetos' : api ? 'api' : 'mcp'
  const slug = gateway?.slug
  const available = !!(slug && slug !== 'apps' && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(slug))
  const teamReady = available && gateway?.registeredEndpoint && gateway.listed && gateway.read
  const url = team ? 'https://admetos.si/mcp/' + slug : endpoint
  const token = team ? 'ADMETOS_MCP_TOKEN' : 'POGGLE_TOKEN'
  const key = team ? 'admetos' : 'poggle'
  const needsProject = mode === 'node' || mode === 'fleet' || (mode === 'api' && team)
  const canShow = (!team || available) && (!needsProject || !!current)
  const payload = team
    ? {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'admetos_call',
          arguments: {
            name: 'poggle_view',
            arguments: {
              view: 'focus',
              input: { limit: 1 },
              scope: { org: ws.actor.org, project: current?.id },
            },
          },
        },
      }
    : { op: 'focus', input: { limit: 1 } }
  const procedures: Record<string, string> = {
    mcp: JSON.stringify(
      {
        mcpServers: {
          [key]: { type: 'http', url, headers: { Authorization: 'Bearer $' + '{' + token + '}' } },
        },
      },
      null,
      2,
    ),
    codex: '[mcp_servers.' + key + ']\nurl = "' + url + '"\nbearer_token_env_var = "' + token + '"',
    node: current
      ? runnerEnvironment({
          transport,
          team: team ? (slug ?? null) : null,
          org: ws.actor.org,
          project: current.id,
        })
      : '',
    api: JSON.stringify(payload, null, 2),
  }
  const procedure = procedures[mode]!
  const check = 'node --env-file=runner.env poggle/scripts/poggle.mjs doctor'
  return (
    <Block title="Client configuration">
      <div className="setting-list runner-controls">
        <Setting title="Connection" detail={team ? 'Grant for an Admetos identity' : 'One project grant'}>
          <Segments
            label="Runner connection"
            value={via}
            change={(value) => {
              if (value !== via) {
                setApi(false)
                attach(false)
                choose(value)
              }
            }}
            options={[
              ['direct', 'Direct'],
              ['team', 'Admetos team'],
            ]}
          />
        </Setting>
        {needsProject && projects.length > 0 && (
          <Setting title="Project">
            <Select
              label="Runner project"
              value={current?.id ?? ''}
              change={(value) => {
                attach(false)
                pick(value)
              }}
              options={[['', 'Choose project'], ...projects.map((p): [string, string] => [p.id, p.name])]}
            />
          </Setting>
        )}
        {!team && (mode === 'node' || mode === 'fleet') && current && (
          <Setting
            title="Transport"
            detail={api ? 'Use the project API on this runner.' : 'Use the direct Poggle MCP endpoint.'}
          >
            <Segments
              label="Project transport"
              value={transport}
              options={[
                ['mcp', 'Project MCP'],
                ['api', 'Project API'],
              ]}
              change={(next) => {
                setApi(next === 'api')
                if (next !== 'api') attach(false)
              }}
            />
          </Setting>
        )}
        {mode === 'fleet' && transport === 'api' && current && (
          <Setting
            title="Signed evidence"
            detail={
              attached
                ? 'Verify each committed result in the report response. Keep the original output until the check passes.'
                : 'Read each signed result after the report returns.'
            }
          >
            <Segments
              label="Signed evidence"
              value={attached ? 'attached' : 'separate'}
              options={[
                ['separate', 'Separate read'],
                ['attached', 'With report'],
              ]}
              change={(next) => attach(next === 'attached')}
            />
          </Setting>
        )}
      </div>
      <div className="flex wrap between runner-options">
        <Segments
          label="Connection method"
          value={mode}
          change={set}
          options={[
            ['mcp', 'MCP'],
            ['codex', 'Codex'],
            ['node', 'Node'],
            ['fleet', 'Fleet'],
            ['api', 'HTTP body'],
          ]}
        />
        {mode !== 'fleet' && canShow && (
          <Copy key={procedure} value={procedure} label="Copy configuration" />
        )}
      </div>
      {team && !teamReady && (
        <div className="runner-warning" role="status">
          <span>
            {!available
              ? 'This workspace has no supported team address.'
              : 'This sign-in has no confirmed team connection. Check the installation and grant before starting.'}
          </span>
          <Button small onClick={() => go('settings', 'connections')}>
            Review connections
          </Button>
        </div>
      )}
      {mode === 'fleet' && canShow && current ? (
        <FleetSetup
          key={[current.id, via, slug].join('/')}
          project={current}
          team={team ? slug : undefined}
          api={transport === 'api'}
          attached={attached}
        />
      ) : canShow ? (
        <>
          <pre className="code-block">{procedure}</pre>
          <p className="muted">
            {mode === 'node' ? (
              <>
                Save as <code>runner.env</code>. Inject <code>{token}</code> separately and set{' '}
                <code>POGGLE_ACTOR</code> to the grant actor. Run the check from the kit folder. Append{' '}
                <code>witness</code> for a blind grant.
              </>
            ) : mode === 'codex' ? (
              <>
                Merge this into your Codex configuration. Inject <code>{token}</code> from the host’s secret
                store.
              </>
            ) : mode === 'mcp' ? (
              <>
                Use a client that expands environment variables in request headers. Keep{' '}
                <code>{token}</code> in its secret store.
              </>
            ) : team ? (
              <>
                After discovery, send this to <code>{url}</code> with a team token. Confirm the schema of{' '}
                <code>poggle_view</code> first.
              </>
            ) : (
              <>
                Send this to the command API using the project token. Check the workspace, project and actor
                before claiming work.
              </>
            )}
          </p>
          {mode === 'node' && (
            <div className="runner-check">
              <code>{check}</code>
              <Copy compact value={check} label="Copy connection check" />
            </div>
          )}
          {team && mode !== 'node' && (
            <p className="muted meta-note">
              Use a token issued for Admetos MCP. Stop while a decision is pending.
            </p>
          )}
        </>
      ) : (
        (!team || available) && (
          <p className="muted meta-note">
            {projects.length
              ? 'Choose an active project.'
              : 'Create or reopen a project to generate this configuration.'}
          </p>
        )
      )}
    </Block>
  )
}
function AgentSetup() {
  const { ws, go, open, route } = useApp()
  const admin = admins(ws.actor)
  const gateway = ws.actor.gateway
  return (
    <div className="settings-sections">
      <Block
        title="Agent setup"
        description="Authorize a runner for one project. Use its Admetos identity or a short-lived project token."
      >
        <div className="flex wrap account-actions">
          {admin ? (
            <>
              <Button
                variant="primary"
                icon={Plus}
                onClick={() =>
                  open('access', {
                    project: ws.projects.find((p) => p.status === 'active' && p.id === route.params.scope)
                      ?.id,
                  })
                }
                disabled={!ws.projects.some((p) => p.status === 'active') || !ws.policy.allowAgents}
              >
                Connect agent
              </Button>
              <Button onClick={() => go('settings', 'access')}>Manage access</Button>
              <Button
                onClick={() =>
                  go('settings', 'activation', {
                    path: defaultsFor(route.params.path),
                    ...(route.params.scope ? { scope: route.params.scope } : {}),
                  })
                }
              >
                Check service access
              </Button>
            </>
          ) : (
            <p className="banner">A workspace administrator must grant access to your runner.</p>
          )}
          <a className="btn" href="/skills/poggle-kit.zip" download="poggle-kit.zip">
            <Download size={14} />
            Download agent kit
          </a>
        </div>
        {admin && !ws.policy.allowAgents && (
          <Button small onClick={() => go('settings', 'workspace')}>
            Review agent policy
          </Button>
        )}
        {admin && !ws.projects.length && (
          <Button small onClick={() => open('project')}>
            New project
          </Button>
        )}
        <Facts
          items={[
            ['MCP endpoint', <Identifier id={endpoint} full />],
            ['Command API', <Identifier id="https://poggle.admetos.si/api/v1/command" full />],
            ['Transport', 'Streamable HTTP · Bearer'],
            ['Audience', <code>urn:admetos:app:poggle</code>],
            ['Workspace ID', <Identifier id={ws.actor.org} full />],
            ['Assignment', ws.policy.leaseSeconds + ' seconds · ' + ws.policy.maxPerActor + ' per worker'],
          ]}
        />
      </Block>
      <RunnerConfig
        key={JSON.stringify([ws.actor.org, route.params.scope, route.params.mode, route.params.tab])}
      />
      {gateway && (
        <Block
          title="Admetos MCP catalog"
          description="Accounts reports what your workspace installation and sign-in consent allow. A delegated call also requires a matching project grant and an active gateway."
        >
          <Facts
            items={[
              [
                'Catalog entry',
                !gateway.listed
                  ? 'Unavailable for this sign-in'
                  : !gateway.registeredEndpoint
                    ? 'Endpoint mismatch'
                    : 'Poggle endpoint confirmed',
              ],
              [
                'Scopes',
                gateway.read
                  ? gateway.write
                    ? 'Read and write'
                    : 'Read only'
                  : 'No project access through this catalog',
              ],
              ['Approved tools', gateway.pinned.length ? gateway.pinned.join(', ') : 'None reported'],
            ]}
          />
          <div className="link-stack">
            <a
              className="text-link"
              target="_blank"
              rel="noreferrer"
              href={'https://admetos.si/dashboard/products/poggle?org=' + encodeURIComponent(gateway.slug)}
            >
              Review in Admetos <ArrowUpRight size={14} />
            </a>
            <a className="text-link" target="_blank" rel="noreferrer" href="/.well-known/admetos-app.json">
              Current app manifest <ArrowUpRight size={14} />
            </a>
          </div>
        </Block>
      )}
      <Block title="Working loop">
        <ol className="instructions">
          <li>
            Read <code>view</code> with <code>focus</code> to check capacity, assignments and changes.
          </li>
          <li>
            Use <code>claim</code> for up to 16 slots. Match skills before starting.
          </li>
          <li>
            Use <code>report</code> for checkpoints and handoffs. Include cumulative usage.
          </li>
          <li>
            Submit the exact output. Read the verification record and wait for any required human decision.
          </li>
        </ol>
        <p className="muted">
          After a lost reply, check the receipt with the original key before retrying. Stop on a hold, an
          uncertain external effect or an expired lease.
        </p>
        <AgentResources personal={!!ws.actor.personal} />
      </Block>
    </div>
  )
}
function Grants({ audit }: { audit: boolean }) {
  const { catalog, ws, go, open } = useApp()
  const [before, step] = useState<number>(),
    [search, set] = useState(''),
    [filter, change] = useState('all')
  const kind = audit ? 'audit' : 'list'
  const data = useRemote(() => api.grants(kind, { before }), kind + (before || ''))
  const isActive = (g: Row) => !g.revoked && g.expires > Date.now()
  const state = (g: Row) =>
    g.revoked && g.revoked === g.expires
      ? 'expired'
      : g.revoked
        ? 'revoked'
        : isActive(g)
          ? 'active'
          : 'expired'
  const choose = (g: Row) =>
    [g.name, g.action, g.subject, g.id, g.actor, g.ref, g.project && catalog(g.project)]
      .join(' ')
      .toLowerCase()
      .includes(search.toLowerCase()) &&
    (audit || filter === 'all' || state(g) === filter)
  const can = ws.policy.allowAgents && ws.projects.some((p) => p.status === 'active')
  return (
    <div className="settings-sections">
      <section>
        <Subhead title={audit ? 'Access history' : 'Agent access'}>
          <IconButton label="Refresh access" icon={RefreshCw} onClick={data.reload} />
          {audit ? (
            <Button
              icon={Download}
              small
              disabled={!data.data?.items.length}
              onClick={() => downloadJson(data.data, 'poggle-access-' + Date.now())}
            >
              Export page
            </Button>
          ) : (
            <Button icon={Plus} small variant="primary" disabled={!can} onClick={() => open('access')}>
              Connect agent
            </Button>
          )}
        </Subhead>
        <p className="settings-description">
          {audit
            ? 'Issuance and revocation records from Admetos. Times use your workspace preference.'
            : 'Access is limited to one project per grant. Every request checks the issuer’s current Admetos membership.'}
        </p>
        {!audit && !can && (
          <div className="banner">
            {!ws.policy.allowAgents
              ? 'Agent access is disabled in workspace policy.'
              : 'Create or resume a project to give an agent access.'}
          </div>
        )}
        <div className="toolbar">
          <SearchBox placeholder="Search this page" value={search} set={set} />
          {!audit && (
            <Select
              label="Grant status"
              value={filter}
              change={change}
              options={[['all', 'All states'], 'active', 'expired', 'revoked']}
            />
          )}
          {before && (
            <Button small icon={ArrowLeft} onClick={() => step(undefined)}>
              Latest
            </Button>
          )}
        </div>
        <Load data={data}>
          {(r) => {
            const items = r.items.filter(choose)
            return (
              <>
                {!items.length ? (
                  <Empty
                    compact
                    title={r.items.length ? 'No matches' : 'No entries yet'}
                    description={
                      r.items.length
                        ? 'Try another search or page.'
                        : audit
                          ? 'Grants and revocations will appear here.'
                          : 'Set up your first internal or external worker.'
                    }
                  />
                ) : (
                  items.map((g: Row) => (
                    <div key={g.seq || g.id} className="grant">
                      {audit ? (
                        <>
                          <div className="flex between wrap">
                            <b>
                              {g.action === 'grant.created'
                                ? 'Grant created'
                                : g.action === 'grant.expired'
                                  ? 'Grant expired'
                                  : 'Grant revoked'}
                            </b>
                            <small>
                              <When full at={g.occurred} />
                            </small>
                          </div>
                          <div className="flex wrap">
                            <span className="muted">Actor</span>
                            <Identifier id={g.actor} />
                            <span className="muted">Grant</span>
                            <Identifier id={g.ref} />
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex wrap between">
                            <span className="inline wrap">
                              <b>{g.name}</b>
                              <Status state={state(g)} />
                            </span>
                            {!g.revoked && (isActive(g) || g.subject) && (
                              <Button small variant="ghost" onClick={() => open('revoke', { grant: g })}>
                                Revoke
                              </Button>
                            )}
                          </div>
                          <p>
                            {catalog(g.project)} · {g.permissions.map(capitalize).join(', ')}
                          </p>
                          <small>
                            {g.subject ? 'Admetos subject ' + g.subject : 'Project token'} ·{' '}
                            {state(g) === 'revoked' ? 'Revoked' : isActive(g) ? 'Expires' : 'Expired'}{' '}
                            <When full at={g.revoked || g.expires} />
                          </small>
                          <div className="flex wrap">
                            <span className="muted">Grant</span>
                            <Identifier id={g.id} />
                            <span className="muted">Issuer</span>
                            <Identifier id={g.issuer} />
                            <Button
                              variant="ghost"
                              small
                              icon={ArrowUpRight}
                              onClick={() =>
                                go('sessions', undefined, {
                                  actor: g.actor,
                                  worker: g.name,
                                  project: g.project,
                                })
                              }
                            >
                              Sessions
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
                {r.next && (
                  <div className="pager">
                    <Button icon={ArrowRight} small onClick={() => step(r.next)}>
                      Older entries
                    </Button>
                  </div>
                )}
              </>
            )
          }}
        </Load>
      </section>
    </div>
  )
}
