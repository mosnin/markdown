// Node 24+ reference receiver. Host chooses the file, workspace and project.
// Never derive the database path or execute a query from event contents.
import { digestJson } from '../shared/attest.ts'
const check = (value) => {
  if (!value) throw Error('Invalid Poggle inbox event or scope.')
}
export async function openInbox({ path, org, project }) {
  check(
    typeof path === 'string' &&
      path.trim() &&
      path !== ':memory:' &&
      /^[\w-]{2,128}$/.test(org) &&
      /^[\w-]{2,128}$/.test(project),
  )
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, { allowExtension: false, defensive: true })
  try {
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS poggle_inbox(
        org TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL,
        body TEXT, first_stream TEXT NOT NULL, received INTEGER NOT NULL, processed INTEGER,
        PRIMARY KEY(org,project,id),UNIQUE(org,project,seq));
      CREATE INDEX IF NOT EXISTS poggle_pending ON poggle_inbox(org,project,seq) WHERE processed IS NULL;`)
    const put = db.prepare(
      `INSERT INTO poggle_inbox VALUES(?,?,?,?,?,?,?,?,NULL) ON CONFLICT(org,project,id) DO NOTHING`,
    )
    const seen = db.prepare('SELECT seq,digest FROM poggle_inbox WHERE org=? AND project=? AND id=?')
    const list = db.prepare(
      'SELECT body FROM poggle_inbox WHERE org=? AND project=? AND processed IS NULL ORDER BY seq LIMIT ?',
    )
    const done = db.prepare(
      `UPDATE poggle_inbox SET processed=coalesce(processed,?),body=NULL WHERE org=? AND project=? AND id=? RETURNING id`,
    )
    const transaction = (fn) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    return {
      async receive({ batch, digest, signal }) {
        const copy = structuredClone(batch)
        check(
          copy?.v === 1 &&
            copy.project === project &&
            /^sub_[a-f0-9]{32}$/.test(copy.stream) &&
            Array.isArray(copy.events) &&
            copy.events.length >= 1 &&
            copy.events.length <= 16 &&
            copy.cursor === copy.events.at(-1).seq &&
            (await digestJson(copy)) === digest,
        )
        const rows = await Promise.all(
          copy.events.map(async (e, i) => {
            check(
              /^[0-9A-HJKMNP-TV-Z]{26}$/.test(e.id) &&
                Number.isSafeInteger(e.seq) &&
                e.seq > (i ? copy.events[i - 1].seq : 0) &&
                typeof e.kind === 'string' &&
                typeof e.ref === 'string',
            )
            return { e, body: JSON.stringify(e), hash: await digestJson(e) }
          }),
        )
        signal?.throwIfAborted()
        return transaction(() =>
          rows.map(({ e, body, hash }) => {
            const inserted = put.run(org, project, e.id, e.seq, hash, body, copy.stream, Date.now())
            if (!inserted.changes) {
              const old = seen.get(org, project, e.id)
              check(old.seq === e.seq && old.digest === hash)
            }
            return e.id
          }),
        )
      },
      pending(limit = 16) {
        check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 256)
        return list.all(org, project, limit).map((r) => JSON.parse(r.body))
      },
      processed(ids) {
        check(Array.isArray(ids) && ids.length > 0 && ids.length <= 256)
        return transaction(() =>
          ids.map((id) => {
            check(done.get(Date.now(), org, project, id))
            return id
          }),
        )
      },
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}
