import { useId, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { directory } from '../shared/products'
import { capitalize } from './types'
import { useApp } from './use'
import { Field, Identifier } from './parts'

const pattern = String.raw`urn:admetos:[a-z][a-z0-9\-]{0,38}[a-z0-9]:[a-z][a-z0-9_]{0,39}:[a-zA-Z0-9_.~\-]{1,128}`
const apps = Object.entries(directory).sort(([, a], [, b]) => a.name.localeCompare(b.name))
export const recordField = (v: string) =>
  v === 'exists' ? 'Record exists' : capitalize(v.replace(/([A-Z])/g, ' $1').toLowerCase())
export const labelKind = (kind: string) => capitalize(kind.replaceAll('_', ' '))
export function referenceParts(text: string) {
  if (text.length > 192) return
  const match =
    /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([a-zA-Z0-9_.~-]{1,128})$/.exec(text)
  if (!match) return
  const [, app, kind, id] = match
  if (
    !Object.hasOwn(directory, app) ||
    !Object.hasOwn(directory[app].kinds, kind) ||
    id === '.' ||
    id === '..'
  )
    return
  return { app, kind, id, name: directory[app].name, is: directory[app].kinds[kind] }
}
export function RecordPicker({
  value,
  change,
  name,
  required = false,
  initial = 'operate.task',
  label = 'Object URN',
  build = false,
  hint,
}: {
  value: string
  change: (v: string) => void
  name?: string
  required?: boolean
  initial?: string
  label?: string
  build?: boolean
  hint?: string
}) {
  const selected = referenceParts(value)
  const [app, kind] = initial.split('.')
  const [parts, set] = useState({
    app: selected?.app ?? app,
    kind: selected?.kind ?? kind,
    id: selected?.id ?? '',
  })
  const [expanded, toggle] = useState(build && (!value || !!selected))
  const input = useId()
  const replacing = !!(expanded && !required && value && !parts.id)
  const update = (next: typeof parts, changingType = false) => {
    // Never detach an existing optional source just because the picker changed.
    if (changingType && !required && value) {
      set(next)
      return
    }
    set(next)
    change(next.id ? 'urn:admetos:' + next.app + ':' + next.kind + ':' + next.id : '')
  }
  const toggleMode = () => {
    if (!expanded && selected) set(selected)
    if (!expanded && !value) set({ ...parts, id: '' })
    toggle(!expanded)
  }
  return (
    <div className="source-picker full">
      <div className="source-label">
        {expanded ? <span>{label}</span> : <label htmlFor={input}>{label}</label>}
        <span className="source-actions">
          {!required && value && (
            <button type="button" onClick={() => update({ ...parts, id: '' })}>
              Remove source
            </button>
          )}
          {(expanded || !value || !!selected) && (
            <button type="button" className="source-toggle" onClick={toggleMode}>
              {expanded ? 'Paste URN' : 'Choose product'}
            </button>
          )}
        </span>
      </div>
      {expanded ? (
        <div className="source-fields">
          <Field label="Product">
            <select
              value={parts.app}
              onChange={(e) => {
                const next = e.target.value
                update({ app: next, kind: Object.keys(directory[next].kinds)[0], id: '' }, true)
              }}
            >
              {apps.map(([id, record]) => (
                <option key={id} value={id}>
                  {record.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Record type">
            <select
              value={parts.kind}
              onChange={(e) => update({ ...parts, kind: e.target.value, id: '' }, true)}
            >
              {Object.keys(directory[parts.app].kinds)
                .sort()
                .map((k) => (
                  <option key={k} value={k}>
                    {labelKind(k)}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Record ID" wide>
            <input
              value={parts.id}
              onChange={(e) => update({ ...parts, id: e.target.value })}
              required={required}
              maxLength={128}
              placeholder={'ID from ' + directory[parts.app].name}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              pattern={String.raw`(?!\.{1,2}$)[A-Za-z0-9_.~\-]{1,128}`}
              title="Use only the record ID, without the product or type"
            />
          </Field>
          {name && <input type="hidden" name={name} value={value} />}
        </div>
      ) : (
        <input
          id={input}
          name={name}
          value={value}
          required={required}
          maxLength={256}
          onChange={(e) => change(e.target.value)}
          placeholder="urn:admetos:operate:task:example"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          pattern={pattern}
          title="Expected an Admetos object identifier"
        />
      )}
      <small>
        {replacing ? (
          <>
            Keeping <code>{value}</code> until you enter an ID or remove the source.
          </>
        ) : expanded && selected ? (
          <code>{value}</code>
        ) : selected ? (
          selected.name + ' · ' + labelKind(selected.kind)
        ) : (
          hint || 'Use the identifier from the source product.'
        )}
      </small>
    </div>
  )
}
export function SourceReference({ urn, project }: { urn: string; project?: string }) {
  const { open } = useApp()
  const item = referenceParts(urn)
  return (
    <span className="source-reference">
      <Identifier full id={urn} />
      {item && (
        <span className="source-actions">
          <a target="_blank" rel="noreferrer" href={'https://admetos.si/l/' + urn}>
            Open in {item.name}
            <ArrowUpRight size={13} />
          </a>
          {project && (
            <button type="button" onClick={() => open('sourcePlan', { project, urn })}>
              Compare sources
            </button>
          )}
        </span>
      )}
    </span>
  )
}
