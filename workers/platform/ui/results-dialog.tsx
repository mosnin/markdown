import { parseMaterial } from '../shared/material'
import { useEffect, useRef, useState } from 'react'
import { Archive, ArrowUpRight, CheckCircle2, Download, FileCheck2, RefreshCw, Upload } from 'lucide-react'
import { byteLimit } from '../shared/result-format'
import type { ExpectedResult, ResultReport } from '../shared/result-archive'
import { api, useApp, useNow, useRead } from './use'
import { number, short, type Row } from './types'
import { Button, Facts, Identifier, Load, ModalFrame, Segments, When } from './parts'
import { explain } from './client'

type Report = ResultReport
type Live = { revision: number; expires: number }
const messages: Record<string, string> = {
  invalid_archive: 'Choose a complete Poggle result archive in JSON format.',
  invalid_result_signature:
    'A page signature could not be verified. Get the original archive from the project.',
  proof_key_unconfirmed: 'The file does not match the trusted workspace key. Check the active workspace.',
  verification_missing:
    'At least one step only has an independent review. Inspect the review policy before allowing it.',
  dependency_mismatch: 'A prerequisite is missing, changed, duplicated or unrelated to this result.',
  archive_incomplete: 'The file is missing signed prerequisites. Request a complete export.',
  archive_changed: 'The current decisions differ from this archive. Review the work again.',
  scope_changed: 'The file belongs to different work. Open the matching workspace, project and result.',
  output_mismatch: 'The output differs from the signed result. Check the original file.',
  archive_limit:
    'This exceeds the browser review budget. Check the file size and use the agent kit for larger graphs.',
  graph_incomplete:
    'The whole graph could not be checked here. Use the agent kit with an explicit task and depth limit.',
  graph_mismatch: 'The recorded run could not be matched to the current work graph.',
  snapshot_changed: 'The project changed during the check. Review the latest run before trying again.',
  evidence_expired: 'One or more live receipts have expired. Compare the work again.',
  work_unconfirmed: 'At least one result no longer has current acceptance. Review the trace.',
}
function issue(e: unknown) {
  const code = (e as Row)?.code
  return typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code] : explain(e)
}
function download(value: unknown, name: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: 'application/json' }))
  link.href = url
  link.download = name + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
