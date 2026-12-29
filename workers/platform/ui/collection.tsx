import { useState } from 'react'
import { api } from './use'
import { digestJson, trustedSigningKey } from '../shared/attest'
import { verifyCollection } from '../shared/collection-proof'
import { ChevronRight, Download } from 'lucide-react'
import type { Comparison } from '../shared/collection'
import { number } from './types'
import { Button, When, Copy } from './parts'
import { downloadJson } from './lists'

const findings = {
  missing: 'Receipt missing in Admetos',
  unpaired: 'No matching workspace window',
  different: 'Receipts differ',
  duplicate: 'Multiple Admetos windows',
  invalid: 'Stored data failed verification',
  waiting: 'Waiting for delivery',
  acknowledging: 'Waiting for acknowledgement',
  settling: 'Delivery in progress',
  unobserved: 'No observation',
  matched: 'Receipts match',
}
function delay(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 1000) return number(ms) + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return number(Math.floor(ms / 60000)) + ' min ' + number(Math.floor(ms / 1000) % 60) + ' s'
}
function SignedCopy({ report: r }: { report: Comparison }) {
  const [pending, set] = useState(false)
  const [error, alert] = useState(false)
  const [saved, record] = useState(false)
  const name = `poggle-receipts-${r.end}-${r.minutes}`
  const command = `node poggle/scripts/poggle.mjs verify-collection ${r.end} ${r.minutes} < ${name}.json`
  const save = async () => {
    set(true)
    record(false)
    alert(false)
    try {
      const [file, authority] = await Promise.all([
        api.saveCollection(r.minutes, r.end),
        api.read('proof.key'),
      ])
      const key = await trustedSigningKey(authority.keys?.[0])
      await verifyCollection(file as Parameters<typeof verifyCollection>[0], {
        pin: key.kid,
        minutes: r.minutes,
        end: r.end,
        release: authority.version,
      })
      if ((await digestJson({ ...file.report, checked: r.checked })) !== (await digestJson(r)))
        throw Error('changed')
      downloadJson(file, name)
      record(true)
    } catch {
      alert(true)
    } finally {
      set(false)
    }
  }
  return (
    <>
      <Button small icon={Download} disabled={pending} onClick={() => void save()}>
        {pending ? 'Verifying…' : 'Save signed copy'}
      </Button>
      {error && (
        <p role="alert" className="warning">
          Could not confirm the same receipts and release. Refresh the period and review it again before
          saving.
        </p>
      )}
      {saved && (
        <div className="receipt-saved" role="status">
          <p>Signature checked. Verify offline with the approved workspace key pin and period.</p>
          <div className="code-command">
            <code>{command}</code>
            <Copy value={command} compact label="Copy verification command" />
          </div>
        </div>
      )}
    </>
  )
}

export function Collection({ data: r }: { data?: Comparison }) {
  if (!r) return null
  const checked = r.status !== 'unavailable'
  const count = (n: number, label: string) => number(n) + ' ' + label
  const summary =
    r.status === 'matched'
      ? count(r.counts.matched, r.counts.matched === 1 ? 'minute matched' : 'minutes matched')
      : r.status === 'empty'
        ? 'No recorded activity'
        : r.status === 'review'
          ? count(r.discrepancies, 'to review')
          : r.status === 'waiting'
            ? count(r.outstanding, 'pending')
            : 'Unavailable'
  return (
    <details className="receipt-comparison">
      <summary>
        <span className="inline">
          <ChevronRight size={14} aria-hidden="true" />
          Receipt comparison
        </span>
        <span className={r.status === 'review' || !checked ? 'warning' : 'muted'}>{summary}</span>
      </summary>
      <div className="receipt-body">
        <div className="receipt-period">
          <span>
            From <When full at={r.since} /> to <When full at={r.end} />
          </span>
          {checked && <SignedCopy key={r.checked + '-' + r.minutes} report={r} />}
        </div>
        {!checked ? (
          <p>
            Could not compare the complete period. Check the Admetos connection and refresh before relying
            on the totals.
          </p>
        ) : (
          <>
            <dl className="receipt-counts">
              <div>
                <dt>Matched</dt>
                <dd>{number(r.counts.matched)}</dd>
              </div>
              <div>
                <dt>Pending</dt>
                <dd>{number(r.outstanding)}</dd>
              </div>
              <div>
                <dt>Review</dt>
                <dd>{number(r.discrepancies)}</dd>
              </div>
              <div>
                <dt>Unobserved</dt>
                <dd>{number(r.counts.unobserved)}</dd>
              </div>
              <div>
                <dt>p95 delay</dt>
                <dd>{delay(r.p95DelayMs)}</dd>
              </div>
              <div>
                <dt>Max delay</dt>
                <dd>{delay(r.maxDelayMs)}</dd>
              </div>
            </dl>
            {r.problems.length > 0 && (
              <>
                <table className="list-table" aria-label="Minutes to check">
                  <thead>
                    <tr>
                      <th>Minute starting</th>
                      <th>Finding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.problems.map(({ start, state }) => (
                      <tr key={start}>
                        <td>
                          <When full at={start} />
                        </td>
                        <td>{findings[state]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {r.omitted > 0 && (
                  <p>{number(r.omitted)} more. Select a shorter period to narrow the list.</p>
                )}
              </>
            )}
            {r.status === 'review' && (
              <p className="warning">
                Save the comparison and refresh. If the difference persists, check delivery with your
                Admetos operator before using these totals.
              </p>
            )}
            {r.outstanding > 0 && (
              <p>
                Delivery may still be in progress. Refresh after the next minute and check Delivery and
                collection for retries.
              </p>
            )}
            <p>
              Each closed minute compares the workspace receipt with the stored Admetos data. Delay runs
              from minute close to the start of the successful delivery attempt for matched receipts.
              Unobserved minutes have no record on either side. They cannot confirm availability.
            </p>
          </>
        )}
      </div>
    </details>
  )
}
