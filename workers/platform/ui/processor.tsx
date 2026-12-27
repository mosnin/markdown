import { Citations, ReadingFields, readerStep } from './reading'
import { useState } from 'react'
import { Button, Field } from './parts'
import { api, useApp } from './use'
import { explain } from './client'
import { number, type Row } from './types'
import {
  builtins,
  computeBuiltin,
  readExactDocument,
  InputProblem,
  pointer,
  type Builtin,
  type BuiltinKind,
} from '../shared/builtin'
import { digestJson } from '../shared/attest'

export const builtinName = (key: BuiltinKind) => builtins[key]
const hints: Record<BuiltinKind, string> = {
  sum: 'Add whole numbers in one unit, such as cents. An unsafe total stops the step.',
  count: 'Return the number of matching rows. An empty list gives zero.',
  min: 'Find the smallest whole number. An empty list stops the step.',
  max: 'Find the largest whole number. An empty list stops the step.',
  select: 'Read one text, boolean or whole number from one input.',
  agree: 'Compare one value per input. Require exact agreement across two to eight inputs.',
  reconcile:
    'Check two lists for identical sets of unique keys. Return the number of matched pairs. Missing or repeated keys stop the step.',
  passages:
    'Rank matching lines by shared words, then exact phrase. Keep source revisions and character offsets for review.',
}
const single = (b: Builtin) => ['select', 'agree'].includes(b.kind)
const numeric = (b: Builtin) => ['sum', 'min', 'max'].includes(b.kind)
function filter(s: Row) {
  const b = s.builtin as Builtin
  if (s.filterText === undefined) return b
  let equals
  try {
    equals = readExactDocument(s.filterText)
  } catch {
    throw Error(
      'Use a simple JSON value with exact whole numbers for the filter. Put quotation marks around text.',
    )
  }
  if (
    equals !== null &&
    typeof equals !== 'boolean' &&
    typeof equals !== 'string' &&
    (typeof equals !== 'number' || !Number.isSafeInteger(equals))
  )
    throw Error('Use text, a whole number, true, false or null for the filter.')
  return { ...b, where: { path: b.where?.path ?? '', equals } }
}
export function processorConfig(s: Row, trigger: boolean) {
  const b = filter(s)
  if (!b) return undefined
  const n = b.input === 'sources' ? s.notes.length : s.requires.length || (trigger ? 1 : 0)
  if (!n || n > 8)
    throw Error(
      b.input === 'sources'
        ? 'Link one to eight project sources.'
        : 'Select up to eight earlier steps or use a trigger result.',
    )
  if (b.kind === 'select' && n !== 1) throw Error('Read one value from a single input.')
  if (b.kind === 'agree' && n < 2) throw Error('Choose at least two inputs to compare.')
  if (b.kind === 'reconcile' && n !== 2) throw Error('Choose two lists to reconcile.')
  if (b.kind === 'passages' && !b.query?.trim()) throw Error('Enter search terms for the passage check.')
  if (s.brief.includes('{{input}}')) throw Error('Remove the free-text input from this built-in step.')
  for (const p of [b.path, b.field, b.where?.path]) pointer(p)
  return b
}
function previewRule(s: Row) {
  try {
    return processorConfig(s, false)
  } catch {
    return undefined
  }
}
export function Preview({ s, project, pins }: { s: Row; project: string; pins?: Row }) {
  const [busy, setBusy] = useState(false)
  const [record, set] = useState<Row>()
  const b = s.builtin as Builtin | undefined
  if (!b || b.input !== 'sources') return null
  const rule = previewRule(s)
  const key = JSON.stringify([project, rule, s.notes, pins])
  const result = record?.key === key ? record : null
  const run = async () => {
    if (!rule || busy) return
    setBusy(true)
    try {
      const docs = await Promise.all(
        [...s.notes].sort().map(async (id) => {
          const pin = pins?.notes.find((n: Row) => n.id === id)
          const doc = await api.read('note', { id, version: pin?.version })
          if (
            doc.id !== id ||
            doc.project !== project ||
            (pins && (!pin || pin.version !== doc.version || pin.digest !== doc.digest)) ||
            (await digestJson({ title: doc.title, body: doc.body, source: doc.source ?? null })) !==
              doc.digest
          )
            throw Error('Reopen the source and check the approved revision.')
          return { id, version: doc.version, digest: doc.digest, body: doc.body, title: doc.title }
        }),
      )
      const answer = computeBuiltin(rule, { documents: docs, results: [] })
      set({ key, ...answer, versions: docs.map((n) => n.title + ' · v' + n.version) })
    } catch (e) {
      set({ key, error: e instanceof InputProblem ? e.message : explain(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="full processor-preview">
      <div className="flex wrap">
        <Button onClick={run} small disabled={!rule || busy}>
          {busy ? 'Calculating…' : pins ? 'Check pinned sources' : 'Preview output'}
        </Button>
        <small className="muted">
          {rule ? 'Local preview only. No assignment or grade.' : 'Select the required inputs to preview.'}
        </small>
      </div>
      <div role="status">
        {result?.error && <p className="banner warning">{result.error}</p>}
        {result && !result.error && (
          <>
            <small className="muted">{result.versions.join(' · ')}</small>
            <pre>{JSON.stringify(result.output, null, 2)}</pre>
            <small>
              {number(result.examined)} examined · {number(result.selected)} selected
            </small>
          </>
        )}
      </div>
    </div>
  )
}
export function ProcessorEditor({
  step: s,
  change,
  trigger,
}: {
  step: Row
  change: (x: Row) => void
  trigger: boolean
}) {
  const { ws } = useApp()
  const b = s.builtin as Builtin | undefined
  const count = s.requires.length || (trigger ? 1 : 0)
  const choose = (kind: BuiltinKind | '' | 'reader') => {
    if (kind === 'reader') return change(readerStep())
    if (!kind)
      return change({
        reader: undefined,
        builtin: undefined,
        filterText: undefined,
        tokens: 12000,
        cents: 100,
        attempts: 3,
      })
    const inputs =
      kind === 'passages' ? 'sources' : (b?.input ?? (count && !s.notes.length ? 'results' : 'sources'))
    change({
      reader: undefined,
      builtin: { v: 1, kind, input: inputs, ...(kind === 'passages' ? { query: '', limit: 3 } : {}) },
      filterText: undefined,
      tokens: 0,
      cents: 0,
      attempts: 1,
      skill: undefined,
      ...(kind === 'passages' ? { review: true } : {}),
    })
  }
  const patch = (x: Partial<Builtin>) => change({ builtin: { ...b, ...x } })
  return (
    <>
      <Field
        label="Executor"
        wide
        hint={
          s.reader
            ? 'Select direct quotations for independent review.'
            : b
              ? hints[b.kind]
              : 'A person or connected agent claims this step.'
        }
      >
        <select
          value={s.reader ? 'reader' : (b?.kind ?? '')}
          onChange={(e) => choose(e.target.value as BuiltinKind | '' | 'reader')}
        >
          <option value="">Assigned worker</option>
          <option value="reader">Evidence reader · Workers AI</option>
          <optgroup label="Built into Poggle">
            {Object.entries(builtins).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </optgroup>
        </select>
      </Field>
      {s.reader && <ReadingFields s={s} change={change} />}
      {b && (
        <>
          <Field
            label="Read from"
            wide
            hint={
              b.input === 'sources'
                ? 'Link shared sources below. Only the approved versions will be read.'
                : 'Uses the single output of each accepted prerequisite.'
            }
          >
            <select
              value={b.input}
              onChange={(e) => patch({ input: e.target.value as 'sources' | 'results' })}
            >
              <option value="sources">Project sources · {s.notes.length} linked</option>
              {b.kind !== 'passages' && <option value="results">Earlier results · {count} linked</option>}
            </select>
          </Field>
          {b.kind === 'passages' ? (
            <>
              <Field label="Search terms" hint="Up to 16 words. A person must review the passages.">
                <input
                  required
                  value={b.query}
                  maxLength={192}
                  onChange={(e) => patch({ query: e.target.value })}
                />
              </Field>
              <Field label="Maximum passages">
                <select value={b.limit} onChange={(e) => patch({ limit: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option value={n} key={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          ) : (
            <>
              <Field
                label={single(b) ? 'Value path' : 'List path'}
                wide={!numeric(b) && b.kind !== 'reconcile'}
                hint="JSON pointer. Leave blank to use the root."
              >
                <input
                  maxLength={256}
                  value={b.path ?? ''}
                  onChange={(e) => patch({ path: e.target.value || undefined })}
                  placeholder={single(b) ? '/result' : '/items'}
                />
              </Field>
              {(numeric(b) || b.kind === 'reconcile') && (
                <Field
                  label={b.kind === 'reconcile' ? 'Key in each row' : 'Number in each row'}
                  hint="Leave blank to use the whole row."
                >
                  <input
                    maxLength={256}
                    value={b.field ?? ''}
                    onChange={(e) => patch({ field: e.target.value || undefined })}
                    placeholder={b.kind === 'reconcile' ? '/id' : '/amountCents'}
                  />
                </Field>
              )}
              {(numeric(b) || b.kind === 'count') && (
                <>
                  <label className="check-line full">
                    <input
                      type="checkbox"
                      checked={!!b.where}
                      onChange={(e) =>
                        change({
                          builtin: {
                            ...b,
                            where: e.target.checked ? { path: '', equals: true } : undefined,
                          },
                          filterText: undefined,
                        })
                      }
                    />
                    Include only rows with a matching value
                  </label>
                  {b.where && (
                    <>
                      <Field label="Filter path" hint="Relative to each row.">
                        <input
                          maxLength={256}
                          value={b.where.path}
                          placeholder="/approved"
                          onChange={(e) => patch({ where: { ...b.where!, path: e.target.value } })}
                        />
                      </Field>
                      <Field label="Equals" hint={'Use a JSON value, such as true, 42 or "approved".'}>
                        <input
                          value={s.filterText ?? JSON.stringify(b.where.equals)}
                          onChange={(e) => change({ filterText: e.target.value })}
                          maxLength={302}
                          required
                        />
                      </Field>
                    </>
                  )}
                </>
              )}
            </>
          )}
          <p className="full muted meta-note">
            {ws.policy.builtinsPerDay && ws.policy.allowAgents
              ? 'Poggle runs this step automatically. It uses one daily step, no model tokens and one attempt.'
              : 'Save a draft now. An administrator must enable agent access and built-in steps in Settings before activation.'}
          </p>
        </>
      )}
    </>
  )
}
export function Operation({ rule: b }: { rule: Builtin }) {
  const details = [
    b.input === 'results' ? 'Earlier results' : 'Linked sources',
    b.path,
    b.field,
    b.query,
    b.where ? b.where.path + ' = ' + JSON.stringify(b.where.equals) : '',
    b.limit ? 'Up to ' + b.limit + ' passages' : '',
  ].filter(Boolean)
  return (
    <div className="processor-summary">
      <b>{builtinName(b.kind)}</b>
      <small>{details.join(' · ')}</small>
    </div>
  )
}
export function ManagedTask({ t }: { t: Row }) {
  const { ws } = useApp()
  const job = t.builtin
  if (!job) return null
  const status =
    t.state === 'queued'
      ? !ws.processors?.enabled
        ? 'Built-in steps are paused in workspace policy.'
        : ws.processors.resume
          ? 'The daily allowance is used. The next window starts at midnight UTC.'
          : t.dependenciesReady
            ? job.reason
              ? 'Waiting for capacity or a shared resource.'
              : 'Poggle will run this step automatically.'
            : 'Waiting for earlier work.'
      : null
  return (
    <section className="processor-task">
      <Operation rule={job.rule} />
      <small className="muted">Poggle processor · No model tokens</small>
      {status && <p>{status}</p>}
      {job.summary?.examined !== undefined && (
        <p>
          {number(job.summary.examined)} examined · {number(job.summary.selected)} selected
        </p>
      )}
      {job.summary?.problem && (
        <p className="warning">Input check failed · {job.summary.problem.replaceAll('_', ' ')}</p>
      )}
    </section>
  )
}

export const confirmed = (ok: unknown) => {
  if (!ok) throw Error('Changed evidence')
}
export async function replayReader(project: string, org: string, selected?: Row, pin?: string) {
  const [{ checkAttestation }, keys] = await Promise.all([
    import('../shared/attest'),
    api.read('proof.key'),
  ])
  async function evidence(id: string, { expect }: { expect: Row }) {
    const { record, proof } = await api.read('attestation', { id })
    const claims = await checkAttestation(proof.receipt, keys.keys, { org, project, run: id, pin }, record)
    confirmed(Object.entries(expect).every(([k, v]) => claims[k] === v))
    if (selected && id === selected.run_id) confirmed(claims.record_digest === selected.record_digest)
    return { record, claims, receipt: proof.receipt, expires: proof.expires, fingerprint: keys.keys[0].kid }
  }
  return {
    project,
    evidence,
    readMany: (rows: { op: string; input: Row }[]) => Promise.all(rows.map((t) => api.read(t.op, t.input))),
    evidenceMany: (rows: { run: string; expect: Row }[]) =>
      Promise.allSettled(rows.map((t) => evidence(t.run, { expect: t.expect }))),
  }
}
export function Replay({ record: r }: { record: Row }) {
  const { ws, play } = useApp()
  const [result, save] = useState<Row>()
  const [busy, pending] = useState(false)
  const reading = !!r.requirement?.reading
  if (!r.requirement?.processor && !reading) return null
  const calculate = async () => {
    pending(true)
    save(undefined)
    try {
      const [{ replayBuiltin, checkReading }, host] = await Promise.all([
        import('../shared/replay'),
        replayReader(r.project, ws.actor.org, r),
      ])
      const replay = await (reading ? checkReading : replayBuiltin)(
        host,
        r.run_id,
        { task: r.task, digest: r.requirement.workflow.digest, requireAccepted: false },
        confirmed,
      )
      save(replay)
      play('confirmation')
    } catch {
      save({ failed: true })
    } finally {
      pending(false)
    }
  }
  if (reading)
    return (
      <>
        <Citations r={r} />
        <div className="processor-replay">
          <Button small disabled={busy || !r.current} onClick={calculate}>
            {busy ? 'Checking…' : 'Verify citations'}
          </Button>
          <small role="status">
            {!r.current
              ? 'A newer record replaced this result.'
              : result?.failed
                ? 'Unable to confirm this evidence. Refresh the source revisions and decision.'
                : result?.sourceChecked
                  ? 'All citations match the approved source revisions. Judge relevance separately.'
                  : 'Compare the signed result with the original lines without calling the model.'}
          </small>
        </div>
      </>
    )
  return (
    <div className="processor-replay">
      <Button small onClick={calculate} disabled={busy || !r.current}>
        {busy ? 'Calculating…' : 'Recalculate from inputs'}
      </Button>
      <small role="status">
        {!r.current
          ? 'A newer record replaced this result.'
          : result?.failed
            ? 'Could not reproduce the signed result. Refresh and review the pinned inputs.'
            : result?.replayed
              ? 'Exact match from the pinned inputs. The review decision is separate.'
              : 'Run the same operation locally and check the signed result.'}
      </small>
    </div>
  )
}
