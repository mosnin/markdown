import { useState, useEffect, useRef, type FormEvent } from 'react'
import { ArrowUpRight, Download, ChevronRight } from 'lucide-react'
import { cardFields, productReads, operateStates, supportsDirectId } from '../shared/product-reads'
import { fields } from '../shared/effect-types'
import { RecordPicker, referenceParts, labelKind } from './product-reference'
import { useApp } from './use'
import { capitalize, managed, type Row } from './types'
import { Button, Copy, DataBlock, Facts, Field, ModalFrame } from './parts'
import { downloadJson } from './lists'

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
const label = (v: string) =>
  v === 'exists' ? 'Record exists' : capitalize(v.replace(/([A-Z])/g, ' $1').toLowerCase())
const bool = ['requiresApproval', 'ctaAvailable', 'confirmed', 'safe', 'improved']
const numeric = ['bytes', 'revision', 'parts', 'done', 'held']
const time = ['starts', 'ends', 'updated', 'updatedAt', 'lastActiveAt', 'createdAt', 'endedAt', 'due']
function Expected({ kind, choices, source }: { kind: string; choices: string[]; source: string }) {
  const [field, select] = useState(choices[0])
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
            <select required name={source + 'Value'} defaultValue="">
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
function Conditions({ record }: { record: NonNullable<ReturnType<typeof referenceParts>> }) {
  const usable = supportsDirectId(record.app, record.id, record.kind)
  const profile = productReads[record.app + '.' + record.kind]
  const [direct, choose] = useState(false)
  const graph = [...(cardFields[record.is] ?? []), 'exists']
  const product = profile ? [...new Set(profile.variants.flatMap((v) => Object.keys(v.fields)))] : []
  return (
    <>
      <Expected kind={record.is} choices={graph} source="graph" />
      <Field label="Maximum age of the graph record" wide>
        <select name="maxAge" defaultValue="3600">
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
                Requires <code>{profile.tool}</code> through the team gateway. The host returns only the
                comparison.
              </p>
              <Expected source="product" kind={record.app + '.' + record.kind} choices={product} />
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
export function SourcePlan({ data }: { data: Row }) {
  const { ws, catalog, close, open, notify, play } = useApp()
  const initial = String(data.urn ?? '')
  const [urn, set] = useState(initial)
  const [review, show] = useState<Row>()
  const summaryRef = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const editing = useRef(false)
  useEffect(() => {
    if (review) summaryRef.current?.focus()
    else if (editing.current) form.current?.querySelector<HTMLElement>('[type=submit]')?.focus()
  }, [review])
  const selected = referenceParts(urn)
  const gateway = ws.actor.gateway
  const live = gateway?.listed && gateway.read && gateway.registeredEndpoint
  const project = ws.projects.find((p) => p.id === data.project)
  const canSet = managed(project, ws.actor) && project?.status === 'active'
  const slug = gateway?.slug
  const validTeam = slug && slug !== 'apps' && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(slug)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!selected || !project || !validTeam || review) return
    const f = new FormData(e.currentTarget)
    const checks: Row[] = [
      {
        key: 'published',
        via: 'graph',
        urn,
        expect: valueOf(f, 'graph'),
        maxAgeSeconds: Number(f.get('maxAge')),
      },
    ]
    if (f.has('direct')) checks.push({ key: 'current', via: 'product', urn, expect: valueOf(f, 'product') })
    show({ type: 'poggle.sources.v1', project: project.id, org: ws.actor.org, team: slug, checks })
  }
  const first = review?.checks[0],
    second = review?.checks[1]
  const graphField = first && Object.keys(first.expect)[0]
  const summary = (c: Row) => {
    const [k, v] = Object.entries(c.expect)[0]
    return label(k) + (k === 'exists' ? '' : ' · ' + String(v))
  }
  const saveRule =
    canSet &&
    selected &&
    (selected.app !== 'poggle' || selected.kind === 'run') &&
    (graphField === 'exists' || fields.includes(graphField)) &&
    !(selected.app === 'operate' && selected.kind === 'task' && !['exists', 'state'].includes(graphField))
  return (
    <ModalFrame
      title={review ? 'Review source plan' : 'Compare sources'}
      description={ws.actor.workspace + '  /  ' + catalog(data.project)}
    >
      <form ref={form} inert={!!review} onSubmit={submit} className={review ? 'source-plan-hidden' : ''}>
        <div className="modal-fields">
          <RecordPicker label="Admetos record" build value={urn} change={set} required />
          {selected ? (
            <Conditions key={urn} record={selected} />
          ) : urn ? (
            <p className="full muted">Use a supported record type and its exact ID.</p>
          ) : null}
          {!validTeam ? (
            <p className="full muted">Select a workspace with an Admetos team address to export a plan.</p>
          ) : !live ? (
            <p className="full muted">
              Team access is unconfirmed. You can prepare a plan while setup is pending.
            </p>
          ) : null}
        </div>
        <div className="dialog-footer">
          <Button variant="ghost" onClick={() => close()}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!selected || !project || !validTeam}>
            Review plan <ChevronRight size={14} />
          </Button>
        </div>
      </form>
      {review && selected && (
        <>
          <div
            ref={summaryRef}
            tabIndex={-1}
            className="modal-fields"
            role="region"
            aria-label="Source plan summary"
          >
            <div className="full">
              <Facts
                items={[
                  ['Source', selected.name + ' · ' + labelKind(selected.kind)],
                  ['Record ID', <code>{selected.id}</code>],
                  ['Admetos graph', summary(first)],
                  [
                    'Maximum age',
                    first.maxAgeSeconds >= 3600
                      ? first.maxAgeSeconds / 3600 + ' h'
                      : first.maxAgeSeconds / 60 + ' min',
                  ],
                  ...(second ? [[selected.name, summary(second)] as [string, string]] : []),
                  ['Read limit', review.checks.length + ' per run'],
                ]}
              />
            </div>
            <div className="full plan-review">
              <p>
                Review the plan before giving it to a trusted host. The host needs its own access. A match
                alone cannot approve a task.
              </p>
              <DataBlock title="Plan JSON" value={review} />
              <div className="inline wrap">
                <Copy value={JSON.stringify(review, null, 2)} label="Copy plan" />
                <a
                  href="https://docs.admetos.si/poggle/products"
                  className="text-link"
                  rel="noreferrer"
                  target="_blank"
                >
                  Run a comparison <ArrowUpRight size={13} />
                </a>
              </div>
            </div>
            {saveRule && (
              <div className="full plan-proof">
                <p>Need signed evidence? Request an independent check of the graph condition in Poggle.</p>
                <Button
                  small
                  onClick={() =>
                    open('effectAction', {
                      action: 'create',
                      project: data.project,
                      urn,
                      expected: first.expect,
                    })
                  }
                >
                  Set up effect check
                </Button>
              </div>
            )}
          </div>
          <div className="dialog-footer">
            <Button
              variant="ghost"
              onClick={() => {
                editing.current = true
                show(undefined)
              }}
            >
              Edit
            </Button>
            <Button
              variant="primary"
              icon={Download}
              onClick={() => {
                downloadJson(review, 'poggle-sources')
                play('confirmation')
                notify({
                  title: 'Plan downloaded',
                  message: 'Keep the file with your project configuration.',
                  severity: 'success',
                })
              }}
            >
              Download plan
            </Button>
          </div>
        </>
      )}
    </ModalFrame>
  )
}
