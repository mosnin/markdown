import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Download, FileCheck2, ClipboardCheck } from 'lucide-react'
import { coreEncode, type GradePacket, type RubricRow } from '../shared/rubric'
import type { Row } from './types'
import { Button, Identifier, Status, When } from './parts'
import { confirmed, replayReader } from './processor'
import { useApp, useNow } from './use'
import { downloadJsonText } from './lists'

function Excerpt({ row, packet }: { row: RubricRow; packet: GradePacket }) {
  const rule = packet.rubric.criteria.find((x) => x.id === row.id)!
  const source =
    row.source === 'output' ? packet.output : packet.evidence.find((e) => e.id === row.source)?.text
  const excerpt =
    source && row.start !== undefined && row.end !== undefined
      ? [...source].slice(row.start, row.end).join('')
      : undefined
  const location =
    (rule.check.type === 'contains' && row.status === 'pass') ||
    (rule.check.type === 'excludes' && row.status === 'fail')
  return (
    <details>
      <summary>
        <ChevronRight size={14} />
        <span>
          {rule.name}
          <small>
            {rule.gate ? 'Required · ' : ''}Weight {rule.weight}
          </small>
        </span>
        <Status state={row.status === 'unverified' ? 'hold' : row.status} />
      </summary>
      <p>{rule.description}</p>
      {excerpt !== undefined && (
        <>
          <small>
            {location ? 'Match' : 'Source preview'} · {row.source} · Line {row.line}
          </small>
          <code>{excerpt || 'Empty source'}</code>
        </>
      )}
      <small>Applied check</small>
      <code>{JSON.stringify(rule.check, null, 2)}</code>
    </details>
  )
}

export function EvidenceScore({ record: r, test }: { record: Row; test: Row }) {
  const { ws, play } = useApp()
  const [result, setResult] = useState<{ packet: GradePacket; report: Row }>()
  const [failed, fail] = useState(false)
  const [exporting, ask] = useState(false)
  const [pending, busy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const now = useNow(5000)
  const a = test.assessment
  useEffect(() => {
    setResult(undefined)
    ask(false)
    fail(false)
    busy(false)
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [
    ws.actor.org,
    r.project,
    r.run_id,
    r.current,
    r.record_digest,
    r.accepted,
    r.verdict,
    a?.packet_sha256,
  ])
  if (!a || a.problem) return null
  const valid = result && r.current && result.report.expires > now
  const refresh = async (save = false) => {
    if (request.current || !r.current) return
    const op = new AbortController()
    request.current = op
    busy(true)
    fail(false)
    setResult(undefined)
    ask(false)
    try {
      const [{ replayRubric }, host] = await Promise.all([
        import('../shared/rubric-replay'),
        replayReader(r.project, ws.actor.org, r),
      ])
      if (op.signal.aborted) return
      const { packet, report } = await replayRubric(
        host,
        r.run_id,
        {
          task: r.task,
          suiteDigest: r.suite_digest,
          outputDigest: r.output_digest,
          requireAccepted: false,
          includePacket: true,
          signal: op.signal,
        },
        confirmed,
      )
      if (op.signal.aborted) return
      if (
        !packet ||
        report.packetDigest !== a.packet_sha256 ||
        report.accepted !== r.accepted ||
        report.grade !== r.verdict ||
        report.expires <= Date.now()
      )
        throw new Error('The selected decision changed.')
      setResult({ packet, report })
      if (save) downloadJsonText(coreEncode(packet), 'poggle-evidence-' + r.run_id)
      play('confirmation')
    } catch {
      if (op.signal.aborted) return
      fail(true)
      play('invalid-submit')
    } finally {
      if (request.current === op) {
        busy(false)
        request.current = null
      }
    }
  }
  return (
    <section className="rb-review" aria-label="Rubric result">
      <div className="rb-summary">
        <div className="rb-meta">
          <b>Weighted result</b>
          <span>
            {a.score === null ? 'Unresolved' : a.score + '%'} · {a.earned} of {a.possible} points
          </span>
        </div>
        {a.criteria.map((row: RubricRow) =>
          valid ? (
            <Excerpt key={row.id} packet={result.packet} row={row} />
          ) : (
            <div className="rb-line" key={row.id}>
              <span>{row.id}</span>
              {row.line && (
                <small>
                  {row.source} · Line {row.line}
                </small>
              )}
              <Status state={row.status === 'unverified' ? 'hold' : row.status} />
            </div>
          ),
        )}
      </div>
      <div className="rb-ref">
        <span>Packet digest</span>
        <Identifier id={a.packet_sha256} />
      </div>
      {r.task && r.current ? (
        <>
          <div className="flex wrap">
            <Button icon={FileCheck2} small disabled={pending} onClick={() => refresh()}>
              {pending ? 'Checking…' : 'Recheck evidence'}
            </Button>
            {valid && (
              <Button variant="ghost" small icon={Download} onClick={() => ask(!exporting)}>
                Export packet
              </Button>
            )}
          </div>
          {failed ? (
            <p className="warning" role="alert">
              Could not confirm this score. Refresh the run and check the current standard, inputs and
              decision.
            </p>
          ) : valid ? (
            <div className="rb-confirmed" role="status">
              <div className="inline">
                <ClipboardCheck size={14} />
                Score matches the signed run
              </div>
              <small>
                Checked until <When at={result.report.expires} full /> or a change. Expand a criterion to
                inspect the text.
              </small>
            </div>
          ) : result ? (
            <small className="warning">The check expired. Recheck before using these results.</small>
          ) : (
            <small>
              Recalculate the score from the pinned inputs and signed result. Acceptance is a separate
              decision.
            </small>
          )}
          {valid && exporting && (
            <div className="rb-confirm" aria-label="Export evidence">
              <b>Save the full evidence packet?</b>
              <p>
                This JSON file includes the output, task title, acceptance instructions, applied rubric and{' '}
                {result.packet.evidence.length} source records with their full text. Keep it in approved
                private storage.
              </p>
              <p>
                Agent Core can grade the file offline. The file alone cannot confirm the current decision.
              </p>
              <div className="flex wrap">
                <Button small onClick={() => ask(false)}>
                  Cancel
                </Button>
                <Button small variant="primary" icon={Download} onClick={() => refresh(true)}>
                  Recheck and save
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <small>
          {r.task
            ? 'Open the current result to recheck.'
            : 'Standalone checks retain a digest. Use the original output at its source.'}
        </small>
      )}
    </section>
  )
}
