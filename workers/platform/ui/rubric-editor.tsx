import { useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Trash2, Play, LockKeyhole } from 'lucide-react'
import {
  RubricError,
  buildGradePacket,
  scorePacket,
  sourceNames,
  validateRubric,
  type Rubric,
  type Criterion,
  type CoreScore,
  type GradeSource,
} from '../shared/rubric'
import { readExactDocument } from '../shared/builtin'
import { Button, Segments, Field, IconButton, Status } from './parts'

type Check = Criterion['check']
type EditRow = Criterion & { literal?: string }
type Draft = Omit<Rubric, 'criteria'> & { criteria: EditRow[] }
type Setter = (v: string) => void
const labels: Record<Check['type'], string> = {
  matches_input: 'Match a pinned input',
  json_equals: 'Equal a JSON value',
  contains: 'Include text',
  excludes: 'Exclude text',
  exists: 'Require a source',
  semantic: 'Independent judgment',
}
export function newRubric(): Rubric {
  return {
    id: 'report',
    name: 'Report accuracy',
    threshold: 100,
    version: 1,
    criteria: [
      {
        id: 'total',
        name: 'Reported total',
        description: 'Compare the submitted total with the amount in the pinned note.',
        weight: 1,
        gate: true,
        check: { type: 'matches_input', source: 'output', from: 'note', pointer: '/total', at: '/total' },
      },
    ],
  }
}
function unpack(value: string) {
  const r = readExactDocument(value)
  validateRubric(r)
  return r
}
function loadDraft(r: Rubric): Draft {
  return {
    ...r,
    criteria: r.criteria.map((c) =>
      c.check.type === 'json_equals' ? { ...c, literal: JSON.stringify(c.check.value) } : c,
    ),
  }
}
function parseLiteral(raw?: string) {
  try {
    return readExactDocument(raw ?? '')
  } catch {
    throw new Error(
      'Enter a JSON value with unique fields and safe whole numbers. Use double quotes for text.',
    )
  }
}
function compileDraft(d: Draft): Rubric {
  const r = {
    ...d,
    criteria: d.criteria.map(({ literal, ...c }) =>
      c.check.type === 'json_equals' ? { ...c, check: { ...c.check, value: parseLiteral(literal) } } : c,
    ),
  }
  validateRubric(r)
  return r
}
const problem = (e: unknown) => (e instanceof Error ? e.message : 'Check the rules and try again.')
function checkOf(type: Check['type']): Check {
  switch (type) {
    case 'matches_input':
      return { type, source: 'output', pointer: '', from: 'note', at: '' }
    case 'json_equals':
      return { type, source: 'output', pointer: '', value: null }
    case 'contains':
    case 'excludes':
      return { type, source: 'output', value: '' }
    case 'exists':
      return { type, source: 'note' }
    case 'semantic':
      return { type }
  }
}

function SourceChoice({
  source,
  change,
  inputOnly = false,
}: {
  source: string
  change: Setter
  inputOnly?: boolean
}) {
  const [kind, id] = source.split(':')
  const named = id !== undefined
  return (
    <>
      <Field label={inputOnly ? 'Input' : 'Read from'}>
        <select value={kind + (named ? ':' : '')} onChange={(e) => change(e.target.value)}>
          {!inputOnly && <option value="output">Submitted output</option>}
          <option value="note">Only linked note</option>
          <option value="result">Only prerequisite</option>
          <option value="note:">Specific linked note</option>
          <option value="result:">Specific prerequisite</option>
        </select>
      </Field>
      {named && (
        <Field label={kind === 'note' ? 'Note ID' : 'Prerequisite task ID'}>
          <input
            className="mono"
            maxLength={96}
            autoCapitalize="none"
            spellCheck={false}
            value={id}
            onChange={(e) => change(kind + ':' + e.target.value)}
          />
        </Field>
      )}
    </>
  )
}

