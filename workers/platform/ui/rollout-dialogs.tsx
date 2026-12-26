import { useState } from 'react'
import { Field } from './parts'
import { ModalForm, Load, Pager, SearchBox, Button } from './parts'
import { api, useApp, useRead, useRemote, useDebounce } from './use'
import { val, amount, NumberField, ProjectField, useProjectChoice, useSubmit } from './forms'
import { admins, type Row } from './types'

function Observer({ project }: { project: string }) {
  const [selected, choose] = useState<Row | undefined>()
  const [before, set] = useState<number | undefined>()
  const data = useRemote(
    () => api.grants('list', { before }),
    'rollout-targets:' + project + ':' + before,
    false,
  )
  const available = (data.data?.items || []).filter(
    (r: Row) =>
      r.project === project && r.permissions.includes('observe') && !r.revoked && r.expires > Date.now(),
  )
  return (
    <div className="full flex-column">
      <Field
        label="Measurement source"
        wide
        hint="Only the selected observer can submit automatic readings. Its grant must stay active."
      >
        <select
          name="observer"
          value={selected?.actor || ''}
          onChange={(e) => choose(available.find((g: Row) => g.actor === e.target.value))}
        >
          <option value="">Project owner or administrator</option>
          {selected && !available.some((g: Row) => g.actor === selected.actor) && (
            <option value={selected.actor}>
              {selected.name} · {selected.id.slice(4, 12)}
            </option>
          )}
          {available.map((g: Row) => (
            <option key={g.id} value={g.actor}>
              {g.name} · {g.id.slice(4, 12)}
            </option>
          ))}
        </select>
      </Field>
      {data.error && <small>Agent access unavailable. Check your active grants.</small>}
      {(before || data.data?.next) && (
        <div className="inline">
          {before && (
            <Button small onClick={() => set(undefined)}>
              Latest grants
            </Button>
          )}
          {data.data?.next && (
            <Button small onClick={() => set(data.data!.next)}>
              Earlier grants
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
function Candidate({ project, select }: { project: string; select: (r: Row) => void }) {
  const [q, search] = useState(''),
    [offset, page] = useState(0)
  const data = useRead('work', {
    project,
    state: 'accepted',
    q: useDebounce(q),
    offset,
    limit: 6,
    sort: 'recent',
  })
  return (
    <div className="full flex-column">
      <SearchBox
        value={q}
        set={(v) => {
          search(v)
          page(0)
        }}
        placeholder="Find an accepted task"
      />
      <Load data={data}>
        {(r) => (
          <>
            {r.items
              .filter((x: Row) => x.suite && x.result)
              .map((x: Row) => (
                <Button key={x.id} onClick={() => select(x)}>
                  {x.title}
                </Button>
              ))}
            {!r.items.some((x: Row) => x.suite && x.result) && (
              <p className="muted">This page has no accepted tasks with a passing standard.</p>
            )}
            <Pager count={r.items.length} offset={offset} next={r.next} limit={6} change={page} />
          </>
        )}
      </Load>
    </div>
  )
}

export function OpenRollout({ task }: { task?: Row }) {
  const { go, ws, catalog } = useApp()
  const { send, done } = useSubmit()
  const [selected, select] = useState(task)
  const [project, change] = useProjectChoice(task?.project, false, true)
  return (
    <ModalForm
      title="New rollout"
      action="Open rollout"
      wide
      description="Watch a build against an accepted task. Record the procedure, reviewer and limits. The release itself stays with the receiving product."
      disabled={!selected}
      submit={async (f) => {
        if (!selected) return
        const steps = String(f.get('steps'))
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean)
        if (!steps.length || steps.length > 20 || steps.some((x) => x.length > 500))
          throw Error('Enter 1 to 20 steps, each up to 500 characters.')
        const limits = Object.fromEntries(
          ['budgetCents', 'maxLatencyMs', 'minSamples', 'freshnessSeconds'].map((k) => [k, amount(f, k)]),
        )
        const observer = val(f, 'observer')
        const urns = [
          ...new Set(
            String(f.get('watch') || '')
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ]
        if (
          urns.length > 12 ||
          urns.some(
            (u) => !/^urn:admetos:poggle:(project|proposal|note|task|run):[A-Za-z0-9_-]{2,96}$/.test(u),
          )
        )
          throw Error('Enter up to 12 shared Poggle record URNs on separate lines.')
        const watch = await Promise.all(
          urns.map(async (urn) => {
            const row = await api.read<Row>('object', { urn })
            if (row.project !== project) throw Error('All watched records must be in this project.')
            return { urn, revision: row.revision, status: row.status, observedAt: row.changed }
          }),
        )
        const r = await send('rollout.open', {
          task: selected.id,
          run: selected.result,
          expected: selected.version,
          build: val(f, 'build'),
          title: val(f, 'title'),
          steps,
          done: val(f, 'done'),
          ...limits,
          watch,
          maxErrorBps: Math.round(amount(f, 'errorRate') * 100),
          maxExposureBps: Math.round(amount(f, 'exposure') * 100),
          ...(observer ? { observer } : {}),
        })
        done('Rollout opened')
        go('rollout', r.id, { project })
      }}
    >
      {!selected ? (
        <>
          <ProjectField value={project} change={change} manage />
          {project && <Candidate project={project} select={select} key={project} />}
        </>
      ) : (
        <>
          <div className="full flex between">
            <div className="flex-column">
              <small>
                {catalog(project)} · Task v{selected.version}
              </small>
              <strong>{selected.title}</strong>
            </div>
            {!task && (
              <Button small variant="ghost" onClick={() => select(undefined)}>
                Change task
              </Button>
            )}
          </div>
          <Field label="Rollout name">
            <input required data-focus name="title" maxLength={180} defaultValue={selected.title} />
          </Field>
          <Field label="Build ID">
            <input
              required
              name="build"
              placeholder="release-108"
              pattern={'[a-zA-Z0-9][a-zA-Z0-9._~\\-]{0,127}'}
              maxLength={128}
            />
          </Field>
          <Field wide label="Procedure" hint="One step per line. Up to 20 steps.">
            <textarea
              name="steps"
              required
              rows={3}
              maxLength={10020}
              placeholder={'Confirm the approved build\nVerify the rollback record'}
            />
          </Field>
          <Field wide label="Definition of done">
            <textarea
              name="done"
              rows={2}
              required
              maxLength={500}
              placeholder="What evidence must the reviewer see?"
            />
          </Field>
          <NumberField label="Error limit (%)" name="errorRate" initial={1} min={0} max={100} step={0.01} />
          <NumberField label="Latency limit (ms)" name="maxLatencyMs" initial={1000} min={1} />
          <NumberField
            label="Exposure limit (%)"
            name="exposure"
            initial={5}
            min={0.01}
            max={10}
            step={0.01}
          />
          <NumberField
            label="Budget (US cents)"
            hint="Zero permits no spend."
            name="budgetCents"
            initial={0}
          />
          <NumberField label="Minimum sample size" name="minSamples" initial={100} min={1} />
          <NumberField
            label="Reading lifetime (seconds)"
            name="freshnessSeconds"
            initial={300}
            min={30}
            max={86400}
          />
          {admins(ws.actor) && <Observer project={project} key={project} />}
          <Field
            wide
            label="Additional records (optional)"
            hint="One Poggle URN per line. The accepted task and its inputs are already monitored."
          >
            <textarea name="watch" rows={2} placeholder="urn:admetos:poggle:note:…" maxLength={3100} />
          </Field>
        </>
      )}
    </ModalForm>
  )
}

const instructions: Record<string, [string, string]> = {
  step: ['Record step', 'Describe the evidence for this procedure step.'],
  submit: ['Request review', 'An independent reviewer will confirm the procedure and the accepted task.'],
  approve: [
    'Approve rollout',
    'Confirm the recorded procedure, accepted result and limits for this build.',
  ],
  reject: ['Reject rollout', 'Explain what needs to change. This stops the rollout record.'],
  canary: [
    'Start canary',
    'Start the measurement window. Report a fresh reading before the deadline. This does not deploy anything.',
  ],
  sample: [
    'Record measurement',
    'Use observed values from the named build. Report cumulative spend and one fresh interval.',
  ],
  complete: [
    'Complete rollout',
    'Confirm the evidence and final decision. Verify delivery separately at the receiving product.',
  ],
  stop: ['Stop rollout', 'Record why measurements should stop. Stop any external traffic at its source.'],
  resume: ['Restart procedure', 'Repeat every step and get another approval. Prior spend carries forward.'],
}
export const commandTitle = (action: string) => instructions[action]![0]
function Reading({
  label,
  name,
  min = 0,
  max = 1000000000,
  step = 1,
}: {
  label: string
  name: string
  min?: number
  max?: number
  step?: number
}) {
  return (
    <Field label={label}>
      <input required type="number" name={name} min={min} max={max} step={step} />
    </Field>
  )
}
export function RolloutAction({ current: r, action }: { current: Row; action: string }) {
  const { send, done } = useSubmit()
  const [at] = useState(() => new Date().toISOString())
  const [title, help] = instructions[action]!
  const measure = action === 'sample'
  return (
    <ModalForm
      title={title}
      description={help}
      action={title}
      danger={action === 'stop' || action === 'reject'}
      submit={async (f) => {
        const shared = { id: r.id, expected: r.version, evidence: val(f, 'evidence') }
        const data = measure
          ? {
              ...shared,
              at: val(f, 'at'),
              build: val(f, 'build'),
              samples: amount(f, 'samples'),
              errors: amount(f, 'errors'),
              latencyMs: amount(f, 'latencyMs'),
              spentCents: amount(f, 'spentCents'),
              exposureBps: Math.round(amount(f, 'exposure') * 100),
            }
          : { ...shared, action }
        if (measure && amount(f, 'errors') > amount(f, 'samples'))
          throw Error('Error count must fit within the measured samples.')
        const result = await send(measure ? 'rollout.sample' : 'rollout.update', data)
        done(result.stage === 'halted' ? 'Rollout stopped' : 'Rollout updated', result.reason)
      }}
    >
      <div className="full flex-column">
        <small>
          {r.contract.build} · v{r.version}
        </small>
        <b>{action === 'step' ? r.contract.steps[r.step] : r.contract.title}</b>
      </div>
      {measure && (
        <>
          <Field label="Observed build">
            <input required name="build" defaultValue={r.contract.build} />
          </Field>
          <Field label="Interval end (ISO time)">
            <input required name="at" defaultValue={at} />
          </Field>
          <Reading label="Samples" name="samples" min={1} />
          <Reading label="Errors" name="errors" />
          <Reading label="Latency (ms)" name="latencyMs" />
          <Reading label="Exposure (%)" name="exposure" step={0.01} max={100} />
          <Reading label="Total spend (US cents)" name="spentCents" min={r.spent} />
        </>
      )}
      <Field wide label="Evidence" hint="Record a concise observation or a reference without credentials.">
        <textarea name="evidence" data-focus required rows={3} maxLength={500} />
      </Field>
    </ModalForm>
  )
}
