import { useState } from 'react'
import { ArrowUpRight, Download } from 'lucide-react'
import { useApp, useRead, useDebounce } from './use'
import { Button, Copy, Failure, Field, Identifier, Load } from './parts'
import { downloadJson } from './lists'
import { money, number, type Project, type Row } from './types'

const valid = /^[a-z0-9][a-z0-9_-]{0,63}$/
const bounded = (s: string, limit: number, min = 1) =>
  /^[1-9][0-9]{0,4}$/.test(s) && Number(s) >= min && Number(s) <= limit
type Specification = {
  type: 'poggle.fleet.v1'
  org: string
  project: string
  transport: 'admetos' | 'mcp'
  team: string | null
  profile: string
  skill: string
  suite: { slug: string; digest: string }
  slots: number
  maxJobs: number
  maxWallMs: number
}
function FirstBatch({ value }: { value: Specification }) {
  const { project, skill, suite, slots } = value
  const result = useRead('fleet.preview', { project, skill, suite, slots })
  return (
    <Load data={result}>
      {({ matched, requested, reason, tokens, cents }) => {
        const canExport = ['ready', 'budget', 'capacity', 'no_match'].includes(reason)
        const notes: Record<string, string> = {
          ready:
            number(matched) +
            ' of ' +
            number(requested) +
            ' slots matched · Up to ' +
            number(tokens) +
            ' tokens and ' +
            money(cents),
          budget: 'The current budget does not cover a matching task.',
          capacity: 'There are no free slots at the current limits.',
          no_match: 'No ready tasks match this skill and standard.',
          suite_changed: 'The standard changed. Choose its current version.',
          paused: 'Assignments are paused. Check the project and workspace policy.',
        }
        return (
          <>
            <div className="fleet-batch" role="status">
              <strong>First batch</strong>
              <span>{notes[reason] ?? 'Preview unavailable.'}</span>
            </div>
            <p>
              Preview uses your current capacity for up to 16 slots. The host checks its own grant and
              limits when it claims work.
            </p>
            {canExport && (
              <div className="flex wrap fleet-actions">
                <Button
                  icon={Download}
                  onClick={() => downloadJson(value, 'poggle-fleet-' + value.profile)}
                >
                  Download profile
                </Button>
                <Copy label="Copy fleet profile" value={JSON.stringify(value, null, 2)} />
              </div>
            )}
          </>
        )
      }}
    </Load>
  )
}
export function FleetSetup({ project, team }: { project: Project; team?: string }) {
  const { ws } = useApp()
  const limit = Math.min(128, ws.policy.maxPerActor, ws.policy.maxActive, project.max_active)
  const [profile, setProfile] = useState('')
  const [skill, setSkill] = useState('')
  const [slots, setSlots] = useState('1')
  const [jobs, setJobs] = useState('8')
  const [minutes, setMinutes] = useState('5')
  const [standard, choose] = useState('')
  const [q, search] = useState('')
  const filter = useDebounce(q)
  const skillName = useDebounce(skill)
  const list = useRead('suites', { project: project.id, q: filter, limit: 100 })
  const versions: Row[] = list.data?.items ?? []
  const suite = versions.find((item) => item.id === standard)
  const identifierHint =
    'Use lowercase letters, digits, hyphens or underscores. Start with a letter or digit.'
  const okSlots = bounded(slots, limit),
    okJobs = bounded(jobs, 50000, Number(slots)),
    okTime = bounded(minutes, 1440)
  const ready =
    suite &&
    valid.test(profile) &&
    valid.test(skill) &&
    skillName === skill &&
    okSlots &&
    okJobs &&
    okTime &&
    filter === q
  return (
    <section className="fleet-panel" aria-label="Fleet profile">
      <p>
        Match one skill to a specific standard in <strong>{project.name}</strong>. The profile contains no
        credentials. It does not start work.
      </p>
      <div className="fleet-fields">
        <Field
          label="Executor profile"
          hint={profile && !valid.test(profile) ? identifierHint : 'Use a new name when your code changes.'}
        >
          <input
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
            maxLength={64}
            placeholder="ledger-v1"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field
          label="Task skill"
          hint={skill && !valid.test(skill) ? identifierHint : 'Use the exact skill from the task.'}
        >
          <input
            value={skill}
            onChange={(e) => setSkill(e.target.value)}
            maxLength={64}
            placeholder="reconcile"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {(list.data?.next != null || !!q || !!filter) && (
          <Field label="Filter standards" wide>
            <input
              type="search"
              maxLength={128}
              value={q}
              onChange={(e) => {
                search(e.target.value)
                choose('')
              }}
            />
          </Field>
        )}
        <Field
          wide
          label="Verification standard"
          hint={
            suite ? (
              <span className="fleet-pin">
                Pinned digest <Identifier id={suite.digest} />
              </span>
            ) : standard && list.data ? (
              'The selected version is no longer current. Choose the replacement.'
            ) : list.data && !versions.length ? (
              q ? (
                'No matching standards.'
              ) : (
                'Publish a standard for this project first.'
              )
            ) : undefined
          }
        >
          <select
            value={suite?.id ?? ''}
            onChange={(e) => choose(e.target.value)}
            disabled={!versions.length || q !== filter}
          >
            <option value="">{list.loading ? 'Loading standards…' : 'Choose standard'}</option>
            {versions.map((v) => (
              <option value={v.id} key={v.id}>
                {v.name} · v{v.version} · {v.slug}
              </option>
            ))}
          </select>
        </Field>
        {list.error && <Failure message={list.error} reload={list.reload} />}
      </div>
      <div className="fleet-fields fleet-limits">
        <Field
          label="Parallel slots"
          hint={okSlots ? 'Limit ' + number(limit) : 'Enter 1 to ' + number(limit)}
        >
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={limit}
            value={slots}
            aria-invalid={!okSlots}
            onChange={(e) => setSlots(e.target.value)}
          />
        </Field>
        <Field
          label="Job limit"
          hint={okJobs ? 'Per invocation' : 'Use at least the slot count, up to 50,000.'}
        >
          <input
            type="number"
            inputMode="numeric"
            min={Number(slots) || 1}
            max={50000}
            value={jobs}
            aria-invalid={!okJobs}
            onChange={(e) => setJobs(e.target.value)}
          />
        </Field>
        <Field label="Run minutes" hint={okTime ? 'Up to 24 hours' : 'Enter 1 to 1,440'}>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            value={minutes}
            aria-invalid={!okTime}
            onChange={(e) => setMinutes(e.target.value)}
          />
        </Field>
      </div>
      {ready ? (
        <FirstBatch
          value={{
            type: 'poggle.fleet.v1',
            project: project.id,
            org: ws.actor.org,
            transport: team ? 'admetos' : 'mcp',
            team: team ?? null,
            profile,
            skill,
            slots: Number(slots),
            maxJobs: Number(jobs),
            maxWallMs: Number(minutes) * 60000,
            suite: { slug: suite.slug, digest: suite.digest },
          }}
        />
      ) : (
        <p className="meta-note">
          Complete the profile to preview matching work. No assignments will be reserved.
        </p>
      )}
    </section>
  )
}

