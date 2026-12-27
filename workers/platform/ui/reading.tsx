import { useState } from 'react'
import { Field, Button } from './parts'
import { api, useApp } from './use'
import { number, type Row } from './types'
import { digestJson } from '../shared/attest'
import { InputProblem } from '../shared/builtin'
import { readLines, readerRequest, readerBudget, readerModel, validateReading } from '../shared/reading'

export const readerStep = () => ({
  reader: { v: 1, question: '', limit: 3 },
  builtin: undefined,
  skill: undefined,
  filterText: undefined,
  attempts: 1,
  review: true,
  reproduce: false,
  tokens: readerBudget.tokens,
  cents: readerBudget.cents,
})
export function readerConfig(s: Row, reproduction: boolean) {
  if (!s.reader) return
  if (reproduction) throw Error('Choose an assigned worker when independent reproduction is required.')
  if (!s.notes.length || s.notes.length > 8)
    throw Error('Choose one to eight shared sources for each evidence reader.')
  const rule = { ...s.reader, question: s.reader.question.trim() }
  validateReading(rule)
  return rule
}
export function ReadingFields({ s, change }: { s: Row; change: (x: Row) => void }) {
  const { ws } = useApp()
  const update = (a: Row) => change({ reader: { ...s.reader, ...a } })
  return (
    <>
      <Field
        wide
        label="Evidence question"
        hint="Use a fixed question that a single line can answer. Specify the exact status, scope and date."
      >
        <textarea
          value={s.reader.question}
          onChange={(e) => update({ question: e.target.value })}
          required
          maxLength={400}
          rows={2}
          placeholder="Who approved the release on Friday?"
        />
      </Field>
      <Field label="Maximum passages">
        <select value={s.reader.limit} onChange={(e) => update({ limit: Number(e.target.value) })}>
          {Array.from({ length: 8 }, (_, i) => (
            <option key={i}>{i + 1}</option>
          ))}
        </select>
      </Field>
      <div className="processor-summary">
        <b>Human review required</b>
        <small>One attempt · 8,192 tokens · $0.01 reserved</small>
      </div>
      {!ws.readers?.enabled && (
        <p className="full banner">
          Reading is off. Check workspace settings before activating a workflow.
        </p>
      )}
    </>
  )
}

export function ReadingPreview({ s, project, pins }: { s: Row; project: string; pins?: Row }) {
  return (
    <Inspect
      key={JSON.stringify([project, s.reader, s.notes, pins?.notes])}
      s={s}
      project={project}
      pins={pins}
    />
  )
}
function Inspect({ s, project, pins }: { s: Row; project: string; pins?: Row }) {
  const [busy, pending] = useState(false)
  const [state, set] = useState<Row>()
  async function preview() {
    pending(true)
    set(undefined)
    try {
      const rule = readerConfig(s, false)
      const docs = await Promise.all(
        s.notes.map(async (id: string) => {
          const pin = pins?.notes.find((p: Row) => p.id === id)
          const n = await api.read('note', { id, ...(pin ? { version: pin.version } : {}) })
          if (
            n.id !== id ||
            n.project !== project ||
            (pins && (!pin || pin.version !== n.version || pin.digest !== n.digest)) ||
            (await digestJson({ title: n.title, body: n.body, source: n.source ?? null })) !== n.digest
          )
            throw Error('changed')
          return n
        }),
      )
      const input = readLines(rule!, docs)
      const messages = readerRequest(input).messages
      const bytes = messages.reduce((n, m) => n + new TextEncoder().encode(m.content).length, 0)
      set({ bytes, messages, lines: input.records.length })
    } catch (e) {
      set({
        problem: e instanceof InputProblem ? e.message : 'Check the question and shared source revisions.',
      })
    } finally {
      pending(false)
    }
  }
  return (
    <div className="processor-preview full">
      <b>Evidence reader · GLM-4.7 Flash</b>
      {pins && <p>{s.reader.question}</p>}
      <small>
        Only the fixed question, selection limit, instructions and numbered lines go to Cloudflare Workers
        AI. Up to 8 shared sources and 96 lines. Preview runs locally.
      </small>
      <div>
        <Button small disabled={busy} onClick={preview}>
          {busy ? 'Checking…' : 'Preview model input'}
        </Button>
      </div>
      <div role="status">
        {state?.problem ||
          (state?.messages && (
            <>
              {state.lines} lines · {number(state.bytes)} / 7,168 bytes
            </>
          ))}
      </div>
      {state?.messages && (
        <pre tabIndex={0} aria-label="Exact model input">
          {state.messages.map((m: Row) => m.content).join('\n\n')}
        </pre>
      )}
    </div>
  )
}
export function ReadingConsent({ steps, starts }: { steps: Row[]; starts: number }) {
  const readers = steps.filter((s) => s.reader)
  if (!readers.length) return null
  return (
    <div className="full processor-preview">
      <b>Cloudflare Workers AI · GLM-4.7 Flash</b>
      <small>
        Up to {number(starts * readers.length)} calls across {number(starts)} remaining{' '}
        {starts === 1 ? 'start' : 'starts'}. Each attempt reserves 8,192 tokens and $0.01. A different
        person must review every result.
      </small>
      {readers.map((r, i) => (
        <p key={i}>
          {r.reader.question}{' '}
          <small>
            · {number(r.notes.length)} {r.notes.length === 1 ? 'source' : 'sources'}
          </small>
        </p>
      ))}
      <label className="check-line">
        <input name="approveReading" type="checkbox" required />I approve sending the questions and text of
        the selected source revisions to Cloudflare Workers AI for these starts.
      </label>
    </div>
  )
}

