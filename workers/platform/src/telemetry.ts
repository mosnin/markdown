import type { ReceiptList, Receipt } from '../shared/collection'
import type { AccessBinding, Bin, Observation } from './interfaces'
import type { Sql } from './model'
import { metricTables, windowFacts } from './meter'
import { json, policy } from './model'
import { createHash } from 'node:crypto'

import { latencyBuckets as bounds, interval } from '../shared/objectives'
export const minute = interval
const checksum = (v: string) => createHash('sha256').update(v).digest('base64url')
// The Admetos receiver independently normalizes data before acknowledging it.
// Verify its digest over the entire window before dropping a local outbox row.
export function receiptDigest(
  org: string,
  id: string,
  start: number,
  bins: Bin[],
  signals?: Record<string, number>,
) {
  const key = checksum('poggle/workspace/v1/' + org)
  const payload = JSON.stringify({
    service: 'poggle',
    version: signals ? 2 : 1,
    window: id,
    start,
    interval: minute,
    unit: 'ms',
    bounds,
    bins: bins.map(
      ({ channel, operation, calls, denied, conflicts, errors, replays, elapsed, peak, histogram }) => ({
        channel,
        operation,
        calls,
        denied,
        conflicts,
        errors,
        replays,
        elapsed,
        peak,
        histogram,
      }),
    ),
    ...(signals
      ? {
          signals: Object.fromEntries(
            Object.keys(signals)
              .sort()
              .map((k) => [k, signals[k]]),
          ),
        }
      : {}),
  })
  return checksum(key + '\n' + payload)
}
export class Telemetry {
  constructor(
    private db: Sql,
    private org: string,
  ) {
    db.query(`CREATE TABLE IF NOT EXISTS metric_bins (
   start INTEGER NOT NULL,channel TEXT NOT NULL,operation TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(start,channel,operation))`)
    for (const statement of metricTables) db.query(statement)
  }
  record(s: Observation, now = Date.now()) {
    const start = Math.floor(now / minute) * minute
    const data = this.db.query(
      'SELECT data FROM metric_bins WHERE start=? AND channel=? AND operation=?',
      start,
      s.channel,
      s.operation,
    )[0]
    const b: Bin = data
      ? JSON.parse(data.data)
      : {
          channel: s.channel,
          operation: s.operation,
          calls: 0,
          denied: 0,
          conflicts: 0,
          errors: 0,
          replays: 0,
          elapsed: 0,
          peak: 0,
          histogram: bounds.map(() => 0),
        }
    const ms = Math.max(0, Math.min(60000, Math.ceil(s.ms)))
    const calls = s.calls
    b.calls += calls
    b.denied += s.denied ?? ([401, 403].includes(s.status) ? calls : 0)
    b.conflicts +=
      s.conflicts ?? (s.status >= 400 && s.status < 500 && ![401, 403].includes(s.status) ? calls : 0)
    b.errors += s.errors ?? (s.status >= 500 ? calls : 0)
    b.replays += s.replays
    b.elapsed += ms * calls
    b.peak = Math.max(b.peak, ms)
    b.histogram[bounds.findIndex((n) => ms <= n)]! += calls
    if (!data)
      this.db.query(
        'INSERT OR IGNORE INTO metric_queue(start,id,next) VALUES(?,?,?)',
        start,
        crypto.randomUUID().replaceAll('-', ''),
        start + minute,
      )
    this.db.query(
      'INSERT INTO metric_bins VALUES(?,?,?,?) ON CONFLICT(start,channel,operation) DO UPDATE SET data=excluded.data',
      start,
      s.channel,
      s.operation,
      json(b),
    )
    return start + minute
  }
  // This is a fresh local read. Only the admin endpoint can access this view.
  // Keep the open minute separate from the receiver's acknowledged windows.
  live(now = Date.now()) {
    const start = Math.floor(now / minute) * minute
    const { dailyCents, dailyTokens, maxActive, pause, allowAgents } = policy.parse(
      JSON.parse(this.db.query("SELECT value FROM meta WHERE id='policy'")[0]?.value || '{}'),
    )
    const day = new Date(now).toISOString().slice(0, 10)
    const used = this.db.query('SELECT tokens,cents FROM usage WHERE day=?', day)[0] || {
      tokens: 0,
      cents: 0,
    }
    const { tokens, cents, active } = this.db.query(
      "SELECT tokens,cents,active FROM reservations_live WHERE scope=''",
    )[0]!
    const tasks = this.db.query<{
      review: number
      oldestReview: number | null
      blocked: number
      queued: number
      unknown: number
      approvals: number
      backlog: number
    }>(`SELECT
       (SELECT count(*) FROM tasks WHERE state='review') review,
       (SELECT min(updated) FROM tasks WHERE state='review') oldestReview,
       (SELECT count(*) FROM tasks WHERE state='blocked') blocked,
       (SELECT coalesce(sum(n),0) FROM ready_totals) queued,
       (SELECT count(*) FROM tool_calls WHERE state='unknown') unknown,
       (SELECT count(*) FROM tool_calls WHERE state='pending') approvals,
       (SELECT count(*) FROM workflow_inbox) backlog`)[0]!
    return {
      at: now,
      start,
      day,
      signals: windowFacts(this.db, start),
      active,
      maxActive,
      pause,
      allowAgents,
      limits: { tokens: dailyTokens || null, cents: dailyCents || null },
      used: { ...used },
      reserved: { tokens, cents },
      ...tasks,
    }
  }
  // The primary key is a UTC minute. Query only the chosen closed range.
  // A null receipt explicitly identifies work still in the durable outbox.
  receipts(end: number, minutes: number, now = Date.now()): ReceiptList | undefined {
    const last = Math.floor(now / minute) * minute
    if (
      !Number.isSafeInteger(end) ||
      end % minute ||
      end > last ||
      end < last - 2 * minute ||
      ![60, 360, 1440].includes(minutes)
    )
      return
    const rows: Receipt[] = this.db
      .query(
        'SELECT start,receipt,delivered FROM metric_queue WHERE start>=? AND start<? ORDER BY start DESC LIMIT 1441',
        end - minutes * minute,
        end,
      )
      .map(({ start, receipt, delivered }) => [start, receipt, delivered])
    return { end, rows }
  }
  status() {
    const { pending, next, oldest, attempts } = this.db.query(
      'SELECT count(*) pending,min(next) next,min(start) oldest,coalesce(max(attempts),0) attempts FROM metric_queue WHERE receipt IS NULL',
    )[0]!
    const last = this.db.query(
      'SELECT delivered,receipt FROM metric_queue WHERE receipt IS NOT NULL ORDER BY start DESC LIMIT 1',
    )[0]
    return {
      pending,
      next,
      oldest,
      attempts,
      lastDelivery: last?.delivered ?? null,
      lastDigest: last?.receipt ?? null,
    }
  }
  async flush(
    access: AccessBinding,
    now = Date.now(),
    onWindow?: (start: number, bins: Bin[], signals: Record<string, number>) => void,
  ) {
    const due = this.db.query(
      'SELECT start,id,attempts FROM metric_queue WHERE receipt IS NULL AND next<=? AND start<=? ORDER BY start LIMIT 8',
      now,
      now - minute,
    )
    for (const row of due) {
      const { id, start, attempts } = row
      const bins = this.db
        .query('SELECT data FROM metric_bins WHERE start=? ORDER BY channel,operation', start)
        .map((x) => JSON.parse(x.data) as Bin)
      const facts = windowFacts(this.db, start, true)
      // Evaluate the same immutable facts ahead of delivery. A missed
      // acknowledgement must not suppress or duplicate a local alert.
      onWindow?.(start, bins, facts)
      const signals = Object.keys(facts).length ? facts : undefined
      let receipt: string | null = null
      try {
        const r = await access.metrics({ id, org: this.org, start, bins, ...(signals ? { signals } : {}) })
        if (
          r.ok &&
          r.value.id === id &&
          r.value.digest === receiptDigest(this.org, id, start, bins, signals)
        )
          receipt = r.value.digest
      } catch {
        /* The rows remain durable if the receiver is offline. */
      }
      if (receipt) {
        this.db.transaction(() => {
          this.db.query(
            'UPDATE metric_queue SET delivered=?,receipt=? WHERE id=? AND start=?',
            now,
            receipt,
            id,
            start,
          )
          this.db.query('DELETE FROM metric_bins WHERE start=?', start)
          this.db.query('DELETE FROM metric_signals WHERE start=?', start)
          this.db.query('DELETE FROM metric_snapshots WHERE start=?', start)
        })
      } else {
        const wait = Math.min(3600000, 5000 * 2 ** Math.min(attempts, 10))
        this.db.query('UPDATE metric_queue SET next=?,attempts=attempts+1 WHERE start=?', now + wait, start)
      }
    }
    this.db.query('DELETE FROM metric_queue WHERE start<? AND receipt IS NOT NULL', now - 86400000 * 7)
    // The receiver keeps only a rolling 30 days. Expire unsent aggregates
    // after the same period to bound outage storage.
    this.db.query('DELETE FROM metric_queue WHERE start<?', now - 86400000 * 30)
    this.db.query('DELETE FROM metric_bins WHERE start<?', now - 86400000 * 30)
    this.db.query('DELETE FROM metric_signals WHERE start<?', now - 86400000 * 30)
    return this.status()
  }
}
