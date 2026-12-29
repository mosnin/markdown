import { useState, useEffect, useRef, useMemo } from 'react'
import { Plus, Trash2, ArrowUpRight } from 'lucide-react'
import { Button, Copy, IconButton } from './parts'
import {
  maxGroups,
  maxSkills,
  skillName,
  fleetProfileDigest,
  type FleetProfile,
  type SkillGroup,
} from '../shared/fleet-profile'
import { skillCoverage, type CoverageBound } from '../shared/skill-coverage'
import { number } from './types'

export type DraftGroup = { skills: string; slots: string }
export function draftGroups(rows: DraftGroup[]): SkillGroup[] {
  return rows.map((row) => ({
    skills: row.skills.split(',').map((v) => v.trim()),
    slots: /^[1-9][0-9]{0,2}$/.test(row.slots) ? Number(row.slots) : 0,
  }))
}

function issue(groups: SkillGroup[], index: number) {
  const { skills } = groups[index]!
  if (skills.length === 1 && skills[0] === '') return ''
  if (skills.length > maxSkills) return 'Use up to 32 skills in a group.'
  if (skills.some((name) => !skillName.test(name))) return 'Use lowercase skill names separated by commas.'
  if (new Set(skills).size !== skills.length) return 'List each skill once in a group.'
  const key = [...skills].sort().join(',')
  const i = groups.findIndex((g) => [...g.skills].sort().join(',') === key)
  return i < index ? 'Same skills as group ' + (i + 1) + '. Increase its slots instead.' : ''
}

export function GroupEditor({
  rows,
  change,
  limit,
}: {
  rows: DraftGroup[]
  change: (rows: DraftGroup[]) => void
  limit: number
}) {
  const groups = draftGroups(rows)
  const total = groups.reduce((n, g) => n + g.slots, 0)
  const focus = useRef<number>(-1)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (focus.current >= 0)
      list.current?.querySelectorAll<HTMLInputElement>('li input[type=text]')[focus.current]?.focus()
    focus.current = -1
  }, [rows.length])
  const update = (i: number, patch: Partial<DraftGroup>) =>
    change(rows.map((g, j) => (i === j ? { ...g, ...patch } : g)))
  const atLimit = rows.length >= maxGroups || total >= limit
  return (
    <div className="field full fleet-groups" role="group" aria-label="Skill groups">
      <div aria-hidden="true" className="group-columns group-label">
        <span>Skills</span>
        <span>Slots</span>
      </div>
      <ol ref={list}>
        {rows.map((row, i) => {
          const warning = issue(groups, i)
          const amount = groups[i]!.slots
          const label = 'Group ' + (i + 1)
          return (
            <li key={i}>
              <div className="group-columns">
                <input
                  type="text"
                  aria-label={label + ' skills'}
                  aria-invalid={!!warning}
                  maxLength={2110}
                  autoComplete="off"
                  spellCheck={false}
                  value={row.skills}
                  placeholder={i ? 'verify' : 'review, reconcile'}
                  onChange={(e) => update(i, { skills: e.target.value })}
                />
                <input
                  type="number"
                  aria-label={label + ' slots'}
                  aria-invalid={amount < 1 || amount > limit}
                  min={1}
                  max={limit}
                  inputMode="numeric"
                  value={row.slots}
                  onChange={(e) => update(i, { slots: e.target.value })}
                />
                <IconButton
                  label={'Remove group ' + (i + 1)}
                  icon={Trash2}
                  size={14}
                  disabled={rows.length === 1}
                  onClick={() => {
                    focus.current = Math.min(i, rows.length - 2)
                    change(rows.filter((_, n) => n !== i))
                  }}
                />
              </div>
              {warning && (
                <small role="alert" className="warning">
                  {warning}
                </small>
              )}
              {(amount < 1 || amount > limit) && (
                <small role="alert" className="warning">
                  Enter 1 to {limit} slots.
                </small>
              )}
            </li>
          )
        })}
      </ol>
      <div className="group-foot">
        <Button
          small
          icon={Plus}
          disabled={atLimit}
          onClick={() => {
            focus.current = rows.length
            change([...rows, { skills: '', slots: '1' }])
          }}
        >
          Add group
        </Button>
        <span className={total > limit ? 'warning' : 'muted'} role="status">
          {number(total)} of {number(limit)} slots{total > limit ? ' · Reduce the total' : ''}
        </span>
      </div>
      <small>
        Each slot can handle any skill in its group. Separate skills with commas. All groups use the same
        standard.
      </small>
    </div>
  )
}

export function GroupResults({
  groups,
  counts,
}: {
  groups: SkillGroup[]
  counts: { matched: number; requested: number }[]
}) {
  if (!Array.isArray(counts) || counts.length !== groups.length) return null
  return (
    <ul className="group-results" aria-label="First batch by group">
      {groups.map(({ skills }, i) => (
        <li key={i}>
          <span className="muted">{i + 1}</span>
          <span>{skills.join(', ')}</span>
          <span>
            {counts[i]!.matched} of {counts[i]!.requested} matched
          </span>
        </li>
      ))}
    </ul>
  )
}

