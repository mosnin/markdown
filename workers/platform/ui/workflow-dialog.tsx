import { ReadingConsent } from './reading'
import { useRef } from 'react'
import { Facts, Field, ModalForm } from './parts'
import { useSubmit, val } from './forms'
import { useApp } from './use'
import { type Row, number, money, uniqueKey } from './types'

const labels: Record<string, [string, string, string]> = {
  activate: [
    'Activate workflow',
    'Activate',
    'Check the steps, source versions and run limit. Anyone with access to the project can see the resulting work.',
  ],
  pause: [
    'Pause workflow',
    'Pause',
    'Existing runs continue. This clears pending starts. Events during the pause are ignored.',
  ],
  archive: [
    'Archive workflow',
    'Archive',
    'This ends future starts permanently. The run history and current assignments are retained.',
  ],
  start: [
    'Start workflow',
    'Start run',
    'This will create the approved tasks in this project. Authorized workers can claim them immediately.',
  ],
  cancel: [
    'Cancel workflow run',
    'Cancel run',
    'Every step in this run will be cancelled, including accepted results. Dependent work reopens. Check any external action separately.',
  ],
}

export function triggerLabel(t: Row) {
  if (t.kind === 'interval')
    return (
      'Every ' +
      (t.minutes % 1440 === 0
        ? t.minutes / 1440 === 1
          ? 'day'
          : t.minutes / 1440 + ' days'
        : t.minutes % 60 === 0
          ? t.minutes === 60
            ? 'hour'
            : t.minutes / 60 + ' hours'
          : t.minutes + ' minutes')
    )
  if (t.kind === 'accepted') return 'Accepted result · ' + t.suite
  return t.agents ? 'Manual · People and agents' : 'Manual · People only'
}
export function WorkflowDialog({ data }: { data: Row }) {
  const { catalog, go } = useApp()
  const { send, done } = useSubmit()
  const { r, action, report } = data
  const occurrence = useRef(uniqueKey())
  const [title, button, description] = labels[action]!
  const activate = action === 'activate',
    start = action === 'start',
    cancel = action === 'cancel'
  return (
    <ModalForm
      title={title}
      action={report ? 'Start with check' : button}
      description={description}
      danger={cancel || action === 'archive'}
      submit={async (f) => {
        if (start) {
          const result = await send('workflow.start', {
            id: r.id,
            revision: r.revision,
            occurrence: occurrence.current,
            input: val(f, 'input'),
            ...(report
              ? { capacity: { at: report.at, stamp: report.stamp, scenario: report.detail.scenario } }
              : {}),
          })
          done('Run started', number(result.steps) + ' tasks')
          go('instance', result.id, { project: r.project })
        } else if (cancel) {
          const stopped = await send('workflow.cancel', { id: r.id, reason: val(f, 'reason') })
          done('Run cancelled', number(stopped.affected) + ' tasks affected')
        } else {
          const state = await send('workflow.state', {
            id: r.id,
            expected: r.version,
            action,
            ...(activate ? { confirm: r.digest } : {}),
            ...(activate && r.pins.reader && val(f, 'approveReading') ? { approveReading: true } : {}),
          })
          done(
            state.state === 'active'
              ? 'Workflow activated'
              : action === 'pause'
                ? 'Workflow paused'
                : 'Workflow archived',
            state.skipped ? number(state.skipped) + ' pending starts cleared' : undefined,
          )
        }
      }}
    >
      <div className="full">
        <Facts
          items={[
            ['Project', catalog(r.project)],
            ['Workflow', r.name],
            ['Revision', r.revision + ' · ' + r.digest.slice(0, 12)],
            ...(cancel
              ? ([
                  ['Run', r.number],
                  ['Already accepted', r.accepted + ' / ' + r.total],
                ] as [string, string][])
              : ([
                  ['Trigger', triggerLabel(r.trigger)],
                  ['Starts left', r.allowed - r.started + ' · ' + r.parallel + ' at once'],
                  ['Steps', number(r.steps)],
                  [
                    report ? 'With checks' : 'Work per run',
                    number((report?.attempts ?? r.perRun).tokens) +
                      ' tokens · ' +
                      money((report?.attempts ?? r.perRun).cents),
                  ],
                ] as [string, string][])),
          ]}
        />
      </div>
      {activate && (
        <>
          <p className="full muted">
            The estimate includes configured work attempts. Independent reproduction and manual retries can
            cost more. Use Check capacity to include reproduction. Current workspace and project limits
            still apply.
          </p>
          {r.pins.reader && <ReadingConsent steps={r.definition.steps} starts={r.allowed - r.started} />}
          {r.kind === 'interval' && (
            <p className="full muted">
              Intervals use UTC. If Poggle wakes late, it runs the most recent interval only. If every slot
              is full the start is skipped.
            </p>
          )}
          {r.kind === 'accepted' && (
            <p className="full muted">
              Only newly accepted, passing results on the watched standard qualify. Tasks from workflows
              never start this trigger. A qualifying root depends on the actual accepted task.
            </p>
          )}
          <label className="check-line full">
            <input type="checkbox" required />I checked the revision, timing, budget and review
            requirements.
          </label>
        </>
      )}
      {report && (
        <>
          <p className="full">
            The estimate is {number(report.finish)} minutes against a{' '}
            {number(report.detail.scenario.withinMinutes)} minute target. Poggle will recheck policy,
            current limits and this revision before creating the tasks. Assumptions will be saved with the
            project. No time or people are reserved.
          </p>
          <label className="check-line full">
            <input type="checkbox" required />I checked staffing, independence, availability and the
            allowances for this run.
          </label>
        </>
      )}
      {start && r.requiresInput && (
        <Field
          label="Run input"
          wide
          hint="Shared with the project. Keep secrets and private material out."
        >
          <textarea name="input" rows={4} maxLength={1000} required />
        </Field>
      )}
      {cancel && (
        <Field wide label="Reason">
          <textarea required name="reason" maxLength={4000} rows={3} />
        </Field>
      )}
    </ModalForm>
  )
}
