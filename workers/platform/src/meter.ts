import type { Sql } from './storage'

// Workspace facts come from the same transaction as the work. Rolling
// back a command or replaying a receipt cannot increment these counters.
const eventNames = {
  'work.planned': 'planned',
  'session.started': 'claims',
  'session.expired': 'expired',
  'work.handoff': 'handoffs',
  'work.blocked': 'blocks',
  'work.review': 'reviewEntries',
  'work.accepted': 'autoAccepted',
  'review.accept': 'reviewAccepted',
  'review.return': 'returned',
  'work.reopen': 'retries',
  'work.reopened': 'requeued',
  'verification.pass': 'passed',
  'verification.fail': 'failed',
  'verification.hold': 'held',
  'reproduction.started': 'witnesses',
  'reproduction.expired': 'witnessExpired',
  'reproduction.matched': 'matched',
  'reproduction.mismatch': 'mismatch',
  'reproduction.unresolved': 'unresolved',
  'workflow.started': 'launched',
  'workflow.complete': 'completed',
  'workflow.cancelled': 'cancelled',
  'workflow.invalidated': 'invalidated',
  'workflow.held': 'paused',
  'tool.pending': 'toolRequests',
  'tool.approved': 'toolApproved',
  'tool.rejected': 'toolRejected',
  'tool.started': 'toolStarted',
  'tool.reported': 'toolReported',
  'tool.unknown': 'toolUnknown',
  'tool.confirmed': 'toolConfirmed',
  'tool.no_effect': 'toolNoEffect',
  'rollout.halted': 'rolloutHalted',
  'change.promote': 'promoted',
  'change.undone': 'undo',
  'stream.held': 'deliveryHolds',
  'effect.verified': 'effectsVerified',
  'effect.refuted': 'effectsRefuted',
  'processor.finished': 'builtinsFinished',
  'processor.blocked': 'builtinsBlocked',
  'reader.reserved': 'readerStarted',
  'reader.completed': 'readerCompleted',
  'reader.blocked': 'readerBlocked',
  'reader.timeout': 'readerTimeouts',
  'effect.unknown': 'effectsUnknown',
} as const
// Keep write amplification constant per minute on the normal path.
// Enroll the window once. The existing time indexes are the source of
// truth for current events and actual incremental expense settlements.
function enroll(name: string, table: string, at: string, predicate = '1') {
  const start = `((${at}/60000)*60000)`
  return `CREATE TRIGGER IF NOT EXISTS meter_enroll_${name} AFTER INSERT ON ${table}
 WHEN NOT EXISTS(SELECT 1 FROM metric_queue WHERE start=${start}) AND (${predicate})
 BEGIN INSERT INTO metric_queue(start,id,next) VALUES(${start},lower(hex(randomblob(16))),${start}+60000); END`
}

export const metricTables = [
  `CREATE TABLE IF NOT EXISTS metric_queue (
   start INTEGER PRIMARY KEY,id TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
   next INTEGER NOT NULL, receipt TEXT,delivered INTEGER)`,
  `CREATE INDEX IF NOT EXISTS minute_due ON metric_queue(next) WHERE receipt IS NULL`,
  `CREATE TABLE IF NOT EXISTS metric_signals(start INTEGER NOT NULL,name TEXT NOT NULL,count INTEGER NOT NULL,
    PRIMARY KEY(start,name))`,
  // Pre-upgrade pending v1 windows have no marker. Never rewrite an
  // aggregate that the server might have persisted before a lost reply.
  `CREATE TABLE IF NOT EXISTS metric_snapshots(start INTEGER PRIMARY KEY REFERENCES metric_queue(start) ON DELETE CASCADE, frozen TEXT)`,
  `CREATE TRIGGER IF NOT EXISTS meter_snapshot AFTER INSERT ON metric_queue
 BEGIN INSERT INTO metric_snapshots(start) VALUES(NEW.start); END`,
  enroll('counters', 'metric_signals', 'NEW.start'),
]
const upsert = ' ON CONFLICT(start,name) DO UPDATE SET count=count+excluded.count;'
const account = (at: string, name: string, n = '1') =>
  `INSERT INTO metric_signals VALUES((${at}/60000)*60000,${name},${n})${upsert}`
