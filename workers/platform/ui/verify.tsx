import { EvidenceScore } from './rubric-review'
import { RubricSummary } from './rubric-editor'
import { Waypoints } from 'lucide-react'
import { Replay } from './processor'
import { Delivery } from './delivery'
import { useState } from 'react'
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCheck,
  CircleCheck,
  ClipboardCheck,
  Download,
  ShieldCheck,
} from 'lucide-react'
import { api, useApp, useNow, useRead } from './use'
import { managed, short, type Row } from './types'
import {
  Button,
  BackTo,
  Block,
  Copy,
  DataBlock,
  Empty,
  Facts,
  Failure,
  Identifier,
  Load,
  PageTitle,
  Status,
  Subhead,
  When,
} from './parts'
import { explain } from './client'
import { downloadJson } from './lists'

export default function Verify() {
  const { route } = useApp()
  return route.view === 'suite' ? <Standard /> : <Verification />
}
const percent = (x: number | null) => (x === null ? '—' : Math.round(x * 10000) / 100 + '%')
const names: Record<string, string> = {
  numeric: 'Numeric tolerance',
  json_schema: 'JSON Schema',
  regex: 'Regular expression',
  model: 'Model rubric',
  agent_core: 'Evidence rubric',
  client_evidence: 'UI, API and MCP records',
  effect_evidence: 'Approved effect check',
  equals: 'Exact match',
  contains: 'Contains text',
}
function Standard() {
  const { route, go, project } = useApp()
  const slug = route.id,
    p = route.params.project || project?.id
  const version = Number(route.params.version) || undefined
  const head = useRead('suite', { project: p, slug })
  if (!p)
    return (
      <Empty title="Choose a project" description="Standards belong to a single project.">
        <Button onClick={() => go('standards')}>All standards</Button>
      </Empty>
    )
  return <Load data={head}>{(current) => <StandardView head={current} version={version} />}</Load>
}
function StandardView({ head, version }: { head: Row; version?: number }) {
  const { go, ws, open, catalog } = useApp()
  const { project, slug } = head
  const select = (v?: number) => go('suite', slug, { project, version: v ? String(v) : undefined })
  const isOther = !!version && version !== head.version
  const previous = useRead('suite', { project, slug, version: version || head.version }, false)
  const record = isOther ? previous.data : head
  if (!record) return <Load data={previous}>{() => null}</Load>
  const p = ws.projects.find((x) => x.id === project)
  const { definition: d } = record
  return (
    <div className="document">
      <PageTitle
        title={record.name}
        crumb={<BackTo fallback="standards" project={project} />}
        meta={
          <>
            <button className="inline-link" onClick={() => go('project', project, { project })}>
              {catalog(project)}
            </button>
            <code>{slug}</code>
            <span>v{record.version}</span>
            <When full at={record.created} />
          </>
        }
      >
        {!isOther && (
          <Button
            icon={Waypoints}
            onClick={() => go('graph', undefined, { project, trace: 'suite', item: slug })}
          >
            Trace usage
          </Button>
        )}
        {managed(p, ws.actor) && !isOther && p?.status === 'active' && (
          <Button onClick={() => open('suite', { suite: record })}>New revision</Button>
        )}
        <Button
          icon={CircleCheck}
          variant="primary"
          disabled={p?.status !== 'active'}
          onClick={() => open('check', record)}
        >
          Check output
        </Button>
      </PageTitle>
      <div className="flex between wrap revision-nav">
        <div className="inline">
          <Button
            small
            icon={ArrowLeft}
            disabled={record.version <= 1}
            onClick={() => select(record.version - 1)}
          >
            Earlier
          </Button>
          <small>
            Version {record.version} of {head.version}
          </small>
          <Button
            variant="ghost"
            icon={ArrowRight}
            small
            disabled={!isOther}
            onClick={() => select(record.version + 1)}
          >
            Later
          </Button>
        </div>
        {isOther ? (
          <Button small variant="ghost" onClick={() => select()}>
            Open current version
          </Button>
        ) : (
          <span className="inline muted">
            <CheckCheck size={15} />
            Current version
          </span>
        )}
      </div>
      {isOther && <p className="banner">This is a previous revision. Checks against it are historical.</p>}
      <div className="stat-line">
        <div>
          <span>Tests</span>
          <strong>{d.cases.length}</strong>
        </div>
        <div>
          <span>Required</span>
          <strong>{d.cases.filter((x: Row) => x.must).length}</strong>
        </div>
        <div>
          <span>Passing score</span>
          <strong>{percent(d.threshold)}</strong>
        </div>
        <div>
          <span>Baseline</span>
          <strong>{percent(d.baseline)}</strong>
        </div>
      </div>
      <Subhead title="Tests">
        <Button
          small
          variant="ghost"
          icon={Download}
          onClick={() => downloadJson(record, 'poggle-' + slug + '-v' + record.version)}
        >
          Export JSON
        </Button>
      </Subhead>
      <div className="cases">
        {d.cases.map((c: Row) => (
          <div className="case-item" key={c.key}>
            <div className="flex wrap">
              <b>{c.key}</b>
              {c.grader.kind === 'effect_evidence' ? (
                <Button
                  small
                  variant="ghost"
                  onClick={() => go('effect', c.grader.expected.id, { project })}
                >
                  Approved effect check
                </Button>
              ) : (
                <small>{names[c.grader.kind]}</small>
              )}
              <small>{c.must ? 'Required' : 'Optional'}</small>
            </div>
            {c.grader.kind === 'agent_core' ? (
              <RubricSummary r={c.grader.rubric} />
            ) : (
              <div className="case-value">
                <code>{JSON.stringify(c.grader, null, 2)}</code>
              </div>
            )}
          </div>
        ))}
      </div>
      <Block title="Record">
        <Facts
          items={[
            ['Standard', <Identifier id={record.id} full />],
            ['Digest', <Identifier id={record.digest} full />],
            ['Published by', <Identifier id={record.author} full />],
          ]}
        />
      </Block>
    </div>
  )
}
export function Reproduction({ record: r }: { record: Row }) {
  if (!r.requirement?.reproduction) return null
  const w = r.reproduction
  const status = w?.status ?? 'closed'
  const labels: Record<string, string> = {
    pending: 'Waiting for a witness',
    checking: 'In progress',
    matched: 'Exact match',
    mismatch: 'Different output',
    unresolved: 'Unable to reproduce',
    closed: 'Gate did not pass',
  }
  return (
    <Block title="Independent reproduction">
      <Status
        state={
          status === 'matched' ? 'pass' : ['pending', 'checking'].includes(status) ? 'waiting' : 'blocked'
        }
        label={labels[status]}
      />
      {w?.finished ? (
        <Facts
          items={[
            ['Method reported', w.method],
            ['Runner', <Identifier id={w.actor} />],
            ['Sponsor', <Identifier id={w.sponsor} />],
            ['Observed digest', w.observed ? <Identifier id={w.observed} /> : 'No output'],
            ['Completed', <When at={w.finished} full />],
          ]}
        />
      ) : (
        <p className="muted">
          {!r.current
            ? 'This result was superseded.'
            : w
              ? 'A separately sponsored runner must calculate the same JSON from the pinned inputs. It cannot read this submission through its grant.'
              : 'Resolve the failed or missing checks before requesting reproduction.'}
        </p>
      )}
    </Block>
  )
}
export function Grading({ record: r, withTitle = true }: { record: Row; withTitle?: boolean }) {
  const { go } = useApp()
  return (
    <section className="evidence">
      {withTitle && (
        <Subhead title={r.basis === 'manual_review' ? 'Human review' : 'Verification'}>
          <Button
            icon={ArrowUpRight}
            variant="ghost"
            small
            onClick={() => go('run', r.run_id, { project: r.project })}
          >
            Full record
          </Button>
        </Subhead>
      )}
      <div className="flex wrap outcome">
        {r.basis === 'manual_review' ? (
          <span className="inline muted">
            <ClipboardCheck size={15} />
            No automated standard
          </span>
        ) : (
          <>
            <Status state={r.verdict} />
            <b>
              {r.passed} of {r.total} passed
            </b>
            <button
              className="inline-link"
              onClick={() =>
                go('suite', r.suite, { project: r.project, version: String(r.suite_revision) })
              }
            >
              {r.suite} · v{r.suite_revision}
            </button>
          </>
        )}
        {!r.current && <span className="warning">Historical result</span>}
      </div>
      {r.basis === 'manual_review' ? (
        <p className="muted">
          Acceptance requires an independent reviewer. This record contains no automated pass.
        </p>
      ) : (
        <p className="muted">{r.reasons.join(' ')}</p>
      )}
      {r.evidence.length > 0 && (
        <div className="cases">
          {r.evidence.map((c: Row) => (
            <div key={c.key} className="case-item">
              <div className="flex wrap between">
                <span className="inline wrap">
                  <b>{c.key}</b>
                  <small>
                    {names[c.grader]} · {c.must ? 'Required' : 'Optional'}
                  </small>
                </span>
                <Status
                  state={c.result === 'neutral' ? 'hold' : c.result}
                  label={c.result === 'neutral' ? 'Unevaluated' : undefined}
                />
              </div>
              <p className="muted">{c.detail}</p>
              {c.grader === 'agent_core' && (
                <EvidenceScore
                  key={[r.run_id, r.current, r.accepted, r.decision_digest, r.reproduction?.outcome].join(
                    '|',
                  )}
                  record={r}
                  test={c}
                />
              )}
              {c.observation && (
                <Button
                  small
                  onClick={() =>
                    go('effect', c.observation.rule, { project: r.project, observation: c.observation.id })
                  }
                >
                  Signed observation
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
export function Output({ artifact: a }: { artifact: Row }) {
  return (
    <div className="artifact">
      {Object.hasOwn(a, 'output') && <DataBlock value={a.output} title="Submitted output" startOpen />}
      {a.outputs && <DataBlock value={a.outputs} title="Outputs by test" startOpen />}
    </div>
  )
}
function Attestation({ record: r }: { record: Row }) {
  const { ws, play, refresh } = useApp()
  const [proof, setProof] = useState<Row>(),
    [error, show] = useState(''),
    [pending, busy] = useState(false)
  const now = useNow(5000)
  const verify = async () => {
    setProof(undefined)
    busy(true)
    show('')
    try {
      const [{ checkAttestation }, data, keys] = await Promise.all([
        import('../shared/attest'),
        api.read('proof', { id: r.run_id }),
        api.read('proof.key'),
      ])
      const claims = await checkAttestation(
        data.receipt,
        keys.keys,
        { org: ws.actor.org, project: r.project, run: r.run_id },
        r,
      )
      setProof({ ...data, claims })
      play('confirmation')
    } catch (e) {
      show(explain(e))
      play('error')
    } finally {
      busy(false)
    }
  }
  const expired = proof && proof.expires <= now
  return (
    <div className="attestation">
      <Subhead title="Signed receipt">
        <Button small icon={ShieldCheck} onClick={verify} disabled={pending}>
          {pending ? 'Verifying…' : proof ? 'Verify again' : 'Verify signature'}
        </Button>
      </Subhead>
      <p className="muted">
        Check the record against the authenticated workspace key. A receipt expires after five minutes.
        Check again before relying on it.
      </p>
      {error && (
        <Failure
          message={error}
          reload={() => {
            refresh()
            show('')
          }}
        />
      )}
      {proof && (
        <>
          <div className={'flex wrap ' + (expired ? 'warning' : 'success')}>
            <ShieldCheck size={15} />
            {expired ? 'Receipt expired' : 'Signature and record verified'}
            <span>·</span>
            <When full at={proof.claims.as_of} />
          </div>
          <Facts
            items={[
              ['Grade', <Status state={proof.claims.grade} />],
              ['Current', proof.claims.current ? 'Yes' : 'No'],
              ['Accepted', proof.claims.accepted ? 'Yes' : 'No'],
              [
                'Independent review',
                proof.claims.independent ? 'Accepted by a reviewer' : 'No independent acceptance',
              ],
              [
                'Reproduced',
                proof.claims.reproduction_required
                  ? proof.claims.reproduced
                    ? 'Exact match'
                    : 'No match recorded'
                  : 'Not required',
              ],
              ['Expires', <When full at={proof.expires} />],
            ]}
          />
          <div className="flex wrap">
            {!expired && <Copy value={proof.receipt} label="Copy signed receipt" />}
            <Button
              small
              icon={Download}
              onClick={() =>
                downloadJson(
                  { receipt: proof.receipt, claims: proof.claims },
                  'poggle-receipt-' + short(r.run_id),
                )
              }
            >
              Export receipt
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
function Verification() {
  const { route } = useApp()
  const data = useRead('run', { id: route.id })
  return <Load data={data}>{(r) => <RunView record={r} />}</Load>
}
function RunView({ record: r }: { record: Row }) {
  const { catalog, go, open } = useApp()
  const name = r.requirement?.title || r.suite + ' verification'
  return (
    <div className="document">
      <PageTitle
        title={name}
        crumb={<BackTo fallback="runs" project={r.project} />}
        meta={
          <>
            <span>{catalog(r.project)}</span>
            <Identifier id={r.run_id} />
            <When full at={r.created} />
          </>
        }
      >
        {r.task && (
          <Button
            icon={Archive}
            onClick={() => open('resultsFile', { id: r.run_id, project: r.project, task: r.task })}
          >
            Result archive
          </Button>
        )}
        <Button icon={Download} onClick={() => downloadJson(r, 'poggle-' + r.run_id)}>
          Export JSON
        </Button>
        {r.task && (
          <Button
            icon={Waypoints}
            onClick={() => go('graph', undefined, { project: r.project, trace: 'run', item: r.run_id })}
          >
            Trace inputs
          </Button>
        )}
        {r.task && (
          <Button icon={ArrowUpRight} onClick={() => go('task', r.task, { project: r.project })}>
            Open task
          </Button>
        )}
      </PageTitle>
      {!r.current && (
        <div className="banner warning">
          This result is historical. The work, decision or standard has changed. Check the current record
          before acting.
        </div>
      )}
      <div className="split-detail">
        <div className="sections">
          <Block title="Result">
            <Grading record={r} withTitle={false} />
            {r.task && (
              <p className="decision-copy">
                {r.accepted ? (
                  <Status
                    state="accepted"
                    label={r.review ? 'Independently accepted' : 'Accepted by policy'}
                  />
                ) : r.review?.decision === 'return' ? (
                  <Status state="blocked" label="Changes requested" />
                ) : (
                  <Status state="waiting" label="No current acceptance" />
                )}
              </p>
            )}
            {r.review && (
              <div className="review-text">
                <p className="prose">{r.review.reason}</p>
                <small>
                  {r.review.actor} · <When full at={r.review.created} />
                </small>
              </div>
            )}
          </Block>
          <Reproduction record={r} />
          {r.task && <Delivery id={r.run_id} key={r.run_id} />}
          {r.requirement && (
            <Block title="Requirements at submission">
              <p className="prose">{r.requirement.acceptance}</p>
              <DataBlock title="Pinned requirements" value={r.requirement} />
              <DataBlock title="Input revisions" value={r.inputs} />
            </Block>
          )}
          {r.artifact ? (
            r.requirement?.reading ? (
              <details className="reader-data">
                <summary>Raw selection</summary>
                <Output artifact={r.artifact} />
              </details>
            ) : (
              <Output artifact={r.artifact} />
            )
          ) : (
            <p className="muted">
              Standalone verification retains the digest and evidence. Retrieve the original bytes from the
              source product.
            </p>
          )}
          <Replay key={r.record_digest} record={r} />
          <Attestation
            key={[r.record_digest, r.current, r.accepted, r.decision_digest].join('/')}
            record={r}
          />
        </div>
        <aside className="context-rail">
          <Subhead title="Source" />
          <div className="field-copy">
            <code>{r.subject_urn}</code>
            <Copy compact value={r.subject_urn} />
          </div>
          <div className="rail-facts">
            {[
              ['Revision', r.subject_revision],
              ['Run', r.run_id],
              ['Output digest', r.output_digest],
              ['Record digest', r.record_digest],
              ['Requirement digest', r.requirement_digest],
              ['Decision digest', r.decision_digest],
              ['Standard digest', r.suite_digest],
              ['Submitted by', r.author],
            ]
              .filter(([, v]) => v)
              .map(([label, v]) => (
                <div key={label}>
                  <small>{label}</small>
                  <Identifier id={v} full />
                </div>
              ))}
          </div>
        </aside>
      </div>
    </div>
  )
}
