import { useState } from 'react'
import { Check, MessageSquareText, Pause, Play, Square } from 'lucide-react'
import { api, useApp, useRead } from './use'
import { Button, Field, ModalForm, Load, When, Status } from './parts'
import { val, useSubmit, jsonValue } from './forms'
import { type Row, capitalize } from './types'

export function SessionControl({ session }: { session: string }) {
  const { open, go, run, refresh } = useApp()
  const [after, page] = useState(0)
  const result = useRead('session.control', { session, after, limit: 10 })
  const [expanded, show] = useState<boolean | undefined>()
  const [busy, lock] = useState(false)
  async function confirm(r: Row, version: number) {
    lock(true)
    try {
      await run(async () => {
        await api.write('work.step', { task: r.task, session, action: 'heartbeat', acknowledge: version })
        refresh()
      }, 'Instruction acknowledged')
    } finally {
      lock(false)
    }
  }
  return (
    <Load data={result}>
      {(r) => {
        const visible = expanded ?? Boolean(r.pending || r.paused)
        const guide = (kind: string) => open('steer', { r, kind })
        if (!r.manage && !r.version && !r.tool && !r.mine) return null
        return (
          <div className="session-guidance">
            <div className="flex between wrap">
              <div className="flex wrap">
                {r.version ? (
                  <Button variant="ghost" small onClick={() => show(!visible)}>
                    {visible ? 'Hide guidance' : 'Guidance (' + r.version + ')'}
                  </Button>
                ) : (
                  <b>Session controls</b>
                )}
                <Button
                  small
                  variant="ghost"
                  onClick={() => go('transcript', r.session, { project: r.project })}
                >
                  Session history
                </Button>
                {r.paused && r.active && <Status state="paused" label="Paused by lead" />}
                {!!r.pending && <Status state="review" label={r.pending + ' to acknowledge'} />}
                {r.tool && (
                  <Button small onClick={() => go('tool', r.tool.id, { project: r.project })}>
                    Tool · {capitalize(r.tool.state)}
                  </Button>
                )}
              </div>
              {r.manage && (
                <div className="flex wrap">
                  <Button small icon={MessageSquareText} onClick={() => guide('advise')}>
                    Guide
                  </Button>
                  <Button
                    small
                    icon={r.paused ? Play : Pause}
                    onClick={() => guide(r.paused ? 'resume' : 'pause')}
                  >
                    {r.paused ? 'Resume session' : 'Pause session'}
                  </Button>
                  <Button small variant="ghost" icon={Square} onClick={() => guide('stop')}>
                    Stop session
                  </Button>
                </div>
              )}
            </div>
            {visible &&
              r.items.map((m: Row) => (
                <div className="session-message" key={m.version}>
                  <div className="flex wrap">
                    <b>{m.name}</b>
                    <small>
                      #{m.version} · {labels[m.kind]} · <When at={m.created} />
                    </small>
                    {m.acknowledged ? (
                      <small>
                        Seen <When at={m.acknowledged} />
                      </small>
                    ) : (
                      r.mine &&
                      r.active &&
                      m.kind === 'confirm' && (
                        <Button small icon={Check} disabled={busy} onClick={() => confirm(r, m.version)}>
                          Acknowledge
                        </Button>
                      )
                    )}
                  </div>
                  <p className="prose">{m.message}</p>
                </div>
              ))}
            {visible && (after > 0 || r.next) && (
              <div className="flex">
                {after > 0 && (
                  <Button small onClick={() => page(Math.max(0, after - 10))}>
                    Earlier
                  </Button>
                )}
                {r.next && (
                  <Button small onClick={() => page(r.next)}>
                    Later
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      }}
    </Load>
  )
}
const labels: Record<string, string> = {
  advise: 'Guidance',
  confirm: 'Confirmation required',
  pause: 'Pause',
  stop: 'Stop',
  resume: 'Resume',
}
const actions: Record<string, string> = {
  advise: 'Send guidance',
  pause: 'Pause session',
  resume: 'Resume session',
  stop: 'Stop session',
  approve: 'Approve once',
  reject: 'Reject request',
  resolve: 'Resolve outcome',
}
const descriptions: Record<string, string> = {
  advise:
    'The worker reads guidance at its next check. A required message must be acknowledged before the worker can submit or start a tool.',
  pause:
    'Block submission and new tool calls. The worker can still renew, report progress and finish an existing call.',
  resume: 'Allow work to continue on this assignment. Any required messages still need acknowledgement.',
  stop: 'End the lease and block the task. Check any outstanding actions before releasing their targets. Poggle cannot stop a process inside another product.',
  approve:
    'Review the target and arguments. A worker can take this approval once while its assignment is current. The receiving system also enforces its own permissions.',
  reject: 'Explain what the runner should change before making a new request.',
  resolve:
    'Check the receiving product using the original effect key. Resolve only when the outcome is known. This releases any reservations held after the session ended.',
}
export function SteerDialog({ r, kind }: { r: Row; kind: string }) {
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title={actions[kind]!}
      description={descriptions[kind]}
      action={actions[kind]!}
      danger={kind === 'stop'}
      submit={async (f) => {
        await send('session.steer', {
          session: r.session,
          expected: r.version,
          kind: f.get('required') ? 'confirm' : kind,
          message: val(f, 'message'),
        })
        done(
          kind === 'advise'
            ? 'Guidance sent'
            : kind === 'stop'
              ? 'Session stopped'
              : kind === 'pause'
                ? 'Session paused'
                : 'Session resumed',
        )
      }}
    >
      <Field wide label={kind === 'advise' ? 'Message' : 'Reason'}>
        <textarea name="message" required maxLength={2000} rows={4} />
      </Field>
      {kind === 'advise' && (
        <label className="check-line full">
          <input type="checkbox" name="required" />
          Require acknowledgement
        </label>
      )}
    </ModalForm>
  )
}
export function ToolDialog({ r, kind }: { r: Row; kind: string }) {
  const { send, done } = useSubmit()
  const [outcome, set] = useState('')
  const [edit, change] = useState(false)
  return (
    <ModalForm
      title={actions[kind]!}
      description={descriptions[kind]}
      action={actions[kind]!}
      danger={kind === 'reject'}
      disabled={kind === 'resolve' && !outcome}
      submit={async (f) => {
        await send('tool.decide', {
          id: r.id,
          expected: r.version,
          action: kind,
          reason: val(f, 'reason'),
          ...(kind === 'approve' && edit
            ? { arguments: jsonValue(val(f, 'arguments') ?? '', 'Arguments') }
            : {}),
          ...(kind === 'resolve'
            ? { outcome, ...(outcome === 'confirmed' ? { effect: val(f, 'effect') } : {}) }
            : {}),
        })
        done(
          kind === 'approve'
            ? 'Call approved'
            : kind === 'resolve'
              ? 'Outcome recorded'
              : 'Request rejected',
        )
      }}
    >
      <div className="full flex-column">
        <b>{r.tool}</b>
        <code className="tool-target">{r.target}</code>
        {kind === 'resolve' && <small className="tool-target">Effect key · {r.id}</small>}
      </div>
      {kind === 'approve' && (
        <>
          <label className="check-line full">
            <input type="checkbox" checked={edit} onChange={(e) => change(e.target.checked)} />
            Edit approved arguments
          </label>
          <Field wide label="Arguments" hint="Use a JSON object. Keep all credentials in the host.">
            <textarea
              className="mono"
              spellCheck={false}
              maxLength={8192}
              rows={6}
              name="arguments"
              required
              readOnly={!edit}
              key={String(edit)}
              defaultValue={JSON.stringify(r.arguments, null, 2)}
            />
          </Field>
        </>
      )}
      {kind === 'resolve' && (
        <>
          <Field wide label="Provider outcome">
            <select required value={outcome} onChange={(e) => set(e.target.value)}>
              <option value="">Choose a confirmed outcome</option>
              <option value="confirmed">Effect confirmed</option>
              <option value="no_effect">Confirmed no effect</option>
            </select>
          </Field>
          {outcome === 'confirmed' && (
            <Field wide label="Provider receipt">
              <input required name="effect" maxLength={256} />
            </Field>
          )}
        </>
      )}
      <Field
        wide
        label={kind === 'resolve' ? 'Evidence' : 'Decision note'}
        hint="Omit credentials and personal details."
      >
        <textarea name="reason" required maxLength={1200} rows={3} />
      </Field>
    </ModalForm>
  )
}