type Resource = [string, string]
export function AgentResources({ personal }: { personal: boolean }) {
  const groups: [string, Resource[]][] = [
    [
      'Setup',
      [
        ['Poggle agent skill', ''],
        ['Find a work path', 'map'],
        ['Connect through Admetos MCP', 'gateway'],
        ['Compare product records', 'products'],
        ['Run and recover a fleet', 'fleet'],
        ['Download Node client', '/skills/poggle/scripts/poggle.mjs'],
        ['File checksums', '/skills/SHA256SUMS.txt'],
        ['Integration guide', 'https://docs.admetos.si/poggle'],
      ],
    ],
    [
      'Execution',
      [
        ['Run and verify a workflow', 'workflows'],
        ['Recalculate a built-in result', 'processors'],
        ['Verify an evidence selection', 'reader'],
        ['Receive project events', 'delivery'],
        ['Work with pinned sources', 'library'],
        ['Recall file decisions', 'memory'],
        ...(personal ? [['Personal Spaces skill', 'spaces'] as Resource] : []),
      ],
    ],
    [
      'Verification',
      [
        ['Trace a change and verify dependencies', 'graph'],
        ['Evidence checks', 'verify'],
        ['Recheck a weighted score', 'evidence'],
        ['Review a result archive', 'results'],
        ['Independent reproduction', 'witness'],
        ['Review tool calls', 'tools'],
        ['Check a source condition', 'effects'],
        ['Observe a rollout', 'observe'],
        ['Propose revisions', 'changes'],
      ],
    ],
  ]
  return (
    <nav aria-label="Agent resources" className="agent-resources">
      {groups.map(([heading, items]) => (
        <section key={heading}>
          <h3>{heading}</h3>
          {items.map(([label, path]) => {
            const href = /^(\/|https:)/.test(path)
              ? path
              : '/skills/poggle' + (path ? '-' + path : '') + '/SKILL.md'
            const download = path.endsWith('.mjs')
            const Icon = download ? Download : ArrowUpRight
            return (
              <a
                key={label}
                className="text-link"
                href={href}
                {...(download ? { download: 'poggle.mjs' } : { target: '_blank', rel: 'noreferrer' })}
              >
                {label}
                <Icon size={13} />
              </a>
            )
          })}
        </section>
      ))}
    </nav>
  )
}
