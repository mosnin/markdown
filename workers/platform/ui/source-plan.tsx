import { useState, useEffect, useRef, type FormEvent } from 'react'
import { ChevronRight } from 'lucide-react'
import { cardFields, productReads, operateStates, supportsDirectId } from '../shared/product-reads'
import { sourceLimit, type Selection } from '../shared/source-plan'
import { SourceOverview } from './source-overview'
import { RecordPicker, referenceParts, recordField as label } from './product-reference'
import { useApp } from './use'
import { type Row } from './types'
import { Button, Field, ModalFrame } from './parts'

const lists: Record<string, string[]> = {
  'work.state': ['open', 'active', 'done', 'canceled'],
  'run.state': ['queued', 'running', 'succeeded', 'failed', 'canceled'],
  'agent.status': ['active', 'paused', 'stopped'],
  'agent.health': ['ok', 'degraded', 'failing', 'unknown'],
  'claim.state': ['open', 'graded'],
  'claim.outcome': ['met', 'missed', 'refuted', 'unevaluable'],
  'operate.task.category': Object.keys(operateStates),
  'operate.task.priority': ['urgent', 'high', 'normal', 'low'],
  'pipes.sweep.state': ['running', 'paused', 'frozen', 'checking', 'finished'],
  'pipes.run.status': ['running', 'waiting_approval', 'completed', 'failed', 'canceled'],
  'scalar.company.status': ['NEW', 'ENRICHED', 'ARCHIVED'],
}
const bool = ['requiresApproval', 'ctaAvailable', 'confirmed', 'safe', 'improved']
const numeric = ['bytes', 'revision', 'parts', 'done', 'held']
const time = ['starts', 'ends', 'updated', 'updatedAt', 'lastActiveAt', 'createdAt', 'endedAt', 'due']
function Expected({
  kind,
  choices,
  source,
  saved,
}: {
  kind: string
  choices: string[]
  source: string
  saved?: Selection['graph']
}) {
  const [field, select] = useState((saved && Object.keys(saved)[0]) || choices[0])
  const initial = saved?.[field] === undefined ? '' : String(saved[field])
  const options = lists[kind + '.' + field]
  const title = source === 'graph' ? 'Graph' : 'Product'
  return (
    <>
      <Field label={title + ' field'} wide={field === 'exists'}>
        <select name={source + 'Field'} value={field} onChange={(e) => select(e.target.value)}>
          {choices.map((k) => (
            <option key={k} value={k}>
              {label(k)}
            </option>
          ))}
        </select>
      </Field>
      {field !== 'exists' && (
        <Field key={field} label={title + ' value'}>
          {options || bool.includes(field) ? (
            <select required name={source + 'Value'} defaultValue={initial}>
              <option disabled value="">
                Choose a value
              </option>
              {(options ?? ['true', 'false']).map((v) => (
                <option key={v} value={v}>
                  {kind === 'operate.task' && field === 'category' ? v + ' → ' + operateStates[v] : v}
                </option>
              ))}
            </select>
          ) : numeric.includes(field) ? (
            <input
              defaultValue={initial}
              type="number"
              step={1}
              required
              min={0}
              max={Number.MAX_SAFE_INTEGER}
              name={source + 'Value'}
              placeholder="Exact count"
            />
          ) : (
            <input
              defaultValue={initial}
              required
              maxLength={128}
              name={source + 'Value'}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              pattern={String.raw`(?![pP][gG][aA]_)(?![aA][mM][kK]_)[A-Za-z0-9][A-Za-z0-9_.:@+~\-]{0,127}`}
              title="Use an exact public field value. No credentials, spaces or links."
              placeholder={time.includes(field) ? 'Exact timestamp' : 'Exact value'}
            />
          )}
        </Field>
      )}
    </>
  )
}
function Conditions({
  record,
  saved,
}: {
  record: NonNullable<ReturnType<typeof referenceParts>>
  saved?: Selection
}) {
  const usable = supportsDirectId(record.app, record.id, record.kind)
  const profile = productReads[record.app + '.' + record.kind]
  const [direct, choose] = useState(!!saved?.product)
  const graph = [...(cardFields[record.is] ?? []), 'exists']
  const product = profile ? [...new Set(profile.variants.flatMap((v) => Object.keys(v.fields)))] : []
  return (
    <>
      <Expected kind={record.is} choices={graph} source="graph" saved={saved?.graph} />
      <Field label="Maximum age of the graph record" wide>
        <select name="maxAge" defaultValue={String(saved?.maxAgeSeconds ?? 3600)}>
          {[
            ['60', '1 minute'],
            ['300', '5 minutes'],
            ['3600', '1 hour'],
            ['86400', '1 day'],
            ['604800', '7 days'],
          ].map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </Field>
      {!usable ? (
        <p className="full muted">
          {record.app === 'pipes'
            ? 'For a direct Fabric1 check, use a sweep ID with sw_ and 40 lowercase hexadecimal characters.'
            : 'For a direct Orbit check, enter the task ID as a lowercase UUID.'}{' '}
          You can still check this graph record.
        </p>
      ) : profile ? (
        <div className="full extra-source">
          <label className="check-line">
            <input
              type="checkbox"
              checked={direct}
              onChange={(e) => choose(e.target.checked)}
              name="direct"
            />
            Also check {record.name} directly
          </label>
          {direct && (
            <div className="modal-grid">
              <p className="full">
                Requires <code>{profile.tool}</code> through the team gateway.{' '}
                {record.app === 'scalar'
                  ? 'The runner requests only company ID, status and update time. Older versions without the summary option cannot run this check.'
                  : 'The host returns only the comparison.'}
              </p>
              <Expected
                source="product"
                kind={record.app + '.' + record.kind}
                choices={product}
                saved={saved?.product}
              />
            </div>
          )}
        </div>
      ) : (
        <p className="full muted">This record supports a graph check only.</p>
      )}
    </>
  )
}
function valueOf(form: FormData, part: string) {
  const field = String(form.get(part + 'Field'))
  const raw = String(form.get(part + 'Value'))
  return {
    [field]:
      field === 'exists'
        ? true
        : bool.includes(field)
          ? raw === 'true'
          : numeric.includes(field)
            ? Number(raw)
            : raw,
  }
}
function RecordEditor({
  initial,
  original,
  identifiers,
  capacity,
  submit,
  cancel,
  live,
  enabled,
  adding,
}: {
  initial: string
  original?: Selection
  identifiers: Set<string>
  capacity: number
  submit: (v: Selection) => void
  cancel: () => void
  live: boolean
  enabled: boolean
  adding: boolean
}) {
  const [urn, set] = useState(original?.urn ?? initial)
  const form = useRef<HTMLFormElement>(null)
  const [over, tooMany] = useState(false)
  const selected = referenceParts(urn)
  const duplicate = identifiers.has(urn)
  useEffect(() => {
    if (original) form.current?.querySelector<HTMLElement>('[type=submit]')?.focus()
    else if (adding) form.current?.querySelector<HTMLElement>('select')?.focus()
  }, [original, adding])
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!selected || !enabled || duplicate) return
    const f = new FormData(e.currentTarget)
    if (f.has('direct') && capacity < 2) {
      tooMany(true)
      return
    }
    submit({
      urn,
      graph: valueOf(f, 'graph'),
      maxAgeSeconds: Number(f.get('maxAge')),
      ...(f.has('direct') ? { product: valueOf(f, 'product') } : {}),
    })
  }
  return (
    <form ref={form} onSubmit={save} onChange={() => tooMany(false)}>
      <div className="modal-fields">
        <RecordPicker label="Admetos record" build value={urn} change={set} required />
        {duplicate ? (
          <p className="full warning" role="alert">
            This record is already in the plan. Edit that entry or choose another record.
          </p>
        ) : selected ? (
          <Conditions key={urn} record={selected} saved={original?.urn === urn ? original : undefined} />
        ) : urn ? (
          <p className="full muted">Use a supported record type and its exact ID.</p>
        ) : null}
        {!enabled ? (
          <p className="full muted">
            Select a project and workspace with an Admetos team address to export a plan.
          </p>
        ) : !live ? (
          <p className="full muted">
            Team access is unconfirmed. You can prepare a plan while setup is pending.
          </p>
        ) : null}
        {over && (
          <p role="alert" className="full warning">
            One check remains. Keep the graph check only or remove another entry first.
          </p>
        )}
      </div>
      <div className="dialog-footer">
        <Button variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={!selected || !enabled || duplicate}>
          Review plan <ChevronRight size={14} />
        </Button>
      </div>
    </form>
  )
}