export const metricTriggers = [
  'DROP TRIGGER IF EXISTS meter_enroll_events',
  'DROP TRIGGER IF EXISTS meter_enroll_events_v2',
  'DROP TRIGGER IF EXISTS meter_enroll_events_v3',
  enroll(
    'events_v4',
    'events',
    'NEW.created',
    `NEW.project IS NOT NULL AND NEW.private_to IS NULL AND NEW.kind IN (${Object.keys(eventNames)
      .map((name) => `'${name}'`)
      .join(',')})`,
  ),
  enroll('expenses', 'expenses', 'NEW.at', 'NEW.at IS NOT NULL'),
  `CREATE TRIGGER IF NOT EXISTS meter_workflow_skips AFTER UPDATE OF skipped ON workflows WHEN NEW.skipped>OLD.skipped
 BEGIN ${account('NEW.updated', "'skipped'", 'NEW.skipped-OLD.skipped')} END`,
  `CREATE TRIGGER IF NOT EXISTS meter_missing AFTER INSERT ON deliveries WHEN NEW.expense IS NULL
 BEGIN ${account('(SELECT created FROM runs WHERE id=NEW.run)', "'missingUsage'")} END`,
  `CREATE TRIGGER IF NOT EXISTS meter_audio AFTER INSERT ON voice_meter
 BEGIN ${account('NEW.created', "'audioSeconds'", 'NEW.seconds')} END`,
]
export function measure(
  db: Sql,
  now: number,
  name:
    | 'readerNoMatch'
    | 'readerUnknown'
    | 'readerApproved'
    | 'readerReturned'
    | 'readerInputTokens'
    | 'readerOutputTokens'
    | 'readerMicros'
    | 'readerElapsedMs'
    | 'indexInputs'
    | 'queryInputs'
    | 'embeddingErrors'
    | 'receiverReports'
    | 'busConfirmed'
    | 'deliveryRetries'
    | 'incidentsOpened'
    | 'incidentsAcknowledged'
    | 'incidentsResolved'
    | 'incidentsRecovered'
    | 'incidentsStopped',
  n = 1,
) {
  db.query('INSERT INTO metric_signals VALUES(?,?,?)' + upsert, Math.floor(now / 60000) * 60000, name, n)
}

export function windowFacts(db: Sql, start: number, freeze = false): Record<string, number> {
  const mark = db.query('SELECT frozen FROM metric_snapshots WHERE start=?', start)[0]
  if (!mark) return {}
  if (mark.frozen) return JSON.parse(mark.frozen)
  const counts: Record<string, number> = Object.fromEntries(
    db.query('SELECT name,count FROM metric_signals WHERE start=?', start).map((x) => [x.name, x.count]),
  )
  // Telemetry may run independently of the work database (v1 traffic only).
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='events'")[0]) {
    const end = start + 60000
    const rows = db.query(
      `SELECT kind, sum(CASE
      WHEN kind IN ('work.planned','work.reopened') THEN json_extract(detail,'$.count')
      WHEN kind='workflow.invalidated' THEN json_extract(detail,'$.runs')
      ELSE 1 END) n, sum(CASE WHEN kind IN ('verification.pass','verification.fail','verification.hold')
        THEN json_extract(detail,'$.task') IS NOT NULL ELSE 0 END) submitted
     FROM events INDEXED BY event_time
     WHERE created>=? AND created<? AND project IS NOT NULL AND private_to IS NULL
     GROUP BY kind`,
      start,
      end,
    )
    for (const row of rows) {
      const k = eventNames[row.kind as keyof typeof eventNames]
      if (typeof k === 'string') counts[k] = row.n
      if (row.submitted) counts.submissions = (counts.submissions || 0) + row.submitted
    }
    if (counts.submissions) counts.missingUsage ??= 0
    const sum = db.query(
      'SELECT sum(tokens) tokens,sum(cents) cents FROM expenses INDEXED BY expense_time WHERE at>=? AND at<?',
      start,
      end,
    )[0]!
    if (sum.tokens != null) {
      counts.tokens = sum.tokens
      counts.cents = sum.cents
    }
  }
  const facts = Object.fromEntries(
    Object.keys(counts)
      .sort()
      .map((k) => [k, counts[k]!]),
  )
  if (freeze) db.query('UPDATE metric_snapshots SET frozen=? WHERE start=?', JSON.stringify(facts), start)
  return facts
}
