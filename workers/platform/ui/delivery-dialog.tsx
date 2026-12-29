import { useState, useEffect, useRef, useMemo } from 'react'
import { ArrowLeft, ArrowRight, Download, ShieldCheck, X } from 'lucide-react'
import type { DeliveryPlan, DeliveryTarget, Coverage, collectDeliveries } from '../shared/delivery-review'
import { useApp, useRead, useNow, api, useDebounce } from './use'
import { Button, Copy, IconButton, Load, ModalFrame, Pager, Select } from './parts'
import './delivery.css'
import { DeliveryFiles, type ApprovedSelection } from './delivery-files'
import {
  deliveryPlanType,
  deliveryLimit,
  maxDeliveryReads,
  minDeliveryReads,
  pageLimit,
} from '../shared/result-format'
import { downloadJson, downloadJsonText } from './lists'
import { number, short, type Row } from './types'
import { explain } from './client'

type Target = DeliveryTarget & { title: string }
type Checked = Awaited<ReturnType<typeof collectDeliveries>> & { revision: number; input: string }
const choices: [Coverage, string][] = [
  ['project', 'As required by tasks'],
  ['selected', 'Selected results'],
  ['all', 'Every result'],
]
const friendly: Record<string, string> = {
  invalid_file_size: 'Check the file size. The selection and the evidence have different limits.',
  invalid_file: 'Choose a readable Poggle JSON file.',
  invalid_archive: 'Choose the complete signed evidence file for this selection.',
  invalid_delivery_plan: 'Choose an approved selection exported by Poggle or prepared by the host.',
  duplicate_delivery: 'A result appears more than once. Request a corrected selection.',
  archive_incomplete: 'The evidence file is incomplete. Get the full export.',
  output_mismatch: 'A result differs from the approved output.',
  requirement_mismatch: 'A requirement differs from the approved selection.',
  inputs_mismatch: 'The inputs differ from the approved selection.',
  standard_mismatch: 'A standard differs from the approved selection.',
  delivery_plan_changed: 'The selection, fingerprint and evidence must match. Confirm them independently.',
  scope_changed: 'Check the intended workspace and project before choosing a file.',
  delivery_changed:
    'The live records differ from the saved evidence. Ask the reviewer to check the changes.',
  proof_key_unconfirmed: 'The signing key does not match. Check the current workspace.',
  verification_missing:
    'At least one dependency has no passing standard. Check its result and review history.',
  invalid_result_signature: 'A signature could not be verified. Review the workspace key before retrying.',
  snapshot_changed: 'Work changed during this check. Start again with the latest selection.',
  dependency_mismatch:
    'A task or prerequisite changed. Reopen the selection and review its current version.',
  work_unconfirmed: 'An accepted task or prerequisite is no longer current. Check the work graph.',
  delivery_read_limit:
    'The full review exceeds the read limit. Review the selection and budget before retrying.',
  stale_delivery: 'The signed results fell outside the review window. Check the clock and try again.',
  archive_limit:
    'This selection exceeds the review limits. Check a smaller set and keep its scope explicit.',
}
function failure(e: unknown) {
  const code = (e as Row)?.code
  return typeof code === 'string' && Object.hasOwn(friendly, code) ? friendly[code] : explain(e)
}
export function DeliveryDialog({ data }: { data: Row }) {
  const { ws } = useApp()
  const [project, pick] = useState<string>(
    data.project || (ws.projects.length === 1 ? ws.projects[0].id : ''),
  )
  const key = useRead('proof.key', {}, false)
  return (
    <ModalFrame
      wide
      title="Review deliverables"
      description="Check selected accepted results and every prerequisite at one project revision."
    >
      <Load data={key}>
        {(value) => {
          const pin = value.keys?.[0]?.kid
          if (!pin)
            return (
              <p role="alert" className="form-error">
                Workspace signing key unavailable.
              </p>
            )
          const current = ws.projects.find((p) => p.id === project)
          if (!current)
            return (
              <div className="modal-fields">
                <div className="full">
                  <Select
                    label="Delivery project"
                    value=""
                    change={pick}
                    options={projectOptions(ws.projects)}
                  />
                </div>
              </div>
            )
          return (
            <ProjectReview
              key={[ws.actor.org, current.id, pin].join('/')}
              project={current.id}
              pick={pick}
              pin={pin}
            />
          )
        }}
      </Load>
    </ModalFrame>
  )
}
const projectOptions = (projects: { id: string; name: string }[]): [string, string][] => [
  ['', 'Choose project'],
  ...projects.map((p) => [p.id, p.name] as [string, string]),
]
const limit = 8
type ProjectReviewProps = { project: string; pick: (s: string) => void; pin: string }
function ProjectReview(props: ProjectReviewProps) {
  const { ws } = useApp()
  const [files, open] = useState(false)
  const [approved, accept] = useState<ApprovedSelection>()
  if (files)
    return (
      <DeliveryFiles
        project={props.project}
        pin={props.pin}
        org={ws.actor.org}
        name={ws.projects.find((p) => p.id === props.project)?.name || props.project}
        back={() => open(false)}
        done={(a) => {
          accept(a)
          open(false)
        }}
        failure={failure}
      />
    )
  return (
    <Selection
      key={approved?.fingerprint ?? 'new'}
      {...props}
      approved={approved}
      load={() => open(true)}
      reset={() => accept(undefined)}
    />
  )
}
function Selection({
  project,
  pick,
  pin,
  approved,
  load,
  reset,
}: ProjectReviewProps & { approved?: ApprovedSelection; load: () => void; reset: () => void }) {
  const { ws, revision } = useApp()
  const [selection, set] = useState<Target[]>(
    () => approved?.plan.targets.map((t) => ({ ...t, title: t.task })) ?? [],
  )
  const [text, edit] = useState('')
  const [offset, page] = useState(0)
  const [review, requireReview] = useState<Coverage>(approved?.plan.review ?? 'project')
  const [reproduce, requireReproduction] = useState<Coverage>(approved?.plan.reproduce ?? 'project')
  const [reads, budget] = useState(String(approved?.plan.readLimit ?? 64))
  const [checking, step] = useState(!!approved)
  const [busy, start] = useState(false)
  const [result, save] = useState<Checked>()
  const [issue, warn] = useState('')
  const [progress, tick] = useState(0)
  const [digest, remember] = useState<{ input: string; fingerprint: string }>()
  const current = useRef(revision)
  current.current = revision
  const active = useRef<AbortController | null>(null)
  const now = useNow(1000)
  const q = useDebounce(text)
  const picked = useMemo(() => new Map(selection.map((t) => [t.task, t])), [selection])
  const count = selection.length
  const minimum = minDeliveryReads(count)
  const validBudget =
    /^[1-9][0-9]{0,3}$/.test(reads) && Number(reads) >= minimum && Number(reads) <= maxDeliveryReads
  const plan = useMemo<DeliveryPlan>(
    () =>
      approved?.plan ?? {
        format: deliveryPlanType,
        org: ws.actor.org,
        project,
        review,
        reproduce,
        readLimit: Number(reads),
        targets: selection.map(({ task, version, run }) => ({ task, version, run })),
      },
    [approved, ws.actor.org, project, review, reproduce, reads, selection],
  )
  const input = JSON.stringify(plan)
  const fingerprint = approved?.fingerprint ?? (digest?.input === input ? digest.fingerprint : '')
  const visible = checking && result?.input === input ? result : undefined
  const fresh = visible && visible.revision === revision && now < visible.report.expires
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    let current = true
    save(undefined)
    warn('')
    if (!approved && checking && validBudget && count) {
      void import('../shared/delivery-review')
        .then(async ({ reviewDeliveryPlan }) => {
          const { fingerprint } = await reviewDeliveryPlan(JSON.parse(input))
          if (current) remember({ input, fingerprint })
        })
        .catch((e) => {
          if (current) warn(failure(e))
        })
    }
    return () => {
      current = false
    }
  }, [approved, checking, validBudget, count, input])
  const change = (row: Row, wanted: boolean) => {
    const next = selection.filter((r) => r.task !== row.id)
    if (wanted) next.push({ task: row.id, run: row.result, version: row.version, title: row.title })
    set(next)
  }
  async function verify() {
    if (active.current || !fingerprint || !validBudget) return
    const ctrl = new AbortController()
    const { signal } = ctrl
    active.current = ctrl
    save(undefined)
    warn('')
    start(true)
    tick(0)
    try {
      const { collectDeliveries } = await import('../shared/delivery-review')
      const checked = await collectDeliveries(
        plan,
        { org: ws.actor.org, project, pin, planPin: fingerprint },
        async (_op, input) => {
          signal.throwIfAborted()
          if (revision !== current.current) throw { code: 'snapshot_changed' }
          const data = await api.resultPage(input, signal)
          signal.throwIfAborted()
          tick((n) => n + 1)
          return data
        },
        { signal, parallel: 2 },
      )
      signal.throwIfAborted()
      if (approved?.historical && checked.report.evidence !== approved.historical.evidence)
        throw { code: 'delivery_changed' }
      save({ ...checked, revision, input })
    } catch (e) {
      if (!signal.aborted) warn(failure(e))
      ctrl.abort()
    } finally {
      if (active.current === ctrl) {
        active.current = null
        start(false)
      }
    }
  }
  const selectionStep = (
    <>
      <div className="delivery-filters">
        <Select
          label="Delivery project"
          value={project}
          change={pick}
          options={projectOptions(ws.projects)}
        />
        <input
          type="search"
          aria-label="Search accepted work"
          placeholder="Search accepted work"
          maxLength={128}
          value={text}
          onChange={(e) => {
            edit(e.target.value)
            page(0)
          }}
        />
      </div>
      <AcceptedList project={project} q={q} offset={offset}>
        {({ items, next }) => {
          const available: Row[] = items.filter((r: Row) => r.suite && r.result && !picked.has(r.id))
          return (
            <div className="delivery-pick">
              <div className="flex between wrap">
                <b>{number(count)} selected</b>
                <div className="flex">
                  <Button
                    variant="ghost"
                    small
                    disabled={!available.length || count + available.length > deliveryLimit || text !== q}
                    onClick={() =>
                      set([
                        ...selection,
                        ...available.map((t) => ({
                          task: t.id,
                          run: t.result,
                          version: t.version,
                          title: t.title,
                        })),
                      ])
                    }
                  >
                    Add page
                  </Button>
                  <Button variant="ghost" small disabled={!count} onClick={() => set([])}>
                    Clear
                  </Button>
                </div>
              </div>
              {items.length ? (
                <ul aria-label="Accepted results">
                  {items.map((r: Row) => {
                    const previous = picked.get(r.id)
                    const changed =
                      previous && (r.result !== previous.run || r.version !== previous.version)
                    return (
                      <li key={r.id}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={r.title}
                            checked={!!previous}
                            disabled={!previous && (!r.suite || !r.result || count >= deliveryLimit)}
                            onChange={(e) => change(r, e.target.checked)}
                          />
                          <span>
                            {r.title}
                            <small>
                              {r.suite || 'No standard'} · v{r.version}{' '}
                              {changed && '· Changed. Remove and select again.'}
                            </small>
                          </span>
                          {r.result && <code title={r.result}>{short(r.result)}</code>}
                        </label>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="meta-note">
                  {q ? 'No accepted results match this search.' : 'No accepted results in this project.'}
                </p>
              )}
              <Pager offset={offset} count={items.length} next={next} limit={limit} change={page} />
            </div>
          )
        }}
      </AcceptedList>
      <p className="muted">
        Choose up to {deliveryLimit} results. Every task in the check needs a passing standard. Switching
        projects clears the selection.
      </p>
    </>
  )

  const rulesStep = (
    <>
      <details className="delivery-pick unfold">
        <summary>
          {number(count)} selected {count === 1 ? 'result' : 'results'} ·{' '}
          {ws.projects.find((p) => p.id === project)?.name}
        </summary>
        <ul>
          {selection.map((t) => (
            <li key={t.task}>
              <div className="flex between">
                <span>
                  {t.title}
                  <small>
                    v{t.version} · {short(t.run)}
                  </small>
                </span>
                {!approved && (
                  <IconButton
                    label={'Remove ' + t.title}
                    icon={X}
                    disabled={busy}
                    onClick={() => {
                      set(selection.filter((r) => r !== t))
                      if (count === 1) step(false)
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      </details>
      {approved && (
        <div className="delivery-history">
          <b>Selection fingerprint matched</b>
          {approved.historical ? (
            <>
              <p role="status">
                Signed history verified · {number(approved.historical.checked)} results ·{' '}
                {new Date(approved.historical.through).toLocaleString()}
              </p>
              <p className={approved.historical.meetsPolicy ? 'muted' : 'warning'}>
                {approved.historical.meetsPolicy
                  ? 'The evidence met the saved rules.'
                  : 'The evidence did not meet the saved rules.'}{' '}
                Compare live before use.
              </p>
            </>
          ) : (
            <p>The saved rules are locked. Check the current results before use.</p>
          )}
        </div>
      )}
      {approved ? (
        <dl className="delivery-rules">
          <dt>Independent review</dt>
          <dd>{choices.find(([k]) => k === review)?.[1]}</dd>
          <dt>Blind reproduction</dt>
          <dd>{choices.find(([k]) => k === reproduce)?.[1]}</dd>
          <dt>Read limit</dt>
          <dd>{number(plan.readLimit)}</dd>
        </dl>
      ) : (
        <>
          <div className="delivery-policies">
            <div>
              <b>Independent review</b>
              <Select
                label="Independent review coverage"
                value={review}
                disabled={busy || !!approved}
                options={choices}
                change={(v) => requireReview(v as Coverage)}
              />
            </div>
            <div>
              <b>Blind reproduction</b>
              <Select
                label="Reproduction coverage"
                value={reproduce}
                disabled={busy || !!approved}
                options={choices}
                change={(v) => requireReproduction(v as Coverage)}
              />
            </div>
            <label>
              <b>Read limit</b>
              <input
                type="number"
                aria-label="Read limit"
                disabled={busy || !!approved}
                min={minimum}
                max={maxDeliveryReads}
                value={reads}
                aria-invalid={!validBudget}
                onChange={(e) => budget(e.target.value)}
              />
            </label>
          </div>
          <p className={validBudget ? 'muted' : 'warning'}>
            {validBudget
              ? 'Each signed page covers up to ' +
                pageLimit +
                ' results. The final read confirms the project revision.'
              : 'Use a limit from ' + minimum + ' to ' + number(maxDeliveryReads) + ' reads.'}
          </p>
        </>
      )}
      {visible && (
        <Decision matched={!!approved?.historical} result={visible} fresh={!!fresh} selected={picked} />
      )}
      {busy && (
        <p role="status">
          Checking signed pages · {number(progress)} of {reads} allowed reads
        </p>
      )}
      {issue && (
        <p role="alert" className="warning">
          {issue}
        </p>
      )}
      {validBudget && fingerprint && (
        <details className="source-host unfold">
          <summary>Hand off to a runner</summary>
          <p>
            Save the selection. Confirm this fingerprint independently and set{' '}
            <code>POGGLE_DELIVERY_PIN</code> on the approved host.
          </p>
          <div className="code-command">
            <code>{fingerprint}</code>
            <Copy compact label="Copy selection fingerprint" value={fingerprint} />
          </div>
          <p>
            Compare the workspace signing key through a trusted channel before setting{' '}
            <code>POGGLE_KEY_PIN</code>.
          </p>
          <div className="code-command">
            <code>{pin}</code>
            <Copy compact label="Copy workspace fingerprint" value={pin} />
          </div>
          <div className="code-command">
            <code>{checkCommand}</code>
            <Copy compact label="Copy delivery check" value={checkCommand} />
          </div>
          <Button small icon={Download} onClick={() => downloadJson(plan, 'poggle-selection')}>
            Download selection
          </Button>
        </details>
      )}
    </>
  )
  return (
    <>
      <div className="modal-fields delivery-form">{checking ? rulesStep : selectionStep}</div>
      <div className="dialog-footer">
        {checking ? (
          <>
            <Button
              small
              icon={ArrowLeft}
              onClick={() => (approved ? reset() : step(false))}
              disabled={busy}
            >
              Back
            </Button>
            {busy ? (
              <Button
                small
                onClick={() => {
                  active.current?.abort()
                  active.current = null
                  start(false)
                  warn('Check stopped. No evidence was saved.')
                }}
              >
                Stop
              </Button>
            ) : (
              <Button
                icon={ShieldCheck}
                variant="primary"
                disabled={!validBudget || !fingerprint}
                onClick={verify}
              >
                {visible ? 'Check again' : approved?.historical ? 'Compare live' : 'Verify selection'}
              </Button>
            )}
          </>
        ) : (
          <>
            {!count && (
              <Button small onClick={load}>
                Open files
              </Button>
            )}
            <Button icon={ArrowRight} disabled={!count} variant="primary" onClick={() => step(true)}>
              Review selection
            </Button>
          </>
        )}
      </div>
    </>
  )
}
function AcceptedList({
  project,
  q,
  offset,
  children,
}: {
  project: string
  q: string
  offset: number
  children: (data: Row) => React.ReactNode
}) {
  const list = useRead('work', { project, state: 'accepted', q, limit, offset, sort: 'recent' })
  return <Load data={list}>{children}</Load>
}
const checkCommand = 'node poggle/scripts/poggle.mjs check-deliveries --summary < poggle-selection.json'
function Decision({
  matched,
  result,
  fresh,
  selected,
}: {
  matched: boolean
  result: Checked
  fresh: boolean
  selected: Map<string, Target>
}) {
  const { report: r } = result
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    section.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  return (
    <section ref={section} className="delivery-decision" aria-label="Delivery decision">
      <h3 role="status" className={fresh && r.meetsPolicy ? '' : 'warning'}>
        {!fresh ? 'Check again before use' : r.meetsPolicy ? 'Selection verified' : 'More evidence needed'}
      </h3>
      <p>
        {number(r.checked)} results checked · {number(r.edges)} links · {number(r.pages)} reads
      </p>
      <p>
        {number(r.independent)} independently reviewed · {number(r.reproduced)} reproduced
      </p>
      {!fresh ? (
        <p>The workspace changed or the five-minute review expired.</p>
      ) : r.meetsPolicy ? (
        <p>
          {matched && 'Live evidence matches. '}Checked at {new Date(r.through).toLocaleTimeString()}{' '}
          against project revision {r.cursor}. This covers only the selection and its prerequisites. Check
          again by {new Date(r.expires).toLocaleTimeString()}.
        </p>
      ) : (
        <>
          <p>
            {number(r.missingReviews)} missing reviews · {number(r.missingReproductions)} missing
            reproductions
          </p>
          <ul>
            {r.issues.map((v) => (
              <li key={v.task}>
                {selected.get(v.task)?.title || v.task} ·{' '}
                {[v.review && 'Review', v.reproduce && 'Reproduction'].filter(Boolean).join(' and ')}
              </li>
            ))}
          </ul>
          {r.issues.length === 8 && <small>Showing up to eight affected tasks.</small>}
        </>
      )}
      <Button
        small
        icon={Download}
        onClick={() => downloadJsonText(JSON.stringify(result.file), 'poggle-deliveries')}
      >
        Save historical evidence
      </Button>
    </section>
  )
}
