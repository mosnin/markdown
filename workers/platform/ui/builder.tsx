import { ReadingPreview, readerConfig } from './reading'
import { RecordPicker } from './product-reference'
import { ProcessorEditor, Preview, processorConfig, builtinName } from './processor'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Circle,
  ChevronRight,
  GitBranch,
  ListChecks,
  Plus,
  Settings2,
  Trash2,
} from 'lucide-react'
import { useApp, useUnsaved } from './use'
import { BackTo, Button, Field, IconButton, PageTitle, Subhead, Facts, Failure } from './parts'
import { LinkPicker, ProjectField, SuiteChooser, useProjectChoice, useSubmit } from './forms'
import { type Row, managed, money, number } from './types'
import { explain } from './client'
import { triggerLabel } from './workflow-dialog'

const fresh = (ref: string, title = '', acceptance = '', requires: string[] = []): Row => ({
  ref,
  title,
  acceptance,
  requires,
  brief: '',
  review: true,
  reproduce: false,
  notes: [],
  priority: 2,
  tokens: 12000,
  cents: 100,
  attempts: 3,
  resources: [],
})
const presets: Record<string, () => Row> = {
  blank: () => ({ name: '', description: '', steps: [fresh('step-1')] }),
  release: () => ({
    name: 'Release readiness',
    description: 'Review an exact revision before deciding whether it can be released.',
    steps: [
      {
        ...fresh(
          'scope',
          'Confirm the change',
          'Identify the exact revision, owner, environment and rollback point.',
        ),
        brief: 'Review the release reference {{input}}. Report any gap.',
      },
      fresh(
        'test',
        'Reproduce the expected result',
        'Give the input, observed output and a reproducible check on that revision.',
        ['scope'],
      ),
      fresh(
        'recovery',
        'Rehearse recovery',
        'Record the restore procedure and the result of a rehearsal in an isolated environment.',
        ['scope'],
      ),
      fresh(
        'decision',
        'Record the release recommendation',
        'Compare both results, identify unresolved risks and name the decision owner. Leave publication to the release owner.',
        ['test', 'recovery'],
      ),
    ],
  }),
  evidence: () => ({
    name: 'Evidence review',
    description: 'Check a claim using separate source and reasoning steps.',
    steps: [
      {
        ...fresh(
          'original',
          'Locate the original',
          'Return the authoritative reference and a dated observation.',
        ),
        brief: 'Check the claim {{input}}.',
      },
      {
        ...fresh(
          'challenge',
          'Look for a counterexample',
          'Explain the strongest conflicting evidence and its limits.',
        ),
        brief: 'Examine {{input}} independently.',
      },
      fresh(
        'synthesis',
        'Reconcile the observations',
        'Cite both findings. Distinguish measured facts from assumptions and open questions.',
        ['original', 'challenge'],
      ),
    ],
  }),
}
function orderValid(rows: Row[]) {
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.requires.some((ref: string) => !seen.has(ref))) return false
    seen.add(r.ref)
  }
  return true
}
const shifted = (rows: Row[], index: number, to: number) => {
  const copy = rows.slice()
  copy.splice(to, 0, ...copy.splice(index, 1))
  return copy
}
const ready = (s: Row) =>
  !!s.title.trim() &&
  !!s.acceptance.trim() &&
  /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s.ref) &&
  !s.ref.startsWith('tsk_')
