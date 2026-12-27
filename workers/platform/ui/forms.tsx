import { parseMaterial, MaterialError } from '../shared/material'
import { readExactDocument } from '../shared/builtin'
import { coreEncode } from '../shared/rubric'
import { RecordPicker } from './product-reference'
import { useRef, useState } from 'react'
import { Folder, Plus, X } from 'lucide-react'
import { api, useApp, useDebounce, useRead } from './use'
import { defined, managed, uniqueKey, type Row } from './types'
import { Button, Field, IconButton, Load, Pager, SearchBox, Segments, Status } from './parts'
import type { Cue } from './sound'

export function useSubmit() {
  const { close, notify, play, refresh } = useApp()
  const last = useRef({ payload: '', key: '' })
  return {
    send: (op: string, input: Row) => {
      const payload = JSON.stringify([op, input])
      if (payload !== last.current.payload) last.current = { payload, key: uniqueKey() }
      return api.write(op, input, last.current.key)
    },
    done: (title: string, message?: string, cue: Cue = 'confirmation') => {
      close(true)
      refresh()
      notify({ title, message, severity: cue === 'error' ? 'error' : 'success' })
      play(cue)
    },
  }
}
export const val = (f: FormData, key: string) => defined(f.get(key))
export const amount = (f: FormData, key: string) => Number(f.get(key))
export function jsonValue(raw: string, label = 'value') {
  try {
    return parseMaterial(raw)
  } catch (e) {
    if (e instanceof MaterialError) throw e
    throw new Error('Enter valid JSON for ' + label + '.')
  }
}
export function ProjectField({
  value,
  change,
  optional = false,
  locked = false,
  manage = false,
  label = 'Project',
}: {
  value: string
  change: (id: string) => void
  optional?: boolean
  locked?: boolean
  manage?: boolean
  label?: string
}) {
  const { ws, catalog } = useApp()
  if (locked)
    return (
      <Field wide label={label}>
        <span className="fixed-value">
          <Folder size={14} />
          {catalog(value)}
        </span>
      </Field>
    )
  const available = ws.projects.filter((p) => p.status === 'active' && (!manage || managed(p, ws.actor)))
  return (
    <Field
      wide
      label={label}
      hint={!available.length && !optional ? 'Create or resume a project first.' : undefined}
    >
      <select value={value} onChange={(e) => change(e.target.value)} required={!optional}>
        <option value="" disabled={!optional}>
          {optional ? 'Private · only you' : 'Choose a project'}
        </option>
        {available.map((x) => (
          <option value={x.id} key={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </Field>
  )
}
export function useProjectChoice(initial?: string, personal = false, manage = false) {
  const { ws, project } = useApp()
  const active = ws.projects.filter((p) => p.status === 'active' && (!manage || managed(p, ws.actor)))
  const next = active.find((x) => x.id === project?.id)
  return useState(initial !== undefined ? initial : next?.id || (!personal ? active[0]?.id : '') || '')
}
export function NumberField({
  label,
  name,
  initial,
  min = 0,
  max = 100000000,
  hint,
  step = 1,
}: {
  label: string
  name: string
  initial: number
  min?: number
  max?: number
  hint?: string
  step?: number
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        name={name}
        type="number"
        inputMode="numeric"
        required
        min={min}
        max={max}
        step={step}
        defaultValue={initial}
      />
    </Field>
  )
}
export function SourceField({ value, required = false }: { value?: string; required?: boolean }) {
  const [source, change] = useState(value || '')
  return (
    <RecordPicker
      name="source"
      value={source}
      change={change}
      required={required}
      label={required ? 'Admetos object URN' : 'Source URN (optional)'}
    />
  )
}
export function CasesInput({
  name = 'artifact',
  required = true,
  one = false,
}: {
  name?: string
  required?: boolean
  one?: boolean
}) {
  const [selected, setMode] = useState('text')
  const mode = one && selected === 'cases' ? 'json' : selected
  return (
    <div className="full flex-column">
      <div className="flex wrap between">
        <b>Output</b>
        <Segments
          value={mode}
          change={setMode}
          options={[
            ['text', 'Text'],
            ['json', 'JSON'],
            ...(one ? [] : [['cases', 'By case'] as [string, string]]),
          ]}
          label="Output format"
        />
      </div>
      <input type="hidden" name="format" value={mode} />
      {one && <input type="hidden" name="exact" value="1" />}
      <textarea
        aria-label="Output"
        name={name}
        required={required}
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        className={mode === 'text' ? '' : 'mono'}
        rows={6}
        maxLength={name === 'artifact' ? 65536 : 390000}
        placeholder={
          mode === 'cases'
            ? '{"test-id": "observed value"}'
            : mode === 'json'
              ? 'One JSON value'
              : 'Paste the exact result to evaluate'
        }
      />
      <small>
        {mode === 'cases'
          ? 'Use a JSON object keyed by test ID. Missing values can put a check on hold.'
          : one
            ? 'Every test uses this output. For JSON, use unique keys and safe whole numbers. Write exact decimals as strings.'
            : 'The same output is checked against every test.'}
      </small>
    </div>
  )
}
export function parseOutput(f: FormData, name = 'artifact') {
  const text = String(f.get(name) ?? '')
  const format = val(f, 'format')
  if (format === 'text') return { output: text }
  if (f.has('exact')) {
    try {
      const output = readExactDocument(text)
      coreEncode(output)
      return { output }
    } catch {
      throw new Error('Enter JSON with unique keys and safe whole numbers. Write decimals as strings.')
    }
  }
  const value = jsonValue(text, 'the output')
  if (format === 'json') return { output: value }
  if (!value || Array.isArray(value) || typeof value !== 'object')
    throw new Error('Use a JSON object keyed by test ID.')
  return { outputs: value }
}
export function SuiteChooser({
  project,
  slug,
  change,
  required = false,
  retain = false,
}: {
  project: string
  slug: string
  change: (s: string) => void
  required?: boolean
  retain?: boolean
}) {
  const [q, set] = useState(''),
    [offset, setOffset] = useState(0)
  const filter = useDebounce(q)
  const list = useRead('suites', { project, q: filter, limit: 100, offset })
  const r = list.data
  return (
    <div className="full flex-column">
      {(r?.next || q || offset > 0) && (
        <SearchBox
          placeholder="Search standards"
          value={q}
          set={(s) => {
            set(s)
            setOffset(0)
          }}
        />
      )}
      <Field
        label={required ? 'Standard' : 'Verification standard'}
        hint={
          list.error ||
          (!list.loading && !r?.items.length && !q && !offset
            ? 'No standards published in this project.'
            : undefined)
        }
      >
        <select name="suite" required={required} value={slug} onChange={(e) => change(e.target.value)}>
          <option disabled={required || retain} value="">
            {required ? 'Choose a standard' : 'Independent review only'}
          </option>
          {slug && !r?.items.some((s: Row) => s.slug === slug) && <option value={slug}>{slug}</option>}
          {r?.items.map((s: Row) => (
            <option key={s.id} value={s.slug}>
              {s.name} · v{s.version}
            </option>
          ))}
        </select>
      </Field>
      {r && <Pager count={r.items.length} offset={offset} next={r.next} limit={100} change={setOffset} />}
    </div>
  )
}
export function LinkPicker({
  project,
  kind,
  initial = [],
  change,
}: {
  change?: (selection: Row[]) => void
  project: string
  kind: 'work' | 'notes'
  initial?: Row[]
}) {
  const [selected, setSelected] = useState<Row[]>(initial),
    [filter, set] = useState(''),
    [open, show] = useState(false),
    [offset, page] = useState(0)
  const debounced = useDebounce(filter)
  const key = kind === 'notes' ? 'notes' : 'requires'
  const pending = kind === 'work'
  const toggle = (next: Row) => {
    const result = selected.some((x) => x.id === next.id)
      ? selected.filter((x) => x.id !== next.id)
      : selected.length < 24
        ? [...selected, next]
        : selected
    setSelected(result)
    change?.(result)
  }
  return (
    <div className="full flex-column picker">
      <div className="flex wrap between">
        <b>
          {pending ? 'Prerequisites' : 'Project notes'}
          {selected.length ? ' · ' + selected.length : ''}
        </b>
        <Button icon={open ? X : Plus} variant="ghost" small onClick={() => show(!open)}>
          {open ? 'Done' : pending ? 'Add work' : 'Link notes'}
        </Button>
      </div>
      {selected.map((entry) => (
        <div className="selected-link" key={entry.id}>
          <input type="hidden" name={key} value={entry.id} />
          <span>{entry.title}</span>
          <IconButton label={'Remove ' + entry.title} size={14} icon={X} onClick={() => toggle(entry)} />
        </div>
      ))}
      {open && (
        <div className="picker-menu">
          <SearchBox
            placeholder={pending ? 'Find work' : 'Find notes'}
            value={filter}
            set={(s) => {
              set(s.slice(0, 128))
              page(0)
            }}
          />
          <LinkList {...{ project, kind, selected, toggle, offset, page, q: debounced }} />
        </div>
      )}
    </div>
  )
}
function LinkList({
  project,
  kind,
  selected,
  toggle,
  offset,
  page,
  q,
}: {
  project: string
  kind: string
  selected: Row[]
  toggle: (r: Row) => void
  offset: number
  page: (o: number) => void
  q: string
}) {
  const data = useRead(kind, { project, limit: 6, offset, q })
  return (
    <Load data={data}>
      {(r) => (
        <>
          {r.items.map((x: Row) => {
            const on = selected.some((s) => s.id === x.id)
            return (
              <label className="picker-row" key={x.id}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && selected.length >= 24}
                  onChange={() => toggle(x)}
                />
                <span className="grow truncate">{x.title}</span>
                {kind === 'work' ? <Status state={x.state} /> : <small>v{x.version}</small>}
              </label>
            )
          })}
          {!r.items.length && <small>No matches in this project.</small>}
          <Pager offset={offset} count={r.items.length} limit={6} change={page} next={r.next} />
        </>
      )}
    </Load>
  )
}