function Composer({ data, team }: { data: Row; team: string }) {
  const { ws, catalog, close } = useApp()
  const [records, save] = useState<Selection[]>([])
  const [index, edit] = useState<number | null>(0)
  const gateway = ws.actor.gateway
  const live = !!(gateway?.listed && gateway.read && gateway.registeredEndpoint)
  const project = ws.projects.find((p) => p.id === data.project)
  const enabled = !!(project && team && team !== 'apps' && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(team))
  const others = records.filter((_, i) => i !== index)
  const start = records.length === 0
  return (
    <ModalFrame
      title={
        index === null
          ? 'Review source plan'
          : start
            ? 'Compare sources'
            : index < records.length
              ? 'Edit source'
              : 'Add a record'
      }
      description={ws.actor.workspace + '  /  ' + catalog(data.project)}
    >
      {index !== null ? (
        <RecordEditor
          initial={start ? String(data.urn ?? '') : ''}
          original={records[index]}
          adding={!start}
          identifiers={new Set(others.map((row) => row.urn))}
          capacity={sourceLimit - others.reduce((n, r) => n + (r.product ? 2 : 1), 0)}
          cancel={() => (start ? close() : edit(null))}
          live={live}
          enabled={enabled}
          submit={(v) => {
            const next = records.slice()
            next[index] = v
            save(next)
            edit(null)
          }}
        />
      ) : project && enabled ? (
        <SourceOverview records={records} project={project} team={team} edit={edit} change={save} />
      ) : (
        <div className="modal-fields">
          <p role="alert" className="full">
            Project access changed. Reopen Connections and select the workspace again.
          </p>
        </div>
      )}
    </ModalFrame>
  )
}
export function SourcePlan({ data }: { data: Row }) {
  const { ws } = useApp()
  const team = ws.actor.gateway?.slug ?? ''
  // Never carry a draft into a new workspace, project or gateway address.
  return <Composer key={JSON.stringify([ws.actor.org, data.project, team])} data={data} team={team} />
}