const local = (ms: number) => {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function Numeric({
  label,
  value,
  min = 1,
  max,
  patch,
  hint,
  optional = false,
}: {
  label: string
  value: number | undefined
  min?: number
  max: number
  patch: (v: any) => void
  hint?: string
  optional?: boolean
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        min={min}
        max={max}
        required={!optional}
        value={value ?? ''}
        onChange={(e) => patch(e.target.value === '' ? undefined : Number(e.target.value))}
      />
    </Field>
  )
}
export default function Builder({ current }: { current?: Row }) {
  const { ws, go, catalog } = useApp()
  const [p, select] = useProjectChoice(current?.project, false, true)
  const { send, done } = useSubmit()
  const [d, change] = useState<Row>(
    () =>
      current?.definition ?? {
        ...presets.blank!(),
        limit: 1,
        parallel: 1,
        trigger: { kind: 'manual', agents: false },
      },
  )
  const [index, focus] = useState(-1),
    [dirty, mark] = useState(false),
    [error, show] = useState(''),
    [busy, working] = useState(false)
  const [saved, accept] = useState('')
  const [choice, choose] = useState('blank')
  const [labels, names] = useState<Record<string, string>>({})
  const [rule, condition] = useState(
    current?.definition.trigger.match ? JSON.stringify(current.definition.trigger.match.equals) : '',
  )
  const [path, route] = useState(current?.definition.trigger.match?.path.join('.') ?? '')
  const top = useRef<HTMLElement>(null)
  useUnsaved(dirty, true)
  useEffect(() => {
    if (saved) go('workflow', saved, { project: p }, true)
  }, [saved])
  const steps = d.steps as Row[],
    s = steps[index],
    t = d.trigger
  const hasInput = steps.some((row) => row.brief.includes('{{input}}'))
  const patch = (a: Row) => {
    mark(true)
    change({ ...d, ...a })
    show('')
  }
  const update = (a: Row) =>
    patch({
      trigger: { ...t, ...a },
      ...(a.agents ? { steps: steps.map((r) => ({ ...r, review: true })) } : {}),
    })
  const visit = (n: number) => {
    show('')
    focus(n)
    requestAnimationFrame(() => {
      const editor = top.current
      if (!editor) return
      if (matchMedia('(max-width:760px)').matches) editor.scrollIntoView({ block: 'start' })
      else editor.closest('main')?.scrollTo(0, 0)
      if (!matchMedia('(max-width:760px)').matches)
        editor.parentElement
          ?.querySelector<HTMLElement>('.step-nav button[aria-current]')
          ?.scrollIntoView({ block: 'nearest' })
    })
  }
  const updateStep = (a: Row) => {
    const next = steps.map((r, i) =>
      i === index ? { ...r, ...a, ...(a.brief?.includes('{{input}}') ? { review: true } : {}) } : r,
    )
    if (a.ref !== undefined)
      for (let i = index + 1; i < next.length; i++) {
        const r = next[i]!
        next[i] = { ...r, requires: r.requires.map((x: string) => (x === s!.ref ? a.ref : x)) }
      }
    patch({ steps: next })
  }
  const move = (delta: number) => {
    const to = index + delta
    if (to < 0 || to >= steps.length) return
    const next = shifted(steps, index, to)
    if (!orderValid(next)) {
      show('Keep prerequisites before the steps that use them.')
      return
    }
    patch({ steps: next })
    visit(to)
  }
  const add = () => {
    let n = steps.length + 1
    while (steps.some((row) => row.ref === 'step-' + n)) n++
    patch({ steps: [...steps, fresh('step-' + n)] })
    visit(steps.length)
  }
  const remove = () => {
    if (!s || steps.length < 2) return
    if (steps.some((r) => r.requires.includes(s.ref))) {
      show('Remove this prerequisite from later steps first.')
      return
    }
    if (s.title && !confirm('Remove this step from the draft?')) return
    patch({ steps: steps.filter((_, i) => i !== index) })
    visit(Math.min(index, steps.length - 2))
  }
  const save = async () => {
    if (busy || !p) return
    show('')
    let target = -1
    try {
      if (!d.name.trim()) throw Error('Enter a workflow name.')
      if (!d.limit || !d.parallel || d.parallel > d.limit)
        throw Error('Set a run limit and keep parallel runs within that limit.')
      if (t.kind === 'interval' && (!t.minutes || t.minutes < 5))
        throw Error('Choose an interval of at least five minutes.')
      if (t.kind === 'accepted' && !t.suite) throw Error('Choose the standard to watch.')
      let trigger = t
      if (t.kind === 'accepted') {
        trigger = { kind: t.kind, suite: t.suite }
        if (rule.trim()) {
          try {
            const equals = JSON.parse(rule)
            if (equals !== null && typeof equals === 'object') throw Error()
            trigger.match = { path: path.trim() ? path.trim().split('.') : [], equals }
          } catch {
            throw Error('Enter one JSON value. Use quotes around text.')
          }
        } else if (path.trim()) throw Error('Enter the expected value for this field.')
      }
      const unique = new Set()
      const normalized = steps.map((row, i) => {
        target = i
        if (!ready(row)) throw Error('Complete the step identifier, title and acceptance criteria.')
        if (unique.has(row.ref)) throw Error('Choose a unique step identifier.')
        unique.add(row.ref)
        if (t.kind !== 'manual' && row.brief.includes('{{input}}'))
          throw Error('Use a fixed brief or change to manual starts before using {{input}}.')
        if (
          !row.review &&
          !ws.policy.humanReview &&
          (t.agents || !row.suite || row.brief.includes('{{input}}'))
        )
          throw Error('Require independent review for this step.')
        if (row.requires.length > 24 || row.notes.length > 24)
          throw Error('Use up to 24 sources and 24 prerequisites for one step.')
        if ((!row.tokens && !row.builtin) || !row.attempts || row.cents == null)
          throw Error('Set the per-attempt limits and maximum attempts.')
        const { resourceText, filterText: _filter, ...fields } = row
        return {
          ...fields,
          reader: readerConfig(row, ws.policy.reproduction),
          builtin: processorConfig(row, t.kind === 'accepted'),
          review: !!(ws.policy.humanReview || fields.review),
          reproduce: !!(ws.policy.reproduction || fields.reproduce),
          resources:
            resourceText === undefined
              ? fields.resources
              : resourceText
                  .trim()
                  .split(/[\s,]+/)
                  .filter(Boolean),
        }
      })
      if (!orderValid(normalized)) throw Error('Check the order of step dependencies.')
      working(true)
      const result = await send('workflow.save', {
        project: p,
        expected: current?.version ?? 0,
        id: current?.id,
        definition: { ...d, trigger, steps: normalized },
      })
      mark(false)
      accept(result.id)
      done('Workflow draft saved', 'Check the pinned revision before activation.')
    } catch (e) {
      focus(target)
      requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }))
      show(explain(e))
    } finally {
      working(false)
    }
  }
  const edit = ws.projects.some((r) => r.id === p && r.status === 'active' && managed(r, ws.actor))
  const valid = steps.filter(ready).length
  const budget = (field: string) => steps.reduce((n, v) => n + (v[field] || 0) * (v.attempts || 0), 0)
  if (current && (!current.can.edit || ['active', 'archived'].includes(current.state)))
    return (
      <div className="document">
        <BackTo fallback="workflow" id={current.id} project={p} />
        <p className="banner">
          Pause an active workflow before replacing its definition. Only the project owner or administrator
          can edit it.
        </p>
      </div>
    )
  return (
    <div className="document flow-builder">
      <PageTitle
        title={current ? 'Edit workflow' : 'New workflow'}
        crumb={<BackTo fallback={current ? 'workflow' : 'workflows'} id={current?.id} project={p} />}
        meta={
          <>
            {catalog(p)} · {valid} of {steps.length} steps defined
          </>
        }
      >
        <Button
          variant="ghost"
          onClick={() => go(current ? 'workflow' : 'workflows', current?.id, { project: p })}
        >
          Cancel
        </Button>
        <Button disabled={busy || !edit} variant="primary" onClick={save}>
          {busy ? 'Saving…' : 'Save draft'}
        </Button>
      </PageTitle>
      <div className="builder-grid">
        <nav className="step-nav" aria-label="Workflow editor">
          <button type="button" aria-current={index === -1 ? 'step' : undefined} onClick={() => visit(-1)}>
            <Settings2 size={15} />
            Setup
          </button>
          <Subhead title="Steps" count={steps.length}>
            <IconButton label="Add step" icon={Plus} disabled={steps.length >= 48} onClick={add} />
          </Subhead>
          <ol>
            {steps.map((r, i) => (
              <li key={i}>
                <button
                  type="button"
                  aria-current={i === index ? 'step' : undefined}
                  onClick={() => visit(i)}
                >
                  <span className="step-marker">{i + 1}</span>
                  <span className="truncate" title={r.title || 'Untitled step'}>
                    {r.title || 'Untitled step'}
                  </span>
                  {ready(r) ? <Check size={13} /> : <Circle size={12} />}
                </button>
              </li>
            ))}
          </ol>
          <button type="button" aria-current={index === -2 ? 'step' : undefined} onClick={() => visit(-2)}>
            <ListChecks size={15} />
            Review draft
          </button>
        </nav>
        <section ref={top} className="step-editor">
          {error && <Failure message={error} />}
          {index === -1 ? (
            <>
              <Subhead title="Setup" />
              <div className="modal-grid">
                <ProjectField
                  value={p}
                  change={(v) => {
                    if (v === p) return
                    if (steps.some((r) => r.notes.length || r.suite) || t.suite) {
                      if (!confirm('Changing projects removes source and standard selections. Continue?'))
                        return
                      patch({
                        steps: steps.map((r) => ({ ...r, notes: [], suite: undefined, review: true })),
                        trigger: { ...t, suite: undefined },
                      })
                    }
                    select(v)
                    mark(true)
                  }}
                  manage
                  locked={!!current}
                />
                {!current && (
                  <Field wide label="Starting point">
                    <select
                      value={choice}
                      onChange={(e) => {
                        if (dirty && !confirm('Replace this draft with the selected starting point?'))
                          return
                        const name = e.target.value
                        choose(name)
                        condition('')
                        route('')
                        patch({ ...presets[name]!(), trigger: { kind: 'manual', agents: false } })
                      }}
                    >
                      <option value="blank">Blank workflow</option>
                      <option value="release">Release readiness · 4 steps</option>
                      <option value="evidence">Evidence review · 3 steps</option>
                    </select>
                  </Field>
                )}
                <Field wide label="Workflow name">
                  <input
                    required
                    maxLength={180}
                    value={d.name}
                    placeholder="Quarterly review"
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </Field>
                <Field wide label="Description">
                  <textarea
                    rows={2}
                    maxLength={2000}
                    value={d.description}
                    placeholder="What should a successful run establish?"
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </Field>
                <Field label="Start when" wide>
                  <select
                    value={t.kind}
                    onChange={(e) => {
                      const kind = e.target.value
                      condition('')
                      route('')
                      patch({
                        trigger:
                          kind === 'manual'
                            ? { kind, agents: false }
                            : kind === 'accepted'
                              ? { kind, suite: '' }
                              : { kind, minutes: 1440 },
                      })
                    }}
                  >
                    <option value="manual">Requested manually</option>
                    <option value="interval">On an interval</option>
                    <option value="accepted">A verified task is accepted</option>
                  </select>
                </Field>
                {t.kind === 'manual' && (
                  <label className="full check-line">
                    <input
                      type="checkbox"
                      checked={t.agents}
                      onChange={(e) => update({ agents: e.target.checked })}
                    />
                    Allow agents with planning permission to start runs. Every step will require human
                    review.
                  </label>
                )}
                {t.kind === 'interval' && (
                  <>
                    <Numeric
                      label="Interval in minutes"
                      value={t.minutes}
                      patch={(minutes) => update({ minutes })}
                      min={5}
                      max={43200}
                    />
                    <Field
                      label="First start (local time)"
                      hint="Leave blank to wait one interval from activation."
                    >
                      <input
                        type="datetime-local"
                        value={t.first ? local(t.first) : ''}
                        onChange={(e) =>
                          update({ first: e.target.value ? new Date(e.target.value).getTime() : undefined })
                        }
                      />
                    </Field>
                  </>
                )}
                {t.kind === 'accepted' && p && (
                  <>
                    <SuiteChooser
                      project={p}
                      required
                      slug={t.suite}
                      change={(suite) => update({ suite })}
                    />
                    <Field
                      label="Output field (optional)"
                      hint="Use a path like order.valid or leave blank for the entire output."
                    >
                      <input
                        value={path}
                        onChange={(e) => {
                          route(e.target.value)
                          mark(true)
                        }}
                      />
                    </Field>
                    <Field label="Equals (optional)" hint='Use a JSON value such as true or "approved".'>
                      <input
                        value={rule}
                        onChange={(e) => {
                          condition(e.target.value)
                          mark(true)
                        }}
                      />
                    </Field>
                    <p className="full muted">
                      Each matching acceptance links the original task as a prerequisite. Conditions require
                      one common output without per-case overrides. Workflow tasks never trigger another
                      run.
                    </p>
                  </>
                )}
                <Numeric
                  label="Run limit"
                  min={1}
                  max={250}
                  value={d.limit}
                  patch={(limit) => patch({ limit })}
                  hint="1 to 250 starts for this revision."
                />
                <Numeric
                  label="Parallel runs"
                  min={1}
                  max={16}
                  value={d.parallel}
                  patch={(parallel) => patch({ parallel })}
                  hint="Up to 16 active runs at a time."
                />
              </div>
            </>
          ) : s ? (
            <>
              <Subhead title={'Step ' + (index + 1)}>
                <div className="flex">
                  <IconButton
                    label="Move earlier"
                    icon={ArrowUp}
                    disabled={index === 0}
                    onClick={() => move(-1)}
                  />
                  <IconButton
                    label="Move later"
                    icon={ArrowDown}
                    disabled={index === steps.length - 1}
                    onClick={() => move(1)}
                  />
                  <IconButton
                    label="Remove step"
                    icon={Trash2}
                    disabled={steps.length === 1}
                    onClick={remove}
                  />
                </div>
              </Subhead>
              <div key={index} className="modal-grid">
                <Field label="Step title">
                  <input
                    value={s.title}
                    maxLength={180}
                    onChange={(e) => updateStep({ title: e.target.value })}
                    placeholder="Compare totals"
                    required
                  />
                </Field>
                <Field label="Step identifier" hint="A unique name for executors.">
                  <input
                    value={s.ref}
                    required
                    maxLength={64}
                    onChange={(e) => updateStep({ ref: e.target.value.toLowerCase() })}
                  />
                </Field>
                <Field
                  wide
                  label="Brief"
                  hint={
                    t.kind === 'manual'
                      ? 'You can use {{input}}, {{run}} and {{date}}.'
                      : 'You can use {{run}} and {{date}}.'
                  }
                >
                  <textarea
                    value={s.brief}
                    rows={3}
                    maxLength={4000}
                    onChange={(e) => updateStep({ brief: e.target.value })}
                  />
                </Field>
                <Field wide label="Acceptance criteria">
                  <textarea
                    rows={3}
                    required
                    maxLength={4000}
                    value={s.acceptance}
                    onChange={(e) => updateStep({ acceptance: e.target.value })}
                    placeholder="What must a reviewer be able to verify?"
                  />
                </Field>
                <ProcessorEditor step={s} change={updateStep} trigger={t.kind === 'accepted'} />
                {index > 0 && (
                  <fieldset className="full dependency-options">
                    <legend>Wait for accepted results</legend>
                    {steps.slice(0, index).map((r, i) => (
                      <label key={i} className="check-line">
                        <input
                          type="checkbox"
                          checked={s.requires.includes(r.ref)}
                          onChange={(e) =>
                            updateStep({
                              requires: e.target.checked
                                ? [...s.requires, r.ref]
                                : s.requires.filter((x: string) => x !== r.ref),
                            })
                          }
                        />
                        {r.title || r.ref} · {r.ref}
                      </label>
                    ))}
                    <small className="muted">Leave all clear to run independently.</small>
                  </fieldset>
                )}
                {p && (
                  <>
                    <SuiteChooser
                      project={p}
                      slug={s.suite || ''}
                      change={(suite) =>
                        updateStep({ suite: suite || undefined, ...(!suite ? { review: true } : {}) })
                      }
                    />
                    {s.suite && (
                      <label className="check-line full">
                        <input
                          type="checkbox"
                          disabled={
                            !!(
                              ws.policy.humanReview ||
                              s.reader ||
                              s.builtin?.kind === 'passages' ||
                              t.agents ||
                              s.brief.includes('{{input}}')
                            )
                          }
                          checked={
                            !!(
                              ws.policy.humanReview ||
                              s.review ||
                              s.reader ||
                              s.builtin?.kind === 'passages' ||
                              t.agents ||
                              s.brief.includes('{{input}}')
                            )
                          }
                          onChange={(e) => updateStep({ review: e.target.checked })}
                        />
                        Require independent human review
                        {ws.policy.humanReview ? ' · Required by workspace policy' : ''}
                      </label>
                    )}
                    <label className="check-line full">
                      <input
                        type="checkbox"
                        disabled={!!s.reader || ws.policy.reproduction}
                        checked={!!(s.reproduce || ws.policy.reproduction)}
                        onChange={(e) => updateStep({ reproduce: e.target.checked })}
                      />
                      Require a separate runner to reproduce the output
                    </label>
                    <LinkPicker
                      project={p}
                      kind="notes"
                      initial={s.notes.map((id: string) => ({ id, title: labels[id] || id }))}
                      change={(items) => {
                        names({
                          ...labels,
                          ...Object.fromEntries(items.map((item) => [item.id, item.title])),
                        })
                        updateStep({ notes: items.map((item) => item.id) })
                      }}
                    />
                  </>
                )}
                {s.reader && p ? (
                  <ReadingPreview s={s} project={p} />
                ) : s.builtin && p ? (
                  <Preview s={s} project={p} />
                ) : (
                  !s.reader &&
                  !s.builtin && (
                    <Field label="Worker skill">
                      <input
                        value={s.skill || ''}
                        maxLength={64}
                        placeholder="Optional skill slug"
                        onChange={(e) => updateStep({ skill: e.target.value || undefined })}
                      />
                    </Field>
                  )
                )}
                <Field label="Priority">
                  <select
                    value={s.priority}
                    onChange={(e) => updateStep({ priority: Number(e.target.value) })}
                  >
                    {['No priority', 'Low', 'Normal', 'High', 'Urgent'].map((name, i) => (
                      <option key={i} value={i}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  wide
                  label="Exclusive resources"
                  hint="Separate exact project resource names with commas."
                >
                  <input
                    value={s.resourceText ?? s.resources.join(', ')}
                    placeholder="staging/checkout, billing/export"
                    onChange={(e) => updateStep({ resourceText: e.target.value })}
                  />
                </Field>
                <RecordPicker
                  label="Admetos source URN"
                  key={s.key}
                  value={s.source || ''}
                  change={(value) => updateStep({ source: value || undefined })}
                />
                {!s.reader && !s.builtin && (
                  <>
                    <Numeric
                      label="Tokens per attempt"
                      value={s.tokens}
                      max={10000000}
                      patch={(tokens) => updateStep({ tokens })}
                    />
                    <Numeric
                      label="US cents per attempt"
                      value={s.cents}
                      min={0}
                      max={100000000}
                      patch={(cents) => updateStep({ cents })}
                    />
                    <Numeric
                      label="Maximum attempts"
                      value={s.attempts}
                      max={25}
                      patch={(attempts) => updateStep({ attempts })}
                    />
                  </>
                )}
                <Numeric
                  label="Due after (minutes)"
                  hint="Measured from run start."
                  value={s.dueMinutes}
                  max={525600}
                  optional
                  patch={(dueMinutes) => updateStep({ dueMinutes })}
                />
              </div>
            </>
          ) : (
            <>
              <Subhead title="Review draft" />
              <Facts
                items={[
                  ['Project', catalog(p)],
                  ['Name', d.name || 'Name required'],
                  ['Trigger', triggerLabel(t)],
                  ['Starts', d.limit + ' · ' + d.parallel + ' at once'],
                  ['Input', hasInput ? 'Run text required' : 'Fixed brief'],
                  ['Built-in steps per run', number(steps.filter((x) => x.builtin).length)],
                  ...(steps.some((x) => x.reader)
                    ? [
                        ['Reader calls per run', number(steps.filter((x) => x.reader).length)] as [
                          string,
                          string,
                        ],
                      ]
                    : []),
                  ['Per run', number(budget('tokens')) + ' tokens · ' + money(budget('cents'))],
                  [
                    'All starts',
                    number(budget('tokens') * (d.limit || 0)) +
                      ' tokens · ' +
                      money(budget('cents') * (d.limit || 0)),
                  ],
                ]}
              />
              <p className="muted">
                Estimates include all attempts. Retrying a blocked step can use more. Current workspace and
                project limits apply. Saving pins the current source and standard versions. A separate
                activation starts the workflow.
              </p>
              <ol className="flow-outline">
                {steps.map((row, i) => (
                  <li key={i}>
                    <button onClick={() => visit(i)}>
                      <span className="step-marker">{i + 1}</span>
                      <span className="grow">
                        <b>{row.title || 'Untitled step'}</b>
                        <small>
                          {row.requires.length ? 'After ' + row.requires.join(', ') : 'Independent'} ·{' '}
                          {row.reader
                            ? 'Evidence reader · '
                            : row.builtin
                              ? builtinName(row.builtin.kind) + ' · '
                              : ''}
                          {row.suite || 'Human review'}
                          {row.suite && (row.review || ws.policy.humanReview) ? ' · Human review' : ''}
                          {row.reproduce || ws.policy.reproduction ? ' · Reproduction' : ''}
                        </small>
                      </span>
                      {!ready(row) && <span className="muted">Incomplete</span>}
                      <ChevronRight size={15} />
                    </button>
                  </li>
                ))}
              </ol>
            </>
          )}
          <div className="flow-footer flex wrap between">
            <Button small icon={Plus} disabled={steps.length >= 48} onClick={add}>
              Add another step
            </Button>
            {index !== -2 ? (
              <Button icon={GitBranch} onClick={() => visit(index === steps.length - 1 ? -2 : index + 1)}>
                {index === -1
                  ? 'Edit first step'
                  : index === steps.length - 1
                    ? 'Review steps'
                    : 'Next step'}
              </Button>
            ) : (
              <Button onClick={save} disabled={busy || !edit} variant="primary">
                Save this draft
              </Button>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
