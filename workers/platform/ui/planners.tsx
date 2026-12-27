import { editorText } from './source-text'
import { Dictation } from './voice'
import { useState, useRef } from 'react'
import { ChevronDown, ChevronRight, X as XIcon, LockKeyhole, Plus } from 'lucide-react'
import { api, useApp, useNow, useRead } from './use'
import { checkEffectProof } from '../shared/attest'
import { explain } from './client'
import { managed, number, short, type Project, type Row } from './types'
import { Button, Field, IconButton, Load, ModalForm, Segments } from './parts'
import {
  amount,
  CasesInput,
  LinkPicker,
  NumberField,
  ProjectField,
  SourceField,
  SuiteChooser,
  jsonValue,
  parseOutput,
  useProjectChoice,
  useSubmit,
  val,
} from './forms'

export function EditProject({ p }: { p?: Project }) {
  const { ws, go } = useApp()
  const [status, set] = useState(p?.status || 'active')
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title={p ? 'Edit project' : 'New project'}
      action={p ? 'Save changes' : 'Create project'}
      submit={async (f) => {
        const body = {
          name: val(f, 'name'),
          goal: val(f, 'goal'),
          source: val(f, 'source'),
          maxActive: amount(f, 'max'),
          budgetCents: amount(f, 'budget'),
        }
        if (
          p &&
          (p.goal !== body.goal || (p.source || undefined) !== body.source) &&
          !confirm(
            'Changing the goal or source reopens existing work and its dependents. Save this revision?',
          )
        )
          return
        if (
          p &&
          p.status === 'active' &&
          status !== 'active' &&
          !confirm('This ends active sessions and returns unfinished tasks to the queue. Continue?')
        )
          return
        const result = p
          ? await send('project.edit', {
              ...body,
              source: body.source || null,
              id: p.id,
              expected: p.version,
              status,
            })
          : await send('project.create', body)
        done(p ? 'Project updated' : 'Project created')
        go('project', result.id, { project: result.id })
      }}
    >
      <Field wide label="Name">
        <input
          autoComplete="off"
          placeholder="Project name"
          name="name"
          required
          maxLength={180}
          defaultValue={p?.name}
        />
      </Field>
      <Field wide label="Goal" hint="Describe the outcome the team should deliver.">
        <textarea name="goal" rows={4} defaultValue={p?.goal} maxLength={4000} required />
      </Field>
      {p && (
        <Field wide label="Status">
          <select value={status} onChange={(e) => set(e.target.value as Project['status'])}>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="archived">Archived</option>
          </select>
        </Field>
      )}
      <NumberField
        label="Concurrent sessions"
        name="max"
        min={1}
        max={5000}
        initial={p?.max_active ?? Math.min(16, ws.policy.maxActive)}
        hint={'Workspace limit of ' + number(ws.policy.maxActive)}
      />
      <NumberField
        label="Project budget (US cents)"
        name="budget"
        initial={p?.budget ?? 0}
        hint="0 leaves the project uncapped."
      />
      <SourceField value={p?.source || ''} />
    </ModalForm>
  )
}
export function NoteDialog({
  note,
  share = false,
  projectId,
}: {
  note?: Row
  share?: boolean
  projectId?: string
}) {
  const { go, ws } = useApp()
  const body = useRef<HTMLTextAreaElement>(null)
  const [dictating, lock] = useState(false)
  const canDictate = !share && !note?.filename && ws.policy.voiceMinutes > 0
  const { send, done } = useSubmit()
  const edit = !!note?.id && !share
  const [project, select] = useProjectChoice(
    note?.privateOnly ? '' : edit ? note?.project || '' : projectId,
    !share,
  )
  const subtitle = share
    ? 'Choose exactly what the project can read. The original stays in its current audience.'
    : edit
      ? note?.filename
        ? note.filename + ' · This creates a revision in every linked folder.'
        : 'Saving creates a new revision. The audience stays the same.'
      : 'Private notes are visible only to you. A project note is available to its members and authorized agents.'
  return (
    <ModalForm
      wide
      title={
        share ? 'Share an excerpt' : edit ? (note?.filename ? 'Edit source' : 'Edit note') : 'New note'
      }
      action={share ? 'Share excerpt' : edit ? 'Save revision' : 'Create note'}
      disabled={canDictate && dictating}
      description={subtitle}
      submit={async (f) => {
        const data = {
          expected: edit ? note!.version : 0,
          id: edit ? note!.id : undefined,
          project: project || undefined,
          title: val(f, 'title'),
          body: edit && note?.filename ? editorText(f.get('body'), note.body) : val(f, 'body'),
          source: val(f, 'source'),
        }
        if (
          edit &&
          note?.project &&
          (note.title !== data.title ||
            note.body !== data.body ||
            (note.source || undefined) !== data.source) &&
          !confirm('A new revision reopens work that uses this note, including dependent tasks. Save it?')
        )
          return
        const result = await send('note.save', data)
        done(
          result.unchanged ? 'Note unchanged' : share ? 'Excerpt shared' : 'Note saved',
          result.affected ? number(result.affected) + ' tasks reopened' : undefined,
        )
        go('note', result.id, { project: project || '' })
      }}
    >
      <Field wide label="Title">
        <input
          name="title"
          maxLength={180}
          required
          defaultValue={edit || !share ? note?.title : undefined}
          placeholder="Note title"
        />
      </Field>
      <ProjectField
        label="Audience"
        value={project}
        locked={edit || !!note?.privateOnly}
        change={select}
        optional={!share}
      />
      {share && (
        <details className="full unfold">
          <summary>Show original for reference</summary>
          <p className="prose">{note?.body}</p>
        </details>
      )}
      <Field
        wide
        label={share ? 'Excerpt' : 'Content'}
        hint={project ? 'Available to the selected project.' : 'Private to your account in this workspace.'}
      >
        <textarea
          name="body"
          ref={body}
          className={note?.filename ? 'mono' : undefined}
          spellCheck={!note?.filename}
          rows={dictating ? 4 : 10}
          maxLength={50000}
          defaultValue={edit ? note?.body : note?.selectedText}
          placeholder={share ? 'Paste only the excerpt you want to share' : 'Write or paste context'}
          required
        />
      </Field>
      {canDictate && <Dictation key={ws.actor.org + '-' + ws.policyVersion} field={body} lock={lock} />}
      <SourceField value={edit ? note?.source : ''} />
    </ModalForm>
  )
}
function localDate(ms: number) {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const issueValues = (f: FormData) => {
  const time = val(f, 'due')
  return {
    title: val(f, 'title'),
    brief: val(f, 'brief') || '',
    acceptance: val(f, 'acceptance'),
    skill: val(f, 'skill'),
    priority: amount(f, 'priority'),
    deadline: time ? new Date(time).getTime() : null,
    suite: val(f, 'suite'),
    review: val(f, 'review') !== 'auto',
    reproduce: f.has('reproduce'),
    resources: String(f.get('resources') ?? '')
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean),
    source: val(f, 'source'),
    tokens: amount(f, 'tokens'),
    cents: amount(f, 'cents'),
    attempts: amount(f, 'attempts'),
  }
}
export function TaskForm({ data = {} }: { data?: Row }) {
  const { ws, go } = useApp()
  const t = data.task
  const [project, select] = useProjectChoice(t?.project || data.project)
  const { send, done } = useSubmit()
  const [standard, setStandard] = useState(t ? t.suite || '' : data.suite || '')
  const role = managed(
    ws.projects.find((p) => p.id === project),
    ws.actor,
  )
  const govern = ws.policy.humanReview
  const [review, setReview] = useState(t && !t.needs_review ? 'auto' : 'review')
  const [advanced, show] = useState(false)
  return (
    <ModalForm
      title={t ? 'Revise task' : 'New task'}
      wide
      action={t ? 'Save revision' : 'Create task'}
      disabled={!project}
      description={
        t
          ? 'Changing requirements ends the current session and reopens dependent work. Existing verification records are retained.'
          : undefined
      }
      submit={async (f) => {
        const base = issueValues(f)
        if (t) {
          const response = await send('work.revise', {
            id: t.id,
            expected: t.version,
            action: 'revise',
            reason: val(f, 'reason'),
            changes: base,
          })
          done(
            'Task revised',
            response.affected ? number(response.affected) + ' dependent tasks reopened' : undefined,
          )
        } else {
          const tasks = [{ ...base, requires: f.getAll('requires'), notes: f.getAll('notes') }]
          const result = await send('work.plan', { project, tasks })
          done('Task created')
          go('task', result.tasks[0].id, { project })
        }
      }}
    >
      <Field wide label="Title">
        <input
          name="title"
          maxLength={180}
          required
          defaultValue={t?.title}
          placeholder="What needs to be done?"
        />
      </Field>
      <ProjectField
        value={project}
        change={(id) => {
          select(id)
          setStandard('')
          setReview('review')
        }}
        locked={!!t}
      />
      <Field wide label="Brief (optional)">
        <textarea
          name="brief"
          rows={3}
          defaultValue={t?.brief}
          placeholder="Relevant context, constraints and non-goals"
          maxLength={4000}
        />
      </Field>
      <Field wide label="Acceptance criteria">
        <textarea
          name="acceptance"
          defaultValue={t?.acceptance}
          rows={3}
          placeholder="What will the reviewer need to see?"
          maxLength={4000}
          required
        />
      </Field>
      <Field label="Priority">
        <select name="priority" defaultValue={t?.priority ?? 2}>
          {['None', 'Low', 'Normal', 'High', 'Urgent'].map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Due date (local time)">
        <input name="due" type="datetime-local" defaultValue={t?.deadline ? localDate(t.deadline) : ''} />
      </Field>
      {project && (
        <SuiteChooser
          key={project}
          project={project}
          slug={standard}
          retain={!!t?.suite}
          change={(v) => {
            setStandard(v)
            if (!v) setReview('review')
          }}
        />
      )}
      {standard && role && !govern ? (
        <Field wide label="Acceptance">
          <select name="review" value={review} onChange={(e) => setReview(e.target.value)}>
            <option value="review">Passing checks and independent review</option>
            <option value="auto">Accept automatically after passing all gates</option>
          </select>
        </Field>
      ) : (
        <div className="full inline muted">
          <LockKeyhole size={14} /> Independent review required{govern ? ' by workspace policy' : ''}.
        </div>
      )}
      {ws.policy.reproduction || (!role && t) ? (
        <div className="full inline muted">
          <LockKeyhole size={14} />
          {ws.policy.reproduction || t?.reproduce
            ? 'Independent reproduction required.'
            : 'Reproduction controlled by project owner.'}
          {!!t?.reproduce && <input type="hidden" name="reproduce" value="true" />}
        </div>
      ) : (
        <div className="full flex-column">
          <label className="check-line">
            <input type="checkbox" name="reproduce" defaultChecked={!!t?.reproduce} />
            Require independent reproduction
          </label>
          <small>
            A second runner must match the exact JSON without seeing the submission. Use a witness grant
            with a different sponsor.
          </small>
        </div>
      )}
      {project && !t && (
        <div className="full flex-column link-pickers" key={project}>
          <LinkPicker project={project} kind="work" initial={data.requires} />
          <LinkPicker project={project} kind="notes" initial={data.notes} />
        </div>
      )}
      <div className="full">
        <Button
          variant="ghost"
          small
          icon={advanced ? ChevronDown : ChevronRight}
          onClick={() => show(!advanced)}
          aria-expanded={advanced}
        >
          Skill, resources and cost
        </Button>
      </div>
      <div className="full modal-grid" hidden={!advanced} onInvalidCapture={() => show(true)}>
        <Field label="Required skill (optional)" hint="Lowercase letters, digits, dashes or underscores.">
          <input
            name="skill"
            maxLength={64}
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={t?.skill || ''}
            pattern="[a-z0-9][a-z0-9_\-]{0,63}"
            placeholder="Any worker"
          />
        </Field>
        <NumberField
          label="Maximum attempts"
          name="attempts"
          min={1}
          max={25}
          initial={t?.max_attempts ?? 3}
        />
        <NumberField
          label="Tokens per attempt"
          name="tokens"
          min={1}
          max={10000000}
          initial={t?.tokens ?? 12000}
        />
        <NumberField label="US cents per attempt" name="cents" initial={t?.cents ?? 100} />
        <Field
          wide
          label="Exclusive resources"
          hint="Up to 12 exact names, separated by commas. Only one active task per project can hold each name. This does not lock files outside Poggle."
        >
          <input
            name="resources"
            maxLength={1932}
            readOnly={!!t && !role}
            defaultValue={t?.resources?.join(', ') || ''}
            placeholder="repo:checkout/src/cart.ts, staging:checkout"
          />
        </Field>
        <SourceField value={t?.source} />
      </div>
      {t && (
        <Field wide label="Reason for revision">
          <textarea name="reason" maxLength={4000} required />
        </Field>
      )}
    </ModalForm>
  )
}
export function RevisionDialog({ task: t, action }: { task: Row; action: string }) {
  const stop = action === 'cancel'
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title={stop ? 'Cancel task' : 'Reopen task'}
      action={stop ? 'Cancel task' : 'Reopen task'}
      danger={stop}
      description={
        t.reader
          ? 'Retry the approved question on the same source revisions. This reserves another 8,192 tokens and $0.01.'
          : 'This ends the current session, clears the active decision and reopens downstream tasks. History is retained.'
      }
      submit={async (f) => {
        const result = await send('work.revise', {
          id: t.id,
          expected: t.version,
          action,
          ...(t.reader && val(f, 'approveReading') ? { approveReading: true } : {}),
          reason: val(f, 'reason'),
        })
        done(
          stop ? 'Task cancelled' : 'Task reopened',
          result.affected ? number(result.affected) + ' dependent tasks reopened' : undefined,
          'undo',
        )
      }}
    >
      <b className="full">{t.title}</b>
      {t.reader && (
        <>
          <p className="full">{t.reader.rule.question}</p>
          <label className="full check-line">
            <input name="approveReading" required type="checkbox" />I approve one more call to Cloudflare
            Workers AI using these sources.
          </label>
        </>
      )}
      <Field wide label="Reason">
        <textarea name="reason" rows={3} required maxLength={4000} />
      </Field>
    </ModalForm>
  )
}
export function StepDialog({ task: t, action }: { task: Row; action: string }) {
  const session = t.sessions.find((s: Row) => s.id === t.session)
  const { send, done } = useSubmit()
  const submit = action === 'submit'
  const label = (
    {
      checkpoint: 'Save checkpoint',
      handoff: 'Hand off task',
      block: 'Report blocker',
      submit: 'Submit output',
    } as Row
  )[action]
  return (
    <ModalForm
      wide={submit}
      title={label}
      action={label}
      description={
        submit
          ? 'The submitted output and requirements will be retained for independent review. Remove credentials and private data.'
          : action === 'checkpoint'
            ? 'Save progress and extend this assignment.'
            : 'Saving ends this session and makes your checkpoint available to the next worker.'
      }
      submit={async (f) => {
        const rows = submit && t.suite ? collectObservations(f) : undefined
        const result = await send('work.step', {
          task: t.id,
          session: t.session,
          action,
          usage: { tokens: amount(f, 'tokens'), cents: amount(f, 'cents') },
          progress: val(f, 'progress'),
          next: val(f, 'next'),
          artifact: submit ? parseOutput(f) : undefined,
          observations: rows,
        })
        if (result.state === 'blocked' && submit)
          done(
            'Verification ' + (result.verdict === 'hold' ? 'on hold' : 'failed'),
            result.reasons?.join(' '),
            'error',
          )
        else
          done(
            submit
              ? result.state === 'accepted'
                ? 'Task accepted'
                : 'Ready for review'
              : action === 'checkpoint'
                ? 'Checkpoint saved'
                : action === 'block'
                  ? 'Blocker reported'
                  : 'Task handed off',
            undefined,
            submit ? 'task-complete' : 'send',
          )
      }}
    >
      <b className="full">{t.title}</b>
      <Field wide label={submit ? 'Summary of work' : 'Progress'}>
        <textarea
          required
          rows={3}
          name="progress"
          maxLength={4000}
          placeholder="What changed? Include supporting evidence."
        />
      </Field>
      {submit ? (
        t.suite ? (
          <TaskEffects t={t} />
        ) : (
          <CasesInput />
        )
      ) : (
        <Field wide label={action === 'block' ? 'What is blocking this?' : 'Next step'}>
          <textarea
            required
            rows={3}
            name="next"
            maxLength={4000}
            placeholder="What should the next worker do?"
          />
        </Field>
      )}
      <div className="full">
        <b>Session usage</b>
        <p className="muted">Enter totals for this session, including previous checkpoints.</p>
      </div>
      <NumberField
        label="Tokens"
        name="tokens"
        min={session.tokens}
        max={t.tokens}
        initial={session.tokens}
        hint={'Maximum ' + number(t.tokens)}
      />
      <NumberField
        label="US cents"
        name="cents"
        min={session.cents}
        max={t.cents}
        initial={session.cents}
        hint={'Maximum ' + number(t.cents)}
      />
    </ModalForm>
  )
}
export function DecisionDialog({ task: t, decision }: { task: Row; decision: string }) {
  const { send, done } = useSubmit()
  const { ws } = useApp()
  const accept = decision === 'accept'
  const label = accept ? 'Accept work' : 'Request changes'
  return (
    <ModalForm
      title={label}
      action={label}
      description={
        'Decide on revision ' +
        t.version +
        ' and verification ' +
        short(t.result) +
        '. If the requirements or evidence change, you will need to review again.'
      }
      submit={async (f) => {
        let confirmedSelection: string | undefined
        if (accept && t.reader) {
          const [{ checkReading }, { replayReader, confirmed }] = await Promise.all([
            import('../shared/replay'),
            import('./processor'),
          ])
          const host = await replayReader(t.project, ws.actor.org)
          try {
            const inspection = await checkReading(
              host,
              t.result,
              { task: t.id, digest: t.reader.summary.workflow, requireAccepted: false },
              confirmed,
            )
            confirmedSelection = inspection.outputDigest
          } catch {
            throw Error(
              'The current citations could not be verified. Refresh the submission before deciding.',
            )
          }
        }
        const r = await send('work.review', {
          ...(confirmedSelection ? { confirmedSelection } : {}),
          task: t.id,
          expected: t.version,
          run: t.result,
          decision,
          reason: val(f, 'reason'),
        })
        done(
          accept ? 'Work accepted' : 'Changes requested',
          r.state === 'blocked' ? 'Attempt limit reached. Reopen the task before retrying.' : undefined,
          accept ? 'task-complete' : 'undo',
        )
      }}
    >
      <b className="full">{t.title}</b>
      <Field
        wide
        label={accept ? 'Why does this meet the criteria?' : 'What should the next worker change?'}
      >
        <textarea name="reason" rows={5} required maxLength={4000} />
      </Field>
      <label className="check-line full">
        <input type="checkbox" required />
        {accept && t.reader
          ? 'I checked the sources in context. The selected lines answer the question and meet the acceptance criteria.'
          : 'I reviewed the submitted output and acceptance criteria.'}
      </label>
    </ModalForm>
  )
}