function CoverageRow({
  title,
  caseName,
  value,
  total,
}: {
  title: string
  caseName: 'full' | 'oneSlot' | 'oneGroup'
  value: CoverageBound
  total: number
}) {
  const { any, example } = value
  const summary =
    any === 0
      ? 'None guaranteed'
      : any === 1 && total === 1
        ? '1 skill'
        : any === total
          ? 'All ' + any + ' skills'
          : 'Any ' + any + ' of ' + total
  return (
    <li>
      <div>
        <span>{title}</span>
        <strong>{summary}</strong>
      </div>
      {example && (
        <small>
          {caseName === 'full'
            ? ''
            : caseName === 'oneSlot'
              ? 'If group ' + (example.group + 1) + ' loses a slot, '
              : 'If group ' + (example.group + 1) + ' is offline, '}
          <code>{example.skills.join(', ')}</code>
          {example.available === 0
            ? example.skills.length === 1
              ? ' has no slot.'
              : ' have no slots.'
            : ' need ' + example.skills.length + ' slots but share only ' + example.available + '.'}
        </small>
      )}
    </li>
  )
}
export function SkillCoverage({ groups }: { groups: SkillGroup[] }) {
  const key = JSON.stringify(groups)
  const data = useMemo(() => skillCoverage(JSON.parse(key)), [key])
  return (
    <details className="source-host unfold fleet-coverage">
      <summary>Skill coverage{!data.oneSlot.any ? ' · A skill depends on one slot' : ''}</summary>
      <p>
        For the first {data.slots === 1 ? 'slot' : data.slots + ' slots'}, how many different skills can run
        together in every combination?
      </p>
      <ul>
        <CoverageRow title="All slots available" caseName="full" value={data.full} total={data.skills} />
        <CoverageRow title="One slot offline" caseName="oneSlot" value={data.oneSlot} total={data.skills} />
        <CoverageRow
          title="One group offline"
          caseName="oneGroup"
          value={data.oneGroup}
          total={data.skills}
        />
      </ul>
      <p>
        Assumes one job per skill. This local check excludes current work, budgets, resource locks and
        approvals.
      </p>
    </details>
  )
}

export function runnerEnvironment({
  transport,
  org,
  project,
  team,
}: Pick<FleetProfile, 'transport' | 'org' | 'project' | 'team'>) {
  return [
    'POGGLE_TRANSPORT=' + transport,
    ...(team ? ['POGGLE_TEAM=' + team] : []),
    'POGGLE_ORG=' + org,
    'POGGLE_PROJECT=' + project,
  ].join('\n')
}

export function FleetHandoff({ value }: { value: FleetProfile }) {
  const input = JSON.stringify(value)
  const [result, setResult] = useState<{ input: string; digest: string }>()
  useEffect(() => {
    let current = true
    void fleetProfileDigest(JSON.parse(input)).then(
      (digest) => {
        if (current) setResult({ input, digest })
      },
      () => {
        if (current) setResult({ input, digest: '' })
      },
    )
    return () => {
      current = false
    }
  }, [input])
  const pin = result?.input === input ? result.digest : undefined
  const environment = runnerEnvironment(value)
  const command =
    'node --env-file=runner.env poggle/scripts/poggle.mjs check-fleet --summary < poggle-fleet-' +
    value.profile +
    '.json'
  return (
    <details className="source-host unfold fleet-handoff">
      <summary>Verify on the runner</summary>
      <p>
        Save as <code>runner.env</code>. Set <code>POGGLE_ACTOR</code> and{' '}
        <code>{value.team ? 'ADMETOS_MCP_TOKEN' : 'POGGLE_TOKEN'}</code> separately on the host.
      </p>
      <div className="code-command">
        <code className="fleet-env">{environment}</code>
        <Copy value={environment} compact label="Copy fleet environment" />
      </div>
      <p>
        Send the approved profile fingerprint separately. On the runner, set <code>POGGLE_FLEET_PIN</code>{' '}
        to this value and <code>POGGLE_KEY_PIN</code> to the trusted workspace key fingerprint.
      </p>
      {pin ? (
        <div className="code-command">
          <code>{pin}</code>
          <Copy value={pin} compact label="Copy fleet fingerprint" />
        </div>
      ) : pin === '' ? (
        <p role="alert">Could not calculate the fingerprint. Reopen the profile before handoff.</p>
      ) : (
        <p role="status">Checking the profile…</p>
      )}
      <p>
        Preview the first batch with the runner’s access. This does not reserve work.
        {value.observe === 'attached' && (
          <>
            {' '}
            Confirm the preview reports <code>attached</code>. Keep unverified results pending for recovery.
          </>
        )}
      </p>
      <div className="code-command">
        <code>{command}</code>
        <Copy value={command} compact label="Copy fleet check" />
      </div>
      <a
        className="text-link"
        href={
          value.observe === 'attached'
            ? 'https://docs.admetos.si/poggle/submission-checks'
            : 'https://docs.admetos.si/poggle/fleet-mix'
        }
        rel="noreferrer"
        target="_blank"
      >
        Runner instructions <ArrowUpRight size={13} />
      </a>
    </details>
  )
}
