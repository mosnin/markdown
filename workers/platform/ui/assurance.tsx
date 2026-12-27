import { useState } from 'react'
import { RubricEditor, newRubric } from './rubric-editor'
import { Plus, Trash2 } from 'lucide-react'
import { sourceNames } from '../shared/rubric'
import { api, useApp, useRead, useRemote } from './use'
import { admins, managed, number, uniqueKey, type Row } from './types'
import {
  Button,
  Copy,
  Empty,
  Field,
  Identifier,
  IconButton,
  Load,
  ModalForm,
  ModalFrame,
  Segments,
  When,
} from './parts'
import {
  amount,
  CasesInput,
  ProjectField,
  SourceField,
  SuiteChooser,
  jsonValue,
  parseOutput,
  useProjectChoice,
  useSubmit,
  val,
} from './forms'
import { ClientError } from './client'

type Test = {
  id: string
  key: string
  must: boolean
  kind: string
  value: string
  extra: string
  modifier: boolean
}
function testCase(c?: Row): Test {
  const g = c?.grader || { kind: 'equals', expected: '' }
  const type = g.kind === 'equals' && typeof g.expected !== 'string' ? 'json' : g.kind
  return {
    id: uniqueKey(),
    key: c?.key || '',
    kind: type,
    must: c?.must ?? true,
    value:
      g.kind === 'agent_core'
        ? JSON.stringify(g.rubric, null, 2)
        : g.kind === 'regex'
          ? g.pattern
          : type === 'json' || type === 'client_evidence' || type === 'effect_evidence'
            ? JSON.stringify(g.expected, null, 2)
            : g.kind === 'json_schema'
              ? JSON.stringify(g.schema, null, 2)
              : g.kind === 'model'
                ? g.rubric
                : String(g.expected ?? ''),
    modifier: !!(g.ignoreCase || g.relative),
    extra: g.flags || String(g.tolerance ?? ''),
  }
}
function serialize(c: Test) {
  const { kind, value, extra, modifier } = c
  const grader =
    kind === 'agent_core'
      ? { kind, rubric: jsonValue(value, c.key) }
      : kind === 'numeric'
        ? { kind, expected: Number(value), tolerance: Number(extra || 0), relative: modifier }
        : kind === 'regex'
          ? { kind, pattern: value, flags: extra || undefined }
          : kind === 'json_schema'
            ? { kind, schema: jsonValue(value, c.key) }
            : kind === 'json' || kind === 'client_evidence' || kind === 'effect_evidence'
              ? { kind: kind === 'json' ? 'equals' : kind, expected: jsonValue(value, c.key) }
              : kind === 'model'
                ? { kind, rubric: value }
                : { kind, expected: value, ignoreCase: modifier }
  return { key: c.key, must: c.must, grader }
}
const kinds = [
  ['equals', 'Exact text'],
  ['json', 'Exact JSON'],
  ['contains', 'Contains text'],
  ['numeric', 'Numeric tolerance'],
  ['regex', 'Regular expression'],
  ['json_schema', 'JSON Schema'],
  ['client_evidence', 'UI, API and MCP records'],
  ['effect_evidence', 'Approved effect check'],
  ['agent_core', 'Evidence rubric'],
  ['model', 'Model rubric (hold)'],
]
export function SuiteDialog({ data }: { data: Row }) {
  const { go } = useApp()
  const { send, done } = useSubmit()
  const suite = data.suite
  const [project, set] = useProjectChoice(suite?.project || data.project, false, true)
  const [cases, modify] = useState<Test[]>(() =>
    suite
      ? suite.definition.cases.map(testCase)
      : [
          testCase(
            data.pin
              ? { key: 'effect', grader: { kind: 'effect_evidence', expected: data.pin } }
              : undefined,
          ),
        ],
  )
  const change = (c: Test, update: Partial<Test>) =>
    modify((rows) => rows.map((row) => (row === c ? { ...row, ...update } : row)))
  return (
    <ModalForm
      wide
      title={suite ? 'Publish a revision' : 'New standard'}
      description={
        suite
          ? 'A new version reopens all work using this standard and its dependent tasks. Older results keep their original tests.'
          : 'All required tests must pass. Optional tests still count toward the overall passing score.'
      }
      action={suite ? 'Publish revision' : 'Publish standard'}
      disabled={!project || cases.some((c) => c.kind === 'agent_core' && !c.value)}
      submit={async (f) => {
        if (suite && !confirm('Publish this revision and reopen work that depends on it?')) return
        const result = await send('suite.publish', {
          project,
          name: val(f, 'name'),
          slug: suite?.slug || val(f, 'slug'),
          expected: suite?.version || 0,
          threshold: amount(f, 'threshold') / 100,
          baseline: val(f, 'baseline') ? amount(f, 'baseline') / 100 : null,
          cases: cases.map(serialize),
        })
        done(
          'Standard published',
          result.reopened ? number(result.reopened) + ' tasks reopened' : undefined,
        )
        go('suite', result.slug, { project })
      }}
    >
      <Field label="Name">
        <input
          name="name"
          maxLength={180}
          placeholder="Release checks"
          defaultValue={suite?.name}
          required
        />
      </Field>
      <Field label="Key">
        <input
          name="slug"
          autoCapitalize="none"
          spellCheck={false}
          pattern="[a-z0-9][a-z0-9_\-]{0,63}"
          title="Lowercase letters, digits, underscores and dashes"
          maxLength={64}
          readOnly={!!suite}
          defaultValue={suite?.slug}
          required
          placeholder="release"
        />
      </Field>
      <ProjectField manage locked={!!suite} value={project} change={set} />
      <Field label="Passing score (%)">
        <input
          name="threshold"
          defaultValue={suite ? suite.definition.threshold * 100 : 100}
          min="1"
          max="100"
          step="any"
          type="number"
          required
        />
      </Field>
      <Field label="Baseline % (optional)" hint="A regression puts the check on hold.">
        <input
          name="baseline"
          defaultValue={suite?.definition.baseline != null ? suite.definition.baseline * 100 : ''}
          min="0"
          max="100"
          step="any"
          type="number"
          placeholder="No baseline"
        />
      </Field>
      {cases.map((c, i) => (
        <div className="test-edit full modal-grid" key={c.id}>
          <div className="full flex between">
            <h3>Test {i + 1}</h3>
            <IconButton
              size={14}
              icon={Trash2}
              disabled={cases.length === 1}
              label={'Remove test ' + (i + 1)}
              onClick={() => modify((items) => items.filter((x) => x !== c))}
            />
          </div>
          <Field label="Test ID">
            <input
              placeholder="status"
              spellCheck={false}
              value={c.key}
              onChange={(e) => change(c, { key: e.target.value })}
              maxLength={100}
              pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,99}"
              required
            />
          </Field>
          <Field label="Check">
            <select
              value={c.kind}
              onChange={(e) =>
                change(c, {
                  kind: e.target.value,
                  value: e.target.value === 'agent_core' ? JSON.stringify(newRubric(), null, 2) : '',
                  key:
                    !c.key && e.target.value === 'agent_core' && !cases.some((r) => r.key === 'evidence')
                      ? 'evidence'
                      : c.key,
                  extra: '',
                  modifier: false,
                  must: ['effect_evidence', 'agent_core'].includes(e.target.value) ? true : c.must,
                })
              }
            >
              {kinds.map(([key, label]) => (
                <option
                  key={key}
                  value={key}
                  disabled={key === 'agent_core' && cases.some((r) => r !== c && r.kind === 'agent_core')}
                >
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {c.kind === 'agent_core' ? (
            <RubricEditor value={c.value} save={(value) => change(c, { value, must: true })} />
          ) : c.kind === 'effect_evidence' ? (
            <EffectChoice
              project={project}
              value={c.value}
              set={(v) => change(c, { value: v, must: true })}
            />
          ) : c.kind === 'numeric' ? (
            <>
              <Field label="Expected number">
                <input
                  type="number"
                  step="any"
                  value={c.value}
                  onChange={(e) => change(c, { value: e.target.value })}
                  required
                />
              </Field>
              <Field label="Tolerance">
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={c.extra}
                  placeholder="0"
                  onChange={(e) => change(c, { extra: e.target.value })}
                />
              </Field>
            </>
          ) : c.kind === 'regex' ? (
            <>
              <Field label="Pattern">
                <input
                  className="mono"
                  value={c.value}
                  onChange={(e) => change(c, { value: e.target.value })}
                  required
                  maxLength={200}
                />
              </Field>
              <Field label="Flags">
                <input
                  value={c.extra}
                  placeholder="imsu"
                  pattern="[imsu]{0,4}"
                  maxLength={4}
                  onChange={(e) => change(c, { extra: e.target.value })}
                />
              </Field>
            </>
          ) : (
            <Field
              wide
              label={
                c.kind === 'client_evidence'
                  ? 'Expected records (JSON array)'
                  : c.kind === 'model'
                    ? 'Rubric'
                    : c.kind === 'json_schema'
                      ? 'Schema'
                      : 'Expected value'
              }
              hint={
                c.kind === 'client_evidence'
                  ? 'Use one to sixteen independent records. Copy the expected records from a submitted result. Supply three observations per operation when checking it.'
                  : c.kind === 'model'
                    ? 'No model judge is configured here. An unevaluated test stays on hold.'
                    : c.kind === 'json_schema'
                      ? 'Use a bounded schema without patterns or references.'
                      : undefined
              }
            >
              <textarea
                className={c.kind.includes('json') || c.kind === 'client_evidence' ? 'mono' : ''}
                value={c.value}
                maxLength={c.kind === 'model' ? 4000 : c.kind === 'contains' ? 2000 : 50000}
                rows={c.kind.includes('json') || c.kind === 'client_evidence' ? 5 : 2}
                onChange={(e) => change(c, { value: e.target.value })}
                required
              />
            </Field>
          )}
          <label className="check-line">
            <input
              type="checkbox"
              checked={c.must}
              disabled={c.kind === 'effect_evidence' || c.kind === 'agent_core'}
              onChange={(e) => change(c, { must: e.target.checked })}
            />
            Required
          </label>
          {['numeric', 'equals', 'contains'].includes(c.kind) && (
            <label className="check-line">
              <input
                type="checkbox"
                checked={c.modifier}
                onChange={(e) => change(c, { modifier: e.target.checked })}
              />
              {c.kind === 'numeric' ? 'Relative tolerance' : 'Ignore case'}
            </label>
          )}
        </div>
      ))}
      <div className="full">
        <Button
          small
          icon={Plus}
          disabled={cases.length === 100}
          onClick={() => modify((c) => [...c, testCase()])}
        >
          Add test
        </Button>
      </div>
    </ModalForm>
  )
}
export function CheckDialog({ data }: { data: Row }) {
  const { go, open, ws } = useApp()
  const { send, done } = useSubmit()
  const [project, select] = useProjectChoice(data.project)
  const [suite, pick] = useState(data.slug || '')
  const record = useRemote<Row | undefined>(
    async () =>
      !suite || !project
        ? undefined
        : data.definition
          ? data
          : api.read('suite', { project, slug: suite, version: data.version }),
    JSON.stringify([project, suite, data.version]),
    false,
  )
  const rubric = record.data?.definition?.cases.find((c: Row) => c.grader.kind === 'agent_core')?.grader
    .rubric
  const needs = rubric ? sourceNames(rubric) : []
  const canPublish = managed(
    ws.projects.find((p) => p.id === project),
    ws.actor,
  )
  return (
    <ModalForm
      title="Check output"
      action="Run verification"
      wide
      disabled={!project || !suite || !record.data || !!needs.length}
      description="Check a product result against a specific standard. Poggle stores the evidence and output digest. The original stays at its source."
      submit={async (f) => {
        const result = await send('verify', {
          project,
          suite,
          version: record.data?.version,
          urn: val(f, 'source'),
          revision: val(f, 'revision'),
          ...parseOutput(f, 'checkOutput'),
        })
        done(
          'Verification recorded',
          undefined,
          result.verdict === 'pass' ? 'task-complete' : 'confirmation',
        )
        go('run', result.run_id, { project })
      }}
    >
      <ProjectField
        value={project}
        change={(id) => {
          select(id)
          pick('')
        }}
        locked={!!data.slug}
      />
      {project &&
        (data.slug ? (
          <Field wide label="Standard">
            <span className="fixed-value">
              {data.name || data.slug} · v{data.version}
            </span>
          </Field>
        ) : (
          <SuiteChooser key={project} project={project} slug={suite} change={pick} required />
        ))}
      {!suite && canPublish && (
        <div className="full">
          <Button icon={Plus} small onClick={() => open('suite', { project })}>
            New standard
          </Button>
        </div>
      )}
      {record.error && (
        <p role="alert" className="full warning">
          {record.error}{' '}
          <Button small onClick={record.reload}>
            Retry
          </Button>
        </p>
      )}
      {needs.length ? (
        <div className="full flex-column">
          <b>Run this standard on a task</b>
          <p>
            The rubric compares one output with pinned inputs. Link the following records on the task before
            claiming it.
          </p>
          <code className="code-block">{needs.join(', ')}</code>
          <small>New tasks follow the latest published version of the standard.</small>
          <div>
            <Button small icon={Plus} onClick={() => open('task', { project, suite })}>
              New task
            </Button>
          </div>
        </div>
      ) : (
        <>
          <SourceField required value={data.source} />
          <Field wide label="Source revision (optional)" hint="If omitted, Poggle uses the output digest.">
            <input name="revision" maxLength={192} placeholder="Commit, version or immutable ID" />
          </Field>
          <CasesInput name="checkOutput" one={!!rubric} />
        </>
      )}
    </ModalForm>
  )
}

export function AccessDialog({ data }: { data: Row }) {
  const { ws, close, go, catalog, play, refresh } = useApp()
  const [project, select] = useProjectChoice(data.project)
  const [kind, set] = useState(data.activation === 'direct' ? 'token' : 'federated')
  const [witness, setWitness] = useState(false)
  const [result, setResult] = useState<Row>()
  const [key] = useState(() => uniqueKey())
  const [uncertain, flag] = useState(false)
  const [saved, ack] = useState(false)
  const federated = kind === 'federated'
  const leave = () => {
    close()
    if (data.activation)
      go(
        'settings',
        'activation',
        {
          path: !federated ? 'direct' : result?.grant?.subject?.startsWith('user:') ? 'user' : 'agent',
          scope: project,
          checked: String(Date.now()),
        },
        true,
      )
    else if (data.receiver) go('settings', 'connections', { scope: project })
    else go('settings', 'access')
  }
  if (!admins(ws.actor))
    return (
      <ModalFrame title="Agent access">
        <Empty
          title="An administrator grants access"
          description="Ask a workspace owner to authorize this identity for one project."
        />
      </ModalFrame>
    )
  if (result) {
    const g = result.grant
    return (
      <ModalFrame
        title="Agent connected"
        close={() => {
          if (
            !result.secret ||
            saved ||
            confirm('This secret is shown only once. Close without copying it?')
          )
            leave()
        }}
      >
        <div className="modal-fields">
          <div className="full">
            <h3>{g.name}</h3>
            <p>
              {catalog(g.project)} · {g.permissions.join(', ')}
            </p>
            <small>
              Expires <When full at={g.expires} />
            </small>
          </div>
          <div className="full flex wrap">
            Grant <Identifier full id={g.id} />
          </div>
          {result.secret ? (
            <div className="full flex-column">
              <b>One-time project token</b>
              {witness && (
                <p>
                  Use <code>witness_read</code> with <code>focus</code> or run{' '}
                  <code>node poggle.mjs witness-focus</code>.
                </p>
              )}
              <p>Save it in your agent’s secret store. This is the only time it can be copied.</p>
              <input
                type="password"
                aria-label="One-time project token"
                autoComplete="new-password"
                value={result.secret}
                readOnly
                onClick={(e) => e.currentTarget.select()}
              />
              <div>
                <Copy label="Copy token" value={result.secret} />
              </div>
              <label className="check-line">
                <input type="checkbox" checked={saved} onChange={(e) => ack(e.target.checked)} />I saved the
                token securely.
              </label>
            </div>
          ) : (
            <div className="full">
              <b>Admetos identity</b>
              <p>
                <code>{g.subject}</code>
              </p>
              <p>
                Use the Admetos workspace gateway after installing Poggle. Accounts exchanges the delegated
                token for a project-scoped session.
              </p>
            </div>
          )}
          {result.secret && (
            <div className="full flex-column">
              <b>Runner settings</b>
              <div className="inline wrap">
                <Copy
                  label="Copy scope variables"
                  value={[
                    'POGGLE_ORG=' + ws.actor.org,
                    'POGGLE_PROJECT=' + g.project,
                    'POGGLE_ACTOR=' + g.actor,
                  ].join('\n')}
                />
                <small>Store POGGLE_TOKEN separately.</small>
              </div>
            </div>
          )}
          <div className="full flex-column">
            <b>{result.secret ? 'MCP endpoint' : 'Product manifest'}</b>
            <div className="inline wrap">
              <Identifier
                full
                id={
                  result.secret
                    ? 'https://admetos.si/mcp/apps/poggle'
                    : 'https://poggle.admetos.si/.well-known/admetos-app.json'
                }
              />
            </div>
          </div>
        </div>
        <div className="dialog-footer">
          <Button variant="primary" disabled={!!result.secret && !saved} onClick={leave}>
            Done
          </Button>
        </div>
      </ModalFrame>
    )
  }
  return (
    <ModalForm
      title="Connect agent"
      action="Grant access"
      disabled={!project || uncertain || !ws.policy.allowAgents}
      description="Authorize one project for a limited time. Agents can never review submissions or manage workspace policy."
      submit={async (f) => {
        const permissions = witness ? ['witness'] : ['read', ...f.getAll('permissions').map(String)]
        if (permissions.includes('invoke') && !permissions.includes('work'))
          throw Error('Allow work to enable approved tool calls.')
        try {
          const issued = await api.grants('create', {
            key,
            project,
            permissions,
            name: val(f, 'name'),
            subject: federated ? val(f, 'subject') : undefined,
            hours: amount(f, 'hours'),
          })
          setResult(issued)
          play('agent-created')
          refresh()
        } catch (e) {
          if (
            e instanceof ClientError &&
            (e.status === 0 || e.status >= 500 || e.code === 'check_existing_grants')
          ) {
            flag(true)
            throw new Error(
              'The grant could not be confirmed. Check access history and revoke any uncertain grant before trying again.',
            )
          }
          throw e
        }
      }}
    >
      <Field label="Agent name" wide>
        <input name="name" maxLength={80} required placeholder="Release reviewer" />
      </Field>
      <ProjectField value={project} change={select} />
      <div className="full flex-column">
        <Segments
          label="Credential type"
          options={[
            ['federated', 'Admetos identity'],
            ['token', 'Project token'],
          ]}
          value={kind}
          change={set}
        />
        {federated ? (
          <Field
            label="Admetos subject"
            hint="Use a registered Govern agent or your own Admetos user ID. Each subject may have one active project grant per workspace."
          >
            <input
              name="subject"
              defaultValue={data.activation === 'user' ? ws.actor.actor : undefined}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="agent:identifier or user:identifier"
              maxLength={134}
              pattern="(agent|user):[a-zA-Z0-9_\-]{1,128}"
              required
            />
          </Field>
        ) : (
          <small>
            Use a short-lived project token for an external runner. Store it outside your repository.
          </small>
        )}
      </div>
      <div className="full flex-column">
        <b>Permissions</b>
        <Segments
          label="Assignment role"
          options={[
            ['project', 'Project runner'],
            ['witness', 'Independent witness'],
          ]}
          value={witness ? 'witness' : 'project'}
          change={(v) => setWitness(v === 'witness')}
        />
        {witness ? (
          <p className="muted">
            Only the requirement and its pinned inputs are visible. A witness cannot browse projects or see
            the original result. You cannot sponsor both the producer and the witness on the same task.
          </p>
        ) : (
          <>
            <label className="check-line">
              <input type="checkbox" disabled checked readOnly />
              Read project records
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="work" defaultChecked={!data.receiver} />
              Claim tasks, checkpoint and submit
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="deliver" defaultChecked={!!data.receiver} />
              Receive and confirm assigned event batches
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="verify" />
              Verify product outputs
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="invoke" />
              Request and report approved tool calls
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="observe" />
              Report measurements for assigned rollouts
            </label>
            <label className="check-line">
              <input type="checkbox" name="permissions" value="propose" />
              Propose note changes where project rules allow
            </label>
            <label className="check-line">
              <input type="checkbox" disabled={!ws.policy.allowPlanning} name="permissions" value="plan" />
              Plan work{ws.policy.allowPlanning ? '' : ' · disabled by policy'}
            </label>
          </>
        )}
      </div>
      <Field wide label="Duration (hours)" hint="1 to 720 hours. Grant access only for the time needed.">
        <input name="hours" type="number" min={1} max={720} defaultValue={24} required />
      </Field>
      {!ws.policy.allowAgents && (
        <p className="full error">Agent access is disabled by workspace policy.</p>
      )}
    </ModalForm>
  )
}
export function RevokeDialog({ grant }: { grant: Row }) {
  const { catalog } = useApp()
  const { done } = useSubmit()
  return (
    <ModalForm
      title="Revoke access"
      action="Revoke access"
      danger
      description="This ends the agent’s active sessions and blocks future requests with this grant. Any checkpoints are preserved."
      submit={async () => {
        await api.grants('revoke', { id: grant.id })
        done('Access revoked', grant.name, 'undo')
      }}
    >
      <div className="full">
        <h3>{grant.name}</h3>
        <p>{catalog(grant.project)}</p>
        <Identifier full id={grant.id} />
      </div>
    </ModalForm>
  )
}

function EffectChoice({
  project,
  value,
  set,
}: {
  project: string
  value: string
  set: (v: string) => void
}) {
  const data = useRead('effects', { project: project || undefined, limit: 64 })
  const key = value ? JSON.parse(value).id : ''
  return (
    <div className="full">
      <Load data={data}>
        {(r) => {
          const selected = r.items.find((x: Row) => x.id === key && x.digest === JSON.parse(value).digest)
          return (
            <Field
              wide
              label="Approved condition"
              hint={
                selected
                  ? 'Submit a fresh observation obtained during the same assignment. The rule and digest are pinned.'
                  : key
                    ? 'This rule is unavailable. Select an active condition.'
                    : 'An administrator approves conditions in Effect checks.'
              }
            >
              <select
                value={selected?.id || ''}
                required
                disabled={!project}
                onChange={(e) => {
                  const { id, digest } = r.items.find((x: Row) => x.id === e.target.value)
                  set(JSON.stringify({ id, digest }))
                }}
              >
                <option value="" disabled>
                  Choose a condition
                </option>
                {r.items.map((x: Row) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {x.digest.slice(0, 8)}
                  </option>
                ))}
              </select>
            </Field>
          )
        }}
      </Load>
    </div>
  )
}