const problems: Record<string, string> = {
  reader_timeout: 'The 25-second deadline passed.',
  reader_no_match: 'No lines selected. Review the sources and question.',
  reader_selection: 'The selection fell outside the approved limits.',
  reader_approval_changed: 'Approval expired. Publish a new workflow revision.',
  reader_verification: 'The submission did not pass its checks.',
  reader_changed: 'The approval or assignment changed.',
  reader_unavailable: 'The model service was unavailable.',
  reader_incomplete: 'The model response was incomplete.',
  reader_usage: 'Provider usage could not be confirmed.',
  reader_format: 'The reply did not contain a valid selection.',
}
export function ReadingTask({ t }: { t: Row }) {
  const { ws } = useApp()
  const { rule, reason, summary } = t.reader
  const message =
    t.state === 'queued'
      ? !ws.readers?.enabled
        ? 'Reading is paused.'
        : reason === 'project_budget'
          ? 'The project budget is exhausted. Review funding before resuming.'
          : ws.readers.started >= ws.readers.daily
            ? 'The next daily allowance starts at midnight UTC.'
            : ws.readers.resume
              ? 'Dispatch is waiting for capacity or a daily allowance.'
              : !t.dependenciesReady
                ? 'Waiting for earlier steps.'
                : reason
                  ? 'Waiting for capacity.'
                  : 'Waiting for dispatch.'
      : t.state === 'active'
        ? 'Checking numbered lines…'
        : t.state === 'blocked'
          ? (problems[reason] ?? 'Check the latest outcome.')
          : null
  return (
    <section className="processor-task">
      <small className="muted">
        Evidence reader · {readerModel.split('/').pop()} · Up to {rule.limit} passages
      </small>
      <b>{rule.question}</b>
      {message && <p>{message}</p>}
      {summary?.usage && (
        <small>
          {number(summary.usage.tokens)} tokens · ${(summary.usage.micros / 1000000).toFixed(6)} estimated ·{' '}
          {number(summary.elapsedMs)} ms
        </small>
      )}
      {summary?.unknown && <p>Usage unconfirmed. The full reservation counts toward the budget.</p>}
    </section>
  )
}
function SourceContext({ p, r }: { p: Row; r: Row }) {
  const [busy, loading] = useState(false),
    [data, set] = useState<Row>(),
    [opened, toggle] = useState(false)
  const load = async () => {
    if (data?.rows) return toggle(!opened)
    loading(true)
    try {
      const n = await api.read('note', { id: p.id, version: p.version })
      const pin = r.inputs.notes.find((row: Row) => row.id === p.id)
      if (
        !pin ||
        n.id !== pin.id ||
        n.version !== pin.version ||
        n.project !== r.project ||
        n.digest !== pin.digest ||
        (await digestJson({ title: n.title, body: n.body, source: n.source ?? null })) !== pin.digest ||
        n.body.slice(p.start, p.end) !== p.text
      )
        throw Error()
      const lines = n.body.split(/\r\n|\r|\n/),
        start = Math.max(0, p.line - 3)
      if (lines[p.line - 1]?.trim() !== p.text) throw Error()
      set({ title: n.title, start, rows: lines.slice(start, p.line + 2) })
      toggle(true)
    } catch {
      set({ failed: true })
    } finally {
      loading(false)
    }
  }
  return (
    <>
      <button type="button" className="inline-link" aria-expanded={opened} disabled={busy} onClick={load}>
        {busy ? 'Checking…' : opened ? 'Hide context' : 'Show context'}
      </button>
      {data?.failed && <small role="status">This revision could not be confirmed.</small>}
      {opened && data?.rows && (
        <div className="reader-lines">
          <small>{data.title}</small>
          {data.rows.map((line: string, i: number) => (
            <div key={i} data-selected={i + data.start + 1 === p.line}>
              <code>{i + data.start + 1}</code>
              <span dir="auto">{line}</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
export function Citations({ r }: { r: Row }) {
  const { go } = useApp()
  const a = r.requirement.reading
  return (
    <section className="processor-task">
      <b>{a.rule.question}</b>
      <small className="muted">
        {number(a.selected)} selected from {number(a.examined)} lines · Check each source in context before
        accepting.
      </small>
      <ol className="reader-passages">
        {r.artifact.output.passages.map((p: Row) => (
          <li key={p.record}>
            <button
              className="inline-link"
              onClick={() => go('note', p.id, { project: r.project, version: String(p.version) })}
            >
              Source {p.id.slice(-8)} · Revision {p.version} · Line {p.line}
            </button>
            <p dir="auto">{p.text}</p>
            <SourceContext p={p} r={r} />
          </li>
        ))}
      </ol>
    </section>
  )
}