type Line = {
  ref: string
  title: string
  acceptance: string
  requires: string[]
  skill?: string
  resources?: string[]
  reproduce?: boolean
  review?: boolean
  tokens?: number
  cents?: number
  suite?: string
}
function cleaned(rows: Line[]) {
  return rows.map((row) => ({
    ...row,
    skill: row.skill?.trim() || undefined,
    resources: row.resources?.map((x) => x.trim()).filter(Boolean),
  }))
}
function makeLine(index: number): Line {
  return { ref: 'step' + index, title: '', acceptance: '', requires: [] }
}
export function BatchDialog({ data = {} }: { data?: Row }) {
  const { go, ws } = useApp()
  const { done, send } = useSubmit()
  const [project, select] = useProjectChoice(data.project)
  const isManager = managed(
    ws.projects.find((p) => p.id === project),
    ws.actor,
  )
  const [lines, set] = useState<Line[]>([makeLine(1), makeLine(2)])
  const [mode, switchMode] = useState('rows')
  const [raw, write] = useState('')
  const [standard, setStandard] = useState('')
  const [sequence, next] = useState(3)
  const [error, setError] = useState('')
  const change = (i: number, patch: Partial<Line>) =>
    set((rows) => rows.map((row, j) => (i === j ? { ...row, ...patch } : row)))
  const toggle = (mode: string) => {
    if (mode === 'json') {
      write(JSON.stringify(cleaned(lines), null, 2))
    } else {
      try {
        const tasks = jsonValue(raw, 'the task plan')
        if (
          !Array.isArray(tasks) ||
          tasks.length < 1 ||
          tasks.length > 100 ||
          tasks.some(
            (t: any) =>
              !t ||
              typeof t !== 'object' ||
              Array.isArray(t) ||
              (t.requires !== undefined &&
                (!Array.isArray(t.requires) || t.requires.some((x: unknown) => typeof x !== 'string'))) ||
              (t.resources !== undefined &&
                (!Array.isArray(t.resources) || t.resources.some((x: unknown) => typeof x !== 'string'))) ||
              (t.skill !== undefined && typeof t.skill !== 'string') ||
              (t.reproduce !== undefined && typeof t.reproduce !== 'boolean') ||
              (t.review !== undefined && typeof t.review !== 'boolean') ||
              (t.ref && typeof t.ref !== 'string') ||
              typeof t.title !== 'string' ||
              typeof t.acceptance !== 'string',
          )
        )
          throw new Error()
        const refs = new Set(tasks.map((t) => t.ref).filter(Boolean))
        let n = sequence
        const unique = () => {
          while (refs.has('step' + n)) n++
          return 'step' + n++
        }
        set(tasks.map((t) => ({ ...t, ref: t.ref || unique(), requires: t.requires || [] })))
        next(n)
      } catch {
        setError('Use an array of 1–100 tasks with a title and acceptance criteria.')
        return
      }
    }
    setError('')
    switchMode(mode)
  }
  const remove = (line: Line) =>
    set((r) =>
      r
        .filter((x) => x !== line)
        .map((x) => ({ ...x, requires: x.requires.filter((id) => id !== line.ref) })),
    )
  return (
    <ModalForm
      title="Plan tasks"
      wide
      description="Create up to 100 tasks together. Each prerequisite must point to earlier work in the plan or an existing task ID."
      action="Create plan"
      disabled={!project}
      submit={async () => {
        const input: Row[] = mode === 'json' ? jsonValue(raw, 'the task plan') : cleaned(lines)
        if (!Array.isArray(input) || !input.length || input.length > 100)
          throw new Error('Enter between 1 and 100 tasks.')
        const tasks = input.map((t) => ({ ...t, suite: t.suite || standard || undefined }))
        const result = await send('work.plan', { project, tasks })
        done(
          number(result.tasks.length) + ' tasks created',
          'Open any task to see its prerequisites.',
          'wizard-complete',
        )
        go('graph', undefined, { project })
      }}
    >
      <ProjectField
        value={project}
        change={(id) => {
          select(id)
          setStandard('')
        }}
      />
      {project && <SuiteChooser project={project} key={project} slug={standard} change={setStandard} />}
      <div className="full flex between">
        <b>Plan</b>
        <Segments
          label="Plan format"
          value={mode}
          options={[
            ['rows', 'Tasks'],
            ['json', 'JSON'],
          ]}
          change={toggle}
        />
      </div>
      {error && (
        <p role="alert" className="error full">
          {error}
        </p>
      )}
      {mode === 'json' ? (
        <Field
          wide
          label="Task array"
          hint="Use ref and requires for dependencies. Individual tasks can add a brief, suite, notes, resources, skill, review, reproduce, priority, deadline, source or attempt limits."
        >
          <textarea
            aria-label="Task array"
            spellCheck={false}
            value={raw}
            className="mono"
            onChange={(e) => write(e.target.value)}
            rows={14}
            required
          />
        </Field>
      ) : (
        <>
          {lines.map((row, i) => (
            <div key={row.ref + '_' + i} className="plan-row full">
              <div className="plan-num">
                <code>{row.ref}</code>
                <IconButton
                  label={'Remove task ' + (i + 1)}
                  icon={XIcon}
                  size={14}
                  disabled={lines.length === 1}
                  onClick={() => remove(row)}
                />
              </div>
              <div className="flex-column grow">
                <input
                  aria-label={'Task ' + (i + 1) + ' title'}
                  required
                  placeholder="Task title"
                  maxLength={180}
                  value={row.title}
                  onChange={(e) => change(i, { title: e.target.value })}
                />
                <input
                  aria-label={'Task ' + (i + 1) + ' acceptance'}
                  required
                  placeholder="Acceptance criteria"
                  maxLength={4000}
                  value={row.acceptance}
                  onChange={(e) => change(i, { acceptance: e.target.value })}
                />
                <details className="unfold plan-options">
                  <summary>
                    Assignment and checks{row.skill ? ' · ' + row.skill : ''}
                    {row.resources?.some(Boolean)
                      ? ' · ' + row.resources.filter(Boolean).length + ' reserved'
                      : ''}
                    {row.reproduce ? ' · Witness' : ''}
                    {row.review === false ? ' · Automatic' : ''}
                  </summary>
                  <div className="flex-column">
                    <Field label="Required skill">
                      <input
                        aria-label={'Task ' + (i + 1) + ' skill'}
                        value={row.skill ?? ''}
                        onChange={(e) => change(i, { skill: e.target.value })}
                        pattern="[a-z0-9][a-z0-9_\-]{0,63}"
                        placeholder="Any worker"
                        spellCheck={false}
                      />
                    </Field>
                    <Field
                      label="Exclusive resources"
                      hint="Use the same name on tasks that must run separately. Separate names with commas."
                    >
                      <input
                        aria-label={'Task ' + (i + 1) + ' resources'}
                        value={row.resources?.join(',') ?? ''}
                        onChange={(e) => change(i, { resources: e.target.value.split(',') })}
                        maxLength={1932}
                        placeholder="repo:checkout, staging:payments"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </Field>
                    <label className="flex">
                      <input
                        type="checkbox"
                        checked={ws.policy.reproduction || !!row.reproduce}
                        disabled={ws.policy.reproduction}
                        onChange={(e) => change(i, { reproduce: e.target.checked })}
                      />
                      Require independent reproduction
                    </label>
                    {isManager && (standard || row.suite) && !ws.policy.humanReview && (
                      <label className="flex">
                        <input
                          type="checkbox"
                          checked={row.review !== false}
                          onChange={(e) => change(i, { review: e.target.checked })}
                        />
                        Require independent review after checks pass
                      </label>
                    )}
                  </div>
                </details>
                {(i > 0 || row.requires.length > 0) && (
                  <div className="flex wrap plan-links">
                    <small>Requires</small>
                    {lines.slice(0, i).map((previous) => (
                      <Button
                        key={previous.ref}
                        small
                        title={previous.title}
                        aria-pressed={row.requires.includes(previous.ref)}
                        onClick={() =>
                          change(i, {
                            requires: row.requires.includes(previous.ref)
                              ? row.requires.filter((x) => x !== previous.ref)
                              : [...row.requires, previous.ref],
                          })
                        }
                      >
                        {previous.ref}
                      </Button>
                    ))}
                    {row.requires
                      .filter((x) => !lines.slice(0, i).some((p) => p.ref === x))
                      .map((x) => (
                        <Button
                          key={x}
                          small
                          aria-pressed="true"
                          onClick={() => change(i, { requires: row.requires.filter((id) => id !== x) })}
                        >
                          {short(String(x))}
                        </Button>
                      ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div className="full">
            <Button
              small
              icon={Plus}
              onClick={() => {
                set((r) => [...r, makeLine(sequence)])
                next((n) => n + 1)
              }}
              disabled={lines.length >= 100}
            >
              Add task
            </Button>
          </div>
        </>
      )}
    </ModalForm>
  )
}

// Keep readback IDs outside the artifact, so an independent worker can
// reproduce the same bytes without obtaining a producer's private lease.
function collectObservations(f: FormData) {
  const names = f.getAll('observation-case').map(String)
  if (!f.has('standard-loaded')) throw Error('Wait for the assigned standard before submitting.')
  if (!names.length) return
  return Object.fromEntries(
    names.map((name) => {
      const ref = val(f, 'observation-' + name)
      if (!ref) throw Error('Check the source for ' + name + ' before submitting.')
      return [name, ref]
    }),
  )
}
function TaskEffects({ t }: { t: Row }) {
  const standard = useRead('suite', { slug: t.suite, project: t.project }, false)
  return (
    <Load data={standard}>
      {(s) => {
        const tests = s.definition.cases.filter((c: Row) => c.grader.kind === 'effect_evidence')
        return (
          <>
            <CasesInput one={s.definition.cases.some((c: Row) => c.grader.kind === 'agent_core')} />
            <input type="hidden" name="standard-loaded" value={s.digest} />
            {tests.map((c: Row) => (
              <TaskCheck key={c.key} t={t} name={c.key} pin={c.grader.expected} />
            ))}
          </>
        )
      }}
    </Load>
  )
}
function TaskCheck({ t, name, pin }: { t: Row; name: string; pin: Row }) {
  const { ws } = useApp()
  const data = useRead('effect', { id: pin.id, limit: 1 }, false)
  const [result, set] = useState<Row>(),
    [error, warn] = useState(''),
    [busy, pending] = useState(false)
  const key = useRef<string>(''),
    now = useNow()
  async function confirm() {
    pending(true)
    warn('')
    set(undefined)
    try {
      if (!key.current) key.current = crypto.randomUUID()
      const check = await api.write(
        'effect.check',
        { id: pin.id, digest: pin.digest, session: t.session },
        key.current,
      )
      const [receipt, keys] = await Promise.all([
        api.read('effect.proof', { id: check.id }),
        api.read('proof.key'),
      ])
      const status = await checkEffectProof(receipt, keys.keys, {
        org: ws.actor.org,
        project: t.project,
        rule: pin.id,
        id: check.id,
        digest: pin.digest,
        session: t.session,
      })
      key.current = ''
      if (!status.current)
        throw Error(
          status.result === 'refuted'
            ? 'The source disagrees. Resolve the difference before submitting.'
            : 'The source could not confirm this effect. Check again later.',
        )
      set(status)
    } catch (e) {
      warn(explain(e))
    } finally {
      pending(false)
    }
  }
  const valid = result?.current && result.expires > now
  return (
    <div className="full task-effect">
      <input type="hidden" name="observation-case" value={name} />
      {valid && <input type="hidden" name={'observation-' + name} value={result!.id} />}
      <Load data={data}>
        {(r) => (
          <>
            <div className="flex between wrap">
              <b>{r.name}</b>
              <Button
                small
                disabled={busy || r.state !== 'active' || r.digest !== pin.digest}
                onClick={confirm}
              >
                {busy ? 'Checking…' : valid ? 'Check again' : 'Check ' + name}
              </Button>
            </div>
            <code className="read-target">
              {r.condition.urn || r.condition.target}
              {r.condition.field ? ' · ' + r.condition.field + ' = ' + r.condition.value : ''}
            </code>
            <small>
              {r.state !== 'active' || r.digest !== pin.digest
                ? 'This condition is no longer available.'
                : valid
                  ? 'Verified for this assignment.'
                  : result
                    ? 'Observation expired. Check again.'
                    : 'Required source check. Each new check counts toward the daily limit.'}
            </small>
          </>
        )}
      </Load>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
