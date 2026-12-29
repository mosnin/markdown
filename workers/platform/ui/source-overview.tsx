import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Download, Pencil, Plus, Trash2 } from 'lucide-react'
import { sourcePlanDigest, composeSources, sourceLimit, type Selection } from '../shared/source-plan'
import { fields } from '../shared/effect-types'
import { Button, Copy, DataBlock, Facts, IconButton } from './parts'
import { downloadJson } from './lists'
import { labelKind, recordField, referenceParts } from './product-reference'
import { useApp } from './use'
import { managed, type Project } from './types'

const summary = (c: Selection['graph']) => {
  const [field, value] = Object.entries(c)[0]
  return recordField(field) + (field === 'exists' ? '' : ' · ' + String(value))
}
const period = (seconds: number) =>
  seconds >= 86400
    ? seconds / 86400 + ' d'
    : seconds >= 3600
      ? seconds / 3600 + ' h'
      : seconds / 60 + ' min'
const estimate = 'node poggle/scripts/poggle.mjs inspect-sources --local < poggle-sources.json'
const inspect = 'node poggle/scripts/poggle.mjs inspect-sources --summary < poggle-sources.json'
const compare = 'node poggle/scripts/poggle.mjs compare-sources --checked < poggle-sources.json'
function HostReview({ pin }: { pin: string }) {
  return (
    <details className="source-host unfold">
      <summary>Verify on the runner</summary>
      <p>
        Send the plan fingerprint separately to the approved host. Set <code>POGGLE_SOURCE_PIN</code> to the
        full value. Use the independent workspace key pin and the assigned Admetos team connection.
      </p>
      <div className="code-command">
        <code>{pin}</code>
        <Copy value={pin} compact label="Copy plan fingerprint" />
      </div>
      <p>
        Check the read count offline. Set <code>POGGLE_SOURCE_MAX_READS</code> to the approved limit.
      </p>
      <div className="code-command">
        <code>{estimate}</code>
        <Copy value={estimate} compact label="Copy offline check" />
      </div>
      <p>To check only the installed definitions, run this command. It sends no record IDs.</p>
      <div className="code-command">
        <code>{inspect}</code>
        <Copy value={inspect} compact label="Copy definition check" />
      </div>
      <p>
        After approval, compare the records. The runner checks the plan and definitions again. A match alone
        cannot approve work.
      </p>
      <div className="code-command">
        <code>{compare}</code>
        <Copy value={compare} compact label="Copy checked comparison" />
      </div>
      <a
        className="text-link"
        href="https://docs.admetos.si/poggle/source-review"
        rel="noreferrer"
        target="_blank"
      >
        Host instructions <ArrowUpRight size={13} />
      </a>
    </details>
  )
}