function RuleForm({ row: c, edit }: { row: EditRow; edit: (v: Partial<EditRow>) => void }) {
  const check = c.check
  return (
    <div className="rb-fields">
      <Field label="Criterion name">
        <input value={c.name} maxLength={100} onChange={(e) => edit({ name: e.target.value })} />
      </Field>
      <Field label="Criterion ID">
        <input
          className="mono"
          spellCheck={false}
          autoCapitalize="none"
          value={c.id}
          maxLength={48}
          onChange={(e) => edit({ id: e.target.value })}
        />
      </Field>
      <Field label="Condition">
        <select
          value={check.type}
          onChange={(e) => {
            const next = checkOf(e.target.value as Check['type'])
            edit({ check: next, literal: next.type === 'json_equals' ? '' : undefined })
          }}
        >
          {Object.entries(labels).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      {check.type === 'matches_input' ? (
        <>
          <Field label="Output field">
            <input
              className="mono"
              value={check.pointer}
              placeholder="/total"
              maxLength={300}
              onChange={(e) => edit({ check: { ...check, pointer: e.target.value } })}
            />
          </Field>
          <SourceChoice
            source={check.from}
            inputOnly
            change={(from) => edit({ check: { ...check, from } })}
          />
          <Field label="Input field">
            <input
              className="mono"
              value={check.at}
              placeholder="/approved"
              maxLength={300}
              onChange={(e) => edit({ check: { ...check, at: e.target.value } })}
            />
          </Field>
          <small className="rb-wide">
            Use JSON pointers. An empty field compares the whole document. Values come from the task’s
            pinned versions.
          </small>
        </>
      ) : check.type === 'semantic' ? (
        <>
          <Field label="Evidence type">
            <select
              value={check.evidence_kind ?? ''}
              onChange={(e) => {
                const kind = e.target.value as typeof check.evidence_kind
                edit({ check: kind ? { type: 'semantic', evidence_kind: kind } : { type: 'semantic' } })
              }}
            >
              <option value="">Any evidence</option>
              <option value="output">Output</option>
              <option value="artifact">Artifact</option>
              <option value="trace">Trace</option>
            </select>
          </Field>
          <small className="rb-wide warning">
            This criterion stays on hold. The Worker runs deterministic checks only. An external judgment
            cannot release work.
          </small>
        </>
      ) : (
        <>
          <SourceChoice source={check.source} change={(source) => edit({ check: { ...check, source } })} />
          {check.type === 'json_equals' ? (
            <>
              <Field label="JSON pointer">
                <input
                  className="mono"
                  maxLength={300}
                  value={check.pointer}
                  placeholder="Entire document"
                  onChange={(e) => edit({ check: { ...check, pointer: e.target.value } })}
                />
              </Field>
              <Field label="Expected JSON">
                <input
                  className="mono"
                  value={c.literal ?? ''}
                  maxLength={3000}
                  placeholder="42"
                  onChange={(e) => edit({ literal: e.target.value })}
                />
              </Field>
            </>
          ) : check.type !== 'exists' ? (
            <Field wide label="Literal text" hint="Case sensitive. Line breaks count.">
              <textarea
                rows={2}
                maxLength={1000}
                value={check.value}
                onChange={(e) => edit({ check: { ...check, value: e.target.value } })}
              />
            </Field>
          ) : null}
        </>
      )}
      <Field wide label="Reviewer instructions">
        <input
          maxLength={1000}
          value={c.description}
          placeholder="What must be true?"
          onChange={(e) => edit({ description: e.target.value })}
        />
      </Field>
      <Field label="Weight">
        <input
          type="number"
          min={1}
          max={100}
          step={1}
          value={c.weight || ''}
          onChange={(e) => edit({ weight: Number(e.target.value) })}
        />
      </Field>
      <label className="check-line rb-gate">
        <input type="checkbox" checked={c.gate} onChange={(e) => edit({ gate: e.target.checked })} />
        Required to pass
      </label>
    </div>
  )
}

export function RubricSummary({ r }: { r: Rubric }) {
  return (
    <div className="rb-summary">
      <div className="rb-meta">
        <b>{r.name}</b>
        <small>
          v{r.version} · Pass at {r.threshold}%
        </small>
      </div>
      {r.criteria.map((c) => (
        <details key={c.id}>
          <summary>
            <ChevronRight size={13} />
            <span>
              <b>{c.name}</b>
              <small>{labels[c.check.type]}</small>
            </span>
            <small>
              {c.gate ? 'Required · ' : ''}Weight {c.weight}
            </small>
          </summary>
          <p>{c.description}</p>
          <code>{JSON.stringify(c.check, null, 2)}</code>
        </details>
      ))}
    </div>
  )
}

function TryRule({
  r,
  samples,
  edit,
}: {
  r: Rubric
  samples: Record<string, string>
  edit: (s: Record<string, string>) => void
}) {
  const [score, setScore] = useState<CoreScore>()
  const [error, setError] = useState('')
  const sources = sourceNames(r)
  function change(k: string, v: string) {
    edit({ ...samples, [k]: v })
    setScore(undefined)
    setError('')
  }
  function calculate() {
    try {
      const evidence = sources.map((id): GradeSource => {
        if (!samples[id]) throw new Error('Provide a sample for each input.')
        return { id, kind: id.startsWith('note') ? 'artifact' : 'trace', text: samples[id]! }
      })
      const packet = buildGradePacket(r, { run: 'preview', output: samples.output }, evidence)
      setScore(scorePacket(packet))
      setError('')
    } catch (e) {
      setScore(undefined)
      setError(problem(e))
    }
  }
  return (
    <div className="rb-trial">
      <p>Try sample text or JSON. These fields stay in this dialog. No records are read or saved.</p>
      {['output', ...sources].map((id) => (
        <Field key={id} wide label={id === 'output' ? 'Sample output' : 'Sample ' + id}>
          <textarea
            rows={2}
            maxLength={id === 'output' ? 20000 : 24000}
            className="mono"
            spellCheck={false}
            placeholder={'{"total":42}'}
            value={samples[id] ?? ''}
            onChange={(e) => change(id, e.target.value)}
          />
        </Field>
      ))}
      <div className="flex between wrap">
        <Button icon={Play} small onClick={calculate}>
          Test sample
        </Button>
        {score && (
          <div role="status" className="inline">
            <Status state={score.verdict === 'review' ? 'hold' : score.verdict} />
            {score.score !== null && <b>{score.score}%</b>}
            <small>Threshold {r.threshold}%</small>
          </div>
        )}
      </div>
      {error && (
        <small className="warning" role="alert">
          {error}
        </small>
      )}
      {score && (
        <div className="rb-summary">
          {score.criteria.map((item, i) => (
            <div className="rb-line" key={item.id}>
              <span>{r.criteria[i]!.name}</span>
              {r.criteria[i]!.gate && <small>Required</small>}
              <Status state={item.status === 'unverified' ? 'hold' : item.status} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function RubricEditor({ value, save }: { value: string; save: Setter }) {
  const [view, switchView] = useState('rules')
  const [draft, setDraft] = useState<Draft>(() =>
    loadDraft(value ? unpack(value) : { ...newRubric(), name: '' }),
  )
  const [raw, setRaw] = useState(value)
  const [open, select] = useState(0)
  const [issue, setIssue] = useState(value ? '' : 'Name the rubric and review its rules before publishing.')
  const [samples, setSamples] = useState<Record<string, string>>({})
  const update = (d: Draft) => {
    setDraft(d)
    try {
      const next = JSON.stringify(compileDraft(d), null, 2)
      save(next)
      setRaw(next)
      setIssue('')
    } catch (e) {
      setIssue(problem(e))
      save('')
    }
  }
  const apply = (text: string) => {
    setRaw(text)
    try {
      const next = unpack(text)
      setIssue('')
      setDraft(loadDraft(next))
      save(JSON.stringify(next, null, 2))
      select(0)
    } catch (e) {
      setIssue(e instanceof RubricError ? e.message : 'Enter an Agent Core rubric as JSON.')
      save('')
    }
  }
  const change = (patch: Partial<Draft>) => update({ ...draft, ...patch })
  function add() {
    const used = new Set(draft.criteria.map((c) => c.id))
    let n = draft.criteria.length + 1
    while (used.has('rule_' + n)) n++
    select(draft.criteria.length)
    change({
      criteria: [
        ...draft.criteria,
        {
          id: 'rule_' + n,
          name: '',
          description: '',
          weight: 1,
          gate: true,
          check: checkOf('contains'),
        },
      ],
    })
  }
  const valid = value && !issue
  const gateCount = draft.criteria.filter((c) => c.gate).length
  return (
    <section className="rb-editor full" aria-label="Evidence rubric">
      <div className="rb-head">
        <Segments
          label="Rubric view"
          options={['rules', ['test', 'Test'], ['json', 'JSON']]}
          value={view}
          disabledOptions={!issue ? [] : view === 'json' ? ['test', 'rules'] : ['json', 'test']}
          change={switchView}
        />
        <small>
          {draft.criteria.length} of 12 criteria · {gateCount} required
        </small>
      </div>
      {view === 'json' ? (
        <>
          <Field
            wide
            label="Rubric JSON"
            hint="Paste a rubric definition. Omit the task, submitted output and source text."
          >
            <textarea
              rows={11}
              className="mono"
              maxLength={100000}
              value={raw}
              spellCheck={false}
              onChange={(e) => apply(e.target.value)}
            />
          </Field>
          {issue && (
            <Button
              small
              onClick={() => {
                update(draft)
                switchView('rules')
              }}
            >
              Restore valid rules
            </Button>
          )}
        </>
      ) : view === 'test' && valid ? (
        <TryRule r={unpack(value)} samples={samples} edit={setSamples} />
      ) : (
        <>
          <div className="rb-fields">
            <Field label="Rubric name">
              <input
                value={draft.name}
                maxLength={100}
                onChange={(e) => change({ name: e.target.value })}
              />
            </Field>
            <Field label="Rubric threshold (%)">
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                value={draft.threshold || ''}
                onChange={(e) => change({ threshold: Number(e.target.value) })}
              />
            </Field>
          </div>
          <details className="rb-id">
            <summary>Rubric ID and version</summary>
            <div className="rb-fields">
              <Field label="Rubric ID">
                <input
                  value={draft.id}
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={48}
                  onChange={(e) => change({ id: e.target.value })}
                />
              </Field>
              <Field label="Rubric version">
                <input
                  type="number"
                  min={1}
                  max={9999}
                  step={1}
                  value={draft.version || ''}
                  onChange={(e) => change({ version: Number(e.target.value) })}
                />
              </Field>
            </div>
          </details>
          <div className="rb-rows">
            {draft.criteria.map((c, i) => (
              <div className="rb-row" key={i}>
                <div className="rb-title">
                  <button
                    type="button"
                    onClick={() => select(open === i ? -1 : i)}
                    aria-expanded={open === i}
                  >
                    {open === i ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <span>{c.name || 'Criterion ' + (i + 1)}</span>
                    <small>
                      {c.gate ? 'Required · ' : ''}Weight {c.weight || '—'}
                    </small>
                  </button>
                  <IconButton
                    icon={Trash2}
                    size={14}
                    label={'Remove criterion ' + (i + 1)}
                    disabled={draft.criteria.length === 1}
                    onClick={() => {
                      select(Math.max(0, i - 1))
                      change({ criteria: draft.criteria.filter((_, j) => j !== i) })
                    }}
                  />
                </div>
                {open === i && (
                  <RuleForm
                    row={c}
                    edit={(v) =>
                      change({ criteria: draft.criteria.map((r, j) => (i === j ? { ...r, ...v } : r)) })
                    }
                  />
                )}
              </div>
            ))}
          </div>
          <div className="flex wrap between">
            <Button small icon={Plus} disabled={draft.criteria.length >= 12} onClick={add}>
              Add criterion
            </Button>
            <small className="inline">
              <LockKeyhole size={13} />
              One shared output
            </small>
          </div>
          <small>
            Every required criterion must pass. The weighted result counts as one required test in this
            standard.
          </small>
        </>
      )}
      {issue && (
        <p className="warning" role="alert">
          {issue}
        </p>
      )}
    </section>
  )
}