export function ResultsDialog({ data }: { data: Row }) {
  const { ws } = useApp()
  const run = useRead('run', { id: data.id })
  const key = useRead('proof.key', {}, false)
  return (
    <ModalFrame
      title="Result archive"
      wide
      description="Check the recorded decisions for this result and every prerequisite."
    >
      <Load data={run}>
        {(r) => (
          <Load data={key}>
            {(keys) => {
              if (
                !r.task ||
                r.project !== data.project ||
                r.task !== data.task ||
                r.run_id !== data.id ||
                !keys.keys?.[0]?.kid
              )
                return (
                  <p className="dialog-lede warning">This result is unavailable in the current project.</p>
                )
              return (
                <Panel
                  key={[ws.actor.org, r.project, r.run_id, keys.keys[0].kid].join('/')}
                  r={r}
                  pin={keys.keys[0].kid}
                />
              )
            }}
          </Load>
        )}
      </Load>
    </ModalFrame>
  )
}
function Panel({ r, pin }: { r: Row; pin: string }) {
  const { ws, close, play, revision } = useApp()
  const fresh = r.accepted && r.current
  const [mode, select] = useState(fresh ? 'save' : 'check')
  const [include, output] = useState(false)
  const [manual, allow] = useState(false)
  const [status, busy] = useState('')
  const [error, fail] = useState('')
  const [report, set] = useState<Report>()
  const [live, confirmed] = useState<Live>()
  const [attachment, attach] = useState<unknown>()
  const [progress, page] = useState(0)
  const seq = useRef(0)
  const current = useRef(revision)
  current.current = revision
  const input = useRef<HTMLInputElement>(null)
  const now = useNow(1500)
  const checking = mode === 'check'
  const saving = mode === 'save'
  const matched = fresh && live && live.revision === revision && live.expires > now
  const scope: ExpectedResult = {
    org: ws.actor.org,
    project: r.project,
    task: r.task,
    run: r.run_id,
    outputDigest: r.output_digest,
    pin,
    requireChecks: !manual,
    maxTasks: 1024,
    maxPages: 256,
  }
  useEffect(
    () => () => {
      seq.current++
    },
    [],
  )
  useEffect(() => {
    if (!fresh && saving) {
      seq.current++
      busy('')
      select('check')
      confirmed(undefined)
    }
  }, [fresh, saving])
  const reset = () => {
    seq.current++
    busy('')
    set(undefined)
    confirmed(undefined)
    attach(undefined)
    fail('')
    page(0)
  }
  function start(label: string) {
    const step = ++seq.current
    busy(label)
    fail('')
    page(0)
    confirmed(undefined)
    return {
      valid: () => step === seq.current,
      stop: () => {
        if (step !== seq.current) throw Error('Cancelled')
      },
    }
  }
  function cancel() {
    seq.current++
    busy('')
    page(0)
    fail('Stopped. No new check was completed.')
  }
  function problem(e: unknown) {
    fail(issue(e))
    play('error')
  }
  async function exportFile() {
    if (status || !fresh) return
    reset()
    const action = start('Creating archive')
    try {
      const { collectResultFile } = await import('../shared/result-archive')
      const data = await collectResultFile(
        scope,
        async (op, args) => {
          action.stop()
          const reply = await api.read(op, args)
          action.stop()
          if (op === 'result.page') page((n) => n + 1)
          return reply
        },
        include,
      )
      action.stop()
      download(data.file, 'poggle-result-' + r.run_id)
      set(data.report)
      play('confirmation')
    } catch (e) {
      if (action.valid()) problem(e)
    } finally {
      if (action.valid()) busy('')
    }
  }
  async function inspect(file: File) {
    reset()
    const action = start('Checking signatures')
    try {
      if (file.size < 1 || file.size > byteLimit) throw { code: 'archive_limit' }
      const { inspectResultFile } = await import('../shared/result-archive')
      let value
      try {
        value = parseMaterial(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
      } catch {
        throw { code: 'invalid_archive' }
      }
      action.stop()
      const info = await inspectResultFile(value, scope)
      action.stop()
      set(info)
      if (info.included) attach(value.artifact)
      play('confirmation')
    } catch (e) {
      if (action.valid()) problem(e)
    } finally {
      if (action.valid()) busy('')
    }
  }
  async function compare() {
    if (!report || status || !fresh) return
    const action = start('Checking live results')
    try {
      const [{ reconcileResult }, { checkChain }, { walkGraph }, { replayReader }] = await Promise.all([
        import('../shared/result-archive'),
        import('../shared/chain'),
        import('../sdk/graph.mjs'),
        import('./processor'),
      ])
      action.stop()
      const { project, task, run } = scope
      const read = (op: string, input: Row) => {
        action.stop()
        return api.read(op, input)
      }
      const host = await replayReader(project, scope.org, r, pin)
      const graph = await walkGraph(
        { project, read: (op, input) => read(op, { ...input, project }) },
        { kind: 'task', id: task },
        { direction: 'upstream', expectedRun: run, maxTasks: 1024, maxDepth: 128, maxPages: 256 },
      )
      const liveProof = await checkChain(
        { project, task, run, requireChecks: !manual, outputDigest: scope.outputDigest },
        graph,
        async (rows) => {
          action.stop()
          const results = await host.evidenceMany(
            rows.map((t) => ({ run: t.run, expect: { task: t.id, current: true, accepted: true } })),
          )
          action.stop()
          page((n) => n + rows.length)
          return results
        },
        read,
        (ok, code) => {
          if (!ok) throw { code }
        },
      )
      const result = reconcileResult(report, liveProof)
      action.stop()
      if (current.current !== revision) throw { code: 'snapshot_changed' }
      confirmed({ revision, expires: result.expires })
      play('confirmation')
    } catch (e) {
      if (action.valid()) problem(e)
    } finally {
      if (action.valid()) busy('')
    }
  }
  return (
    <>
      <div className="modal-fields file-review">
        <div className="file-tools">
          <Segments
            label="Archive action"
            value={mode}
            options={
              fresh
                ? [
                    ['save', 'Create'],
                    ['check', 'Check a file'],
                  ]
                : [['check', 'Check a file']]
            }
            change={(value) => {
              if (value !== mode) {
                reset()
                select(value)
                output(false)
                allow(false)
              }
            }}
          />
          <a
            className="text-link inline"
            target="_blank"
            rel="noreferrer"
            href="https://docs.admetos.si/poggle/result-archive"
          >
            Guide <ArrowUpRight size={12} />
          </a>
        </div>
        <div className="file-target">
          <Archive size={16} />
          <div>
            <h3>{r.requirement?.title || 'Accepted work'}</h3>
            <small>
              Run {short(r.run_id)} · Task {short(r.task)}
            </small>
          </div>
        </div>
        {saving ? (
          <div className="file-intro">
            <p>
              The file contains signed decisions, identifiers, digests and dependency links. Notes, task
              descriptions and intermediate outputs stay in the workspace.
            </p>
            <label className="check-line">
              <input
                type="checkbox"
                disabled={!!status}
                checked={include}
                onChange={(e) => {
                  reset()
                  output(e.target.checked)
                }}
              />
              Include the final output
            </label>
            {include && (
              <p className="warning">
                Anyone with the file can read the final output. Store and share it privately.
              </p>
            )}
          </div>
        ) : (
          <p>
            Choose a JSON archive for this run, up to 16 MiB. The file stays on this device. A live
            comparison reads the current records from Poggle.
          </p>
        )}
        <label className="check-line">
          <input
            type="checkbox"
            checked={manual}
            disabled={!!status}
            onChange={(e) => {
              reset()
              allow(e.target.checked)
            }}
          />
          Allow independently reviewed steps without automated checks
        </label>
        {checking && (
          <>
            <input
              hidden
              type="file"
              aria-label="Result archive file"
              accept=".json,application/json"
              ref={input}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) void inspect(file)
              }}
            />
            <Button
              className="file-pick"
              icon={Upload}
              onClick={() => input.current?.click()}
              disabled={!!status}
            >
              {report ? 'Choose another file' : 'Choose JSON file'}
            </Button>
          </>
        )}
        <div className="file-response" role="status" aria-live="polite">
          {status && (
            <span>
              {status}…{' '}
              {progress
                ? status === 'Creating archive'
                  ? number(progress) + ' pages'
                  : number(progress) + ' of ' + number(report?.checked)
                : ''}
            </span>
          )}
          {error && <p className="warning">{error}</p>}
          {report && (
            <>
              <div className="file-evidence">
                <div className="inline">
                  <FileCheck2 size={15} />
                  <b>{checking ? 'Archive verified' : 'Archive created'}</b>
                </div>
                <p>
                  Historical evidence through <When at={report.through} full />.
                </p>
                <div className="file-counts">
                  <div>
                    <b>{number(report.checked)}</b>
                    <span>Results</span>
                  </div>
                  <div>
                    <b>{number(report.passed)}</b>
                    <span>Passed</span>
                  </div>
                  <div>
                    <b>{number(report.manual)}</b>
                    <span>Manual only</span>
                  </div>
                  <div>
                    <b>{number(report.independent)}</b>
                    <span>Reviewed</span>
                  </div>
                  <div>
                    <b>{number(report.reproduced)}</b>
                    <span>Reproduced</span>
                  </div>
                </div>
                <p>
                  {report.included
                    ? 'Final output included and verified.'
                    : 'Digests only. No final output in this file.'}
                </p>
                {checking && attachment !== undefined && (
                  <Button
                    small
                    icon={Download}
                    onClick={() => download(attachment, 'poggle-output-' + r.run_id)}
                  >
                    Save verified output
                  </Button>
                )}
              </div>
              <div className="file-evidence">
                <div className="inline">
                  {matched && <CheckCircle2 size={15} />}
                  <b>
                    {matched
                      ? 'Live results match'
                      : !fresh
                        ? 'No current acceptance'
                        : live
                          ? 'Compare again'
                          : 'Live results unconfirmed'}
                  </b>
                </div>
                <p>
                  {matched ? (
                    <>
                      {'Checked against the live graph. Receipts expire '}
                      <When at={live.expires} full />.
                    </>
                  ) : !fresh ? (
                    'The decision has changed. Review the current work.'
                  ) : live ? (
                    'The workspace changed or the receipts expired.'
                  ) : (
                    'Compare against the current graph before using this decision.'
                  )}
                </p>
              </div>
            </>
          )}
        </div>
        <details className="file-key">
          <summary>Verification details</summary>
          <Facts
            items={[
              ['Workspace key', <Identifier full id={pin} />],
              ['Result', <Identifier full id={r.run_id} />],
              ['Output digest', <Identifier full id={r.output_digest} />],
              ...(report
                ? ([
                    ['Decision chain', <Identifier full id={report.digest} />],
                    ['Signed pages', number(report.pages)],
                    ['Dependencies', number(report.edges)],
                  ] as [string, React.ReactNode][])
                : []),
            ]}
          />
          <p>
            Uses the authenticated workspace key. For an offline review, verify against a separately trusted
            fingerprint using the agent kit.
          </p>
        </details>
      </div>
      <div className="dialog-footer">
        <Button onClick={() => close()}>Close</Button>
        {status ? (
          <Button onClick={cancel}>Stop</Button>
        ) : (
          <>
            {saving && (
              <Button
                variant={report ? '' : 'primary'}
                icon={Download}
                onClick={exportFile}
                disabled={!fresh}
              >
                {report ? 'Export again' : 'Download archive'}
              </Button>
            )}
            {report && fresh && (
              <Button variant="primary" icon={RefreshCw} onClick={compare}>
                Compare live
              </Button>
            )}
          </>
        )}
      </div>
    </>
  )
}