export function SourceOverview({
  records,
  project,
  team,
  edit,
  change,
}: {
  records: Selection[]
  project: Project
  team: string
  edit: (index: number) => void
  change: (rows: Selection[]) => void
}) {
  const { ws, notify, play, open } = useApp()
  const area = useRef<HTMLDivElement>(null)
  const [removed, undo] = useState<{ at: number; item: Selection }>()
  const org = ws.actor.org
  const plan = useMemo(
    () => composeSources({ org, project: project.id, team }, records),
    [org, project.id, team, records],
  )
  const [stamp, store] = useState<{ plan: typeof plan; pin: string }>()
  const pin = stamp?.plan === plan ? stamp.pin : undefined
  useEffect(() => {
    let active = true
    void sourcePlanDigest(plan).then(
      (value) => {
        if (active) store({ plan, pin: value })
      },
      () => {
        if (active) store({ plan, pin: '' })
      },
    )
    return () => {
      active = false
    }
  }, [plan])
  useEffect(() => {
    area.current?.focus()
  }, [])
  const first = records[0]
  const selected = referenceParts(first.urn)!
  const graphField = Object.keys(first.graph)[0]
  const solo = records.length === 1
  const rule =
    solo &&
    managed(project, ws.actor) &&
    project.status === 'active' &&
    (selected.app !== 'poggle' || selected.kind === 'run') &&
    (graphField === 'exists' || fields.some((field) => field === graphField)) &&
    !(selected.app === 'operate' && selected.kind === 'task' && !['exists', 'state'].includes(graphField))
  const remove = (i: number) => {
    if (records.length <= 1) return
    undo({ at: i, item: records[i] })
    change(records.filter((_, j) => i !== j))
    area.current?.focus()
  }
  const save = () => {
    if (!pin) return
    downloadJson(plan, 'poggle-sources')
    play('confirmation')
    notify({
      title: 'Plan downloaded',
      message: 'Confirm the plan fingerprint separately on the trusted host.',
      severity: 'success',
    })
  }
  return (
    <>
      <div
        ref={area}
        tabIndex={-1}
        className="modal-fields source-summary"
        role="region"
        aria-label="Source plan summary"
      >
        <div className="full source-meter">
          <span>
            <b>
              {records.length} {solo ? 'record' : 'records'}
            </b>
            <span className="muted">
              {' '}
              · Up to {plan.checks.length} {plan.checks.length === 1 ? 'read' : 'reads'}
            </span>
          </span>
          <Button
            small
            icon={Plus}
            disabled={plan.checks.length >= sourceLimit}
            onClick={() => edit(records.length)}
          >
            Add a record
          </Button>
        </div>
        {removed && (
          <div className="full flex between wrap" role="status">
            <span>Record removed</span>
            <Button
              small
              variant="ghost"
              onClick={() => {
                const next = records.slice()
                next.splice(removed.at, 0, removed.item)
                change(next)
                undo(undefined)
                area.current?.focus()
              }}
            >
              Undo
            </Button>
          </div>
        )}
        {solo ? (
          <div className="full">
            <Facts
              items={[
                ['Source', selected.name + ' · ' + labelKind(selected.kind)],
                ['Record ID', <code>{selected.id}</code>],
                ['Admetos graph', summary(first.graph)],
                ['Maximum age', period(first.maxAgeSeconds)],
                ...(first.product ? [[selected.name, summary(first.product)] as [string, string]] : []),
              ]}
            />
          </div>
        ) : (
          <ol className="full source-rows" aria-label="Planned records">
            {records.map((record, i) => {
              const ref = referenceParts(record.urn)!
              const name = ref.name + ' ' + ref.id
              return (
                <li key={record.urn}>
                  <div className="source-identity">
                    <b>
                      {ref.name} · {labelKind(ref.kind)}
                    </b>
                    <code>{ref.id}</code>
                    <small>
                      Graph · {summary(record.graph)} · {period(record.maxAgeSeconds)} max
                    </small>
                    {record.product && (
                      <small>
                        {ref.name} · {summary(record.product)}
                      </small>
                    )}
                  </div>
                  <div className="inline">
                    <IconButton label={'Edit ' + name} icon={Pencil} size={14} onClick={() => edit(i)} />
                    <IconButton
                      label={'Remove ' + name}
                      icon={Trash2}
                      size={14}
                      onClick={() => remove(i)}
                    />
                  </div>
                </li>
              )
            })}
          </ol>
        )}
        <div className="full plan-review">
          <div className="source-scope">
            <span>Team MCP</span>
            <code>admetos.si/mcp/{team}</code>
          </div>
          <p>
            Review the team and fields before export. The read count excludes setup and permission checks.
          </p>
          {pin ? (
            <HostReview key={pin} pin={pin} />
          ) : pin === '' ? (
            <p role="alert" className="warning">
              Could not verify the plan fingerprint. Reopen the plan before export.
            </p>
          ) : (
            <p role="status">Checking the plan…</p>
          )}
          <DataBlock title="Plan JSON" value={plan} />
          <div className="inline wrap">
            {pin && <Copy value={JSON.stringify(plan, null, 2)} label="Copy plan" />}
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
        {rule && (
          <div className="full plan-proof">
            <p>Need signed evidence? Request an independent check of the graph condition in Poggle.</p>
            <Button
              small
              onClick={() =>
                open('effectAction', {
                  action: 'create',
                  project: project.id,
                  urn: first.urn,
                  expected: first.graph,
                })
              }
            >
              Set up effect check
            </Button>
          </div>
        )}
      </div>
      <div className="dialog-footer source-actions-footer">
        {solo && (
          <Button variant="ghost" onClick={() => edit(0)}>
            Edit
          </Button>
        )}
        <Button variant="primary" icon={Download} disabled={!pin} onClick={save}>
          Download plan
        </Button>
      </div>
    </>
  )
}
