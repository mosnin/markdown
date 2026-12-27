import { RecordPicker } from './product-reference'
import { useState } from 'react'
import { conditions, documentTargets, fields } from '../shared/effect-types'
import { useApp, useDebounce, useRead } from './use'
import { capitalize, type Row } from './types'
import { Field, Load, ModalForm } from './parts'
import { NumberField, ProjectField, useProjectChoice, useSubmit, val, amount } from './forms'

export function EffectDialog({ data }: { data: Row }) {
  const { catalog, go } = useApp()
  const { send, done } = useSubmit()
  if (data.action === 'create') return <NewRule data={data} />
  const r = data.rule,
    retiring = data.action === 'retire'
  return (
    <ModalForm
      title={retiring ? 'Retire condition' : 'Check source'}
      action={retiring ? 'Retire condition' : 'Run check'}
      danger={retiring}
      description={catalog(r.project) + ' · ' + r.name}
      submit={async (f) => {
        const pinned = { id: r.id, digest: r.digest }
        if (retiring) {
          await send('effect.save', { action: 'retire', ...pinned })
          done('Condition retired')
          return
        }
        const result = await send('effect.check', { ...pinned, session: val(f, 'session') })
        done(
          result.result === 'verified'
            ? 'Effect verified'
            : result.result === 'unknown'
              ? 'Evidence unavailable'
              : 'Effect refuted',
          'Read the source and observation time before using this result.',
          result.result === 'verified' ? 'confirmation' : 'error',
        )
        go('effect', r.id, { project: r.project, observation: result.id }, true)
      }}
    >
      {retiring ? (
        <p className="full">
          This stops future checks. Standards pinned to this condition will hold new submissions until a new
          revision replaces it. Historical observations stay available.
        </p>
      ) : (
        <>
          <div className="full flex-column">
            <b>{conditions[r.condition.effect as keyof typeof conditions]}</b>
            <code className="read-target">
              {r.condition.urn || documentTargets[r.condition.target as keyof typeof documentTargets]}
            </code>
            <p>
              Uses one of {r.daily} daily checks. {r.daily - r.used} remaining today. Poggle will record the
              result and a timestamp in this project.
            </p>
          </div>
          <Field
            label={r.sessionOnly ? 'Assignment session' : 'Assignment session (optional)'}
            wide
            hint="For a task, use your active session ID. A standalone observation cannot be submitted for an assignment."
          >
            <input
              name="session"
              placeholder="Session ID"
              spellCheck={false}
              defaultValue={data.session}
              maxLength={96}
              required={r.sessionOnly}
            />
          </Field>
        </>
      )}
    </ModalForm>
  )
}
function NewRule({ data }: { data: Row }) {
  const { go } = useApp()
  const { send, done } = useSubmit()
  const [project, select] = useProjectChoice(data.project)
  const [source, change] = useState(data.urn ? 'external' : 'project')
  const preset = data.expected && Object.keys(data.expected)[0]
  const [effect, condition] = useState<string>(
    preset && preset !== 'exists' ? 'field_changed' : 'record_exists',
  )
  const [field, set] = useState<string>(preset && preset !== 'exists' ? preset : 'state')
  const [urn, reference] = useState<string>(data.urn || '')
  const page = source === 'document',
    external = source === 'external',
    local = !external && !page
  return (
    <ModalForm
      title="New effect check"
      action="Approve condition"
      description="Authorize one read-only condition for this project. Verifiers can run it until you retire it."
      disabled={!project}
      submit={async (f) => {
        const target = external
          ? val(f, 'urn')
          : source === 'project'
            ? 'urn:admetos:poggle:project:' + project
            : val(f, 'object')
        if (!page && !target) throw Error('Choose the record to check.')
        const expected = page
          ? { effect: 'url_serves', target: val(f, 'target'), contains: val(f, 'contains') }
          : effect === 'field_changed'
            ? {
                effect,
                urn: target,
                field,
                value: field === 'bytes' ? amount(f, 'value') : val(f, 'value'),
                event_id: val(f, 'event'),
              }
            : { effect, urn: target }
        const r = await send('effect.save', {
          action: 'create',
          project,
          name: val(f, 'name'),
          condition: expected,
          ttl: amount(f, 'ttl'),
          daily: amount(f, 'daily'),
          sessionOnly: f.has('sessionOnly'),
          viaAdmetos: f.has('viaAdmetos'),
          requireNewer: f.has('requireNewer'),
        })
        done('Condition approved')
        go('effect', r.id, { project })
      }}
    >
      <Field label="Condition name" wide>
        <input required name="name" maxLength={100} placeholder="Release is complete" />
      </Field>
      <ProjectField value={project} change={select} />
      <Field label="Source" wide>
        <select
          value={source}
          onChange={(e) => {
            change(e.target.value)
            condition('record_exists')
            set(e.target.value === 'project' ? 'status' : 'state')
          }}
        >
          <option value="project">This project</option>
          <option value="task">Poggle task</option>
          <option value="note">Shared note</option>
          <option value="external">Admetos record by URN</option>
          <option value="document">Public Admetos page</option>
        </select>
      </Field>
      {page ? (
        <>
          <Field label="Page" wide hint="Poggle checks for HTTP 200. Redirects are not followed.">
            <select name="target">
              {Object.entries(documentTargets).map(([id, url]) => (
                <option key={id} value={id}>
                  {url}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Required text (optional)"
            wide
            hint="Exact match in the first 256,000 bytes. The check does not retain the page."
          >
            <input name="contains" maxLength={160} placeholder="Public text only" />
          </Field>
        </>
      ) : (
        <>
          {external && (
            <RecordPicker
              name="urn"
              value={urn}
              required
              change={reference}
              hint="The Admetos graph requires an active installation."
            />
          )}
          {external && urn.startsWith('urn:admetos:poggle:run:') && (
            <label className="check-line full">
              <input name="viaAdmetos" type="checkbox" defaultChecked={!!data.expected} />
              Read the receiving Admetos graph to verify publication
            </label>
          )}
          {local && source !== 'project' && project && (
            <PickRecord key={source + project} project={project} kind={source} />
          )}
          <Field wide label="Expected condition">
            <select value={effect} onChange={(e) => condition(e.target.value)}>
              {Object.entries(conditions)
                .filter(
                  ([k]) => k !== 'url_serves' && (!local || k === 'record_exists' || k === 'field_changed'),
                )
                .map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
            </select>
          </Field>
          {effect === 'field_changed' && (
            <>
              <Field
                label="Card field"
                hint={local ? 'Status uses Poggle values. State uses Admetos values.' : undefined}
              >
                <select value={field} onChange={(e) => set(e.target.value)}>
                  {fields
                    .filter(
                      (k) =>
                        !local ||
                        ['is', 'status'].includes(k) ||
                        (k === 'state' && source !== 'note') ||
                        (k === 'due' && source === 'task'),
                    )
                    .map((k) => (
                      <option key={k} value={k}>
                        {capitalize(k)}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Required value">
                <input
                  name="value"
                  defaultValue={external && data.urn === urn ? data.expected?.[field] : undefined}
                  key={field + ':' + (external && data.urn === urn)}
                  type={field === 'bytes' ? 'number' : 'text'}
                  min={0}
                  maxLength={160}
                  required
                  placeholder={field === 'status' ? 'accepted' : field === 'state' ? 'done' : 'Exact value'}
                />
              </Field>
              {external && urn.startsWith('urn:admetos:operate:task:') && field === 'state' && (
                <Field
                  wide
                  label="Occurrence event ID (optional)"
                  hint="Operate must confirm the current occurrence."
                >
                  <input name="event" maxLength={128} spellCheck={false} />
                </Field>
              )}
            </>
          )}
          <label className="check-line full">
            <input name="requireNewer" type="checkbox" />
            Require a source update after approval
          </label>
        </>
      )}
      <NumberField label="Daily checks" name="daily" min={1} max={5000} initial={100} />
      <NumberField label="Valid for (seconds)" name="ttl" min={30} max={86400} initial={300} />
      <label className="check-line full">
        <input name="sessionOnly" type="checkbox" />
        Only allow checks during an active assignment
      </label>
      <label className="check-line full">
        <input type="checkbox" required />
        Share this expectation and its observation history with project readers
      </label>
    </ModalForm>
  )
}
function PickRecord({ project, kind }: { project: string; kind: string }) {
  const [term, set] = useState('')
  const q = useDebounce(term.trim())
  const rows = useRead(kind === 'task' ? 'work' : 'notes', { project, q: q || undefined, limit: 40 }, false)
  return (
    <div className="full flex-column">
      <Field label="Find a record">
        <input
          type="search"
          value={term}
          placeholder="Search this project"
          maxLength={96}
          onChange={(e) => set(e.target.value)}
        />
      </Field>
      <Load data={rows}>
        {(r) => (
          <Field label={kind === 'task' ? 'Task' : 'Note'}>
            <select required name="object" key={q} defaultValue="">
              <option value="" disabled>
                {r.items.length ? 'Select a record' : 'No matching records'}
              </option>
              {r.items.map((x: Row) => (
                <option key={x.id} value={'urn:admetos:poggle:' + kind + ':' + x.id}>
                  {x.title} · {x.id.slice(-8)}
                </option>
              ))}
            </select>
          </Field>
        )}
      </Load>
    </div>
  )
}
