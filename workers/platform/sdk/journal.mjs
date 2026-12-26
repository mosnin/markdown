// Local recovery log. Only durable identities, input and output digests,
// phases and constrained status fields. Never write assignment text, an
// artifact, an exception message, a token or a transport body to disk.
import { openSync, closeSync, lstatSync, realpathSync } from 'node:fs'
import { resolve, dirname, basename, join } from 'node:path'
import { PoggleError } from './errors.mjs'

function requireThat(value, code = 'journal_inconsistent') {
  if (!value) throw new PoggleError(code)
}
function privateFile(path, create) {
  if (create) {
    try {
      closeSync(openSync(path, 'wx', 0o600))
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  const s = lstatSync(path)
  requireThat(
    s.isFile() && s.nlink === 1 && !(s.mode & 0o077) && (!process.getuid || s.uid === process.getuid()),
    'journal_permissions',
  )
}
function filename(path, create) {
  requireThat(
    typeof path === 'string' &&
      path.trim() &&
      !path.includes('\0') &&
      path !== ':memory:' &&
      !path.startsWith('file:'),
    'journal_path',
  )
  const p = resolve(path),
    dir = realpathSync(dirname(p))
  const s = lstatSync(dir)
  requireThat(!(s.mode & 0o022) && (!process.getuid || s.uid === process.getuid()), 'journal_directory')
  const base = join(dir, basename(p))
  privateFile(base, create)
  return base
}
const schema = `
 CREATE TABLE IF NOT EXISTS identity(v INTEGER PRIMARY KEY CHECK(v=1),scope TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS claims(
   id TEXT PRIMARY KEY,slots TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('request','mapped','done','dismissed')),
   created INTEGER NOT NULL,updated INTEGER NOT NULL,error TEXT,hints TEXT) STRICT;
 CREATE INDEX IF NOT EXISTS open_claims ON claims(phase,updated);
 CREATE TABLE IF NOT EXISTS jobs(
   session TEXT PRIMARY KEY,task TEXT NOT NULL,claim TEXT NOT NULL REFERENCES claims ON DELETE CASCADE,
   slot INTEGER NOT NULL,digest TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('assigned','running','prepared','done','dismissed')),
   report TEXT UNIQUE,action TEXT,expected TEXT,result TEXT,error TEXT,hints TEXT,updated INTEGER NOT NULL,
   UNIQUE(claim,slot)) STRICT;
 CREATE INDEX IF NOT EXISTS open_jobs ON jobs(phase,updated);
 `
const parse = JSON.parse,
  encode = JSON.stringify
const cfg = { allowExtension: false, defensive: true }
function output(row) {
  const { hints, expected, digest, slots, result, ...data } = row
  return { ...data, ...(result ? parse(result) : {}), ...(hints ? parse(hints) : {}) }
}
function overview(db, limit = 24) {
  requireThat(Number.isSafeInteger(limit) && limit > 0 && limit <= 256, 'invalid_limit')
  const openClaims = db
    .prepare("SELECT * FROM claims WHERE phase='request' ORDER BY updated LIMIT ?")
    .all(limit)
  const openJobs = db
    .prepare("SELECT * FROM jobs WHERE phase IN ('assigned','running','prepared') ORDER BY updated LIMIT ?")
    .all(limit)
  const history = db
    .prepare(
      "SELECT * FROM jobs WHERE phase IN ('done','dismissed') ORDER BY updated DESC,rowid DESC LIMIT ?",
    )
    .all(limit)
  return {
    v: 1,
    pending: db
      .prepare(
        "SELECT (SELECT count(*) FROM claims WHERE phase='request')+(SELECT count(*) FROM jobs WHERE phase IN ('assigned','running','prepared')) n",
      )
      .get().n,
    claims: openClaims.map(output),
    jobs: openJobs.map(output),
    recent: history.map(output),
  }
}
export async function inspectFleet(path, { limit } = {}) {
  let db
  try {
    const { DatabaseSync } = await import('node:sqlite')
    db = new DatabaseSync(filename(path, false), { ...cfg, readOnly: true })
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN;')
    requireThat(db.prepare('SELECT v FROM identity').get()?.v === 1)
    return overview(db, limit)
  } catch (e) {
    throw e instanceof PoggleError ? e : new PoggleError('journal_unavailable')
  } finally {
    db?.close()
  }
}

export async function openJournal(path, scope) {
  const { DatabaseSync } = await import('node:sqlite')
  let lock, db
  function close() {
    try {
      db?.close()
    } finally {
      lock?.close()
    }
  }
  try {
    const base = filename(path, true)
    // The OS releases the second database write lock even on SIGKILL.
    // A separate connection lets the actual journal commit each transition.
    privateFile(base + '.lock', true)
    lock = new DatabaseSync(base + '.lock', cfg)
    try {
      lock.exec('PRAGMA busy_timeout=0;BEGIN IMMEDIATE;')
    } catch {
      throw new PoggleError('runner_busy')
    }
    db = new DatabaseSync(base, cfg)
    db.exec(
      'PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;',
    )
    db.exec(schema)
    const statements = new Map()
    function sql(text) {
      if (!statements.has(text)) statements.set(text, db.prepare(text))
      return statements.get(text)
    }
    const update = (text, ...params) => requireThat(sql(text).run(...params).changes === 1)
    function tx(callback) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const v = callback()
        db.exec('COMMIT')
        return v
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    }
    sql('INSERT OR IGNORE INTO identity VALUES(1,?)').run(scope)
    requireThat(sql('SELECT scope FROM identity WHERE v=1').get()?.scope === scope, 'journal_scope')
    function complete(id, at) {
      sql(`UPDATE claims SET phase='done',updated=? WHERE id=? AND phase='mapped'
   AND NOT EXISTS(SELECT 1 FROM jobs WHERE claim=? AND phase NOT IN ('done','dismissed'))`).run(at, id, id)
    }
    // Commit simultaneous transitions together. Each Promise resolves only
    // after the FULL synchronous WAL commit. A failed group releases nobody.
    let pending = []
    function flush() {
      const group = pending
      pending = []
      try {
        tx(() => {
          for (const entry of group) entry.fn()
        })
        for (const entry of group) entry.resolve()
      } catch (e) {
        for (const entry of group) entry.reject(e)
      }
    }
    function commit(fn) {
      return new Promise((resolve, reject) => {
        pending.push({ fn, resolve, reject })
        if (pending.length === 1) setImmediate(flush)
      })
    }
    const job = (session) => sql('SELECT * FROM jobs WHERE session=?').get(session)
    return {
      close,
      job,
      openClaims: () =>
        sql("SELECT * FROM claims WHERE phase IN ('request','mapped') ORDER BY created,rowid").all(),
      openJobs: () =>
        sql(
          "SELECT * FROM jobs WHERE phase IN ('assigned','running','prepared') ORDER BY updated,rowid",
        ).all(),
      summary: () => overview(db),
      request(id, slots) {
        const now = Date.now()
        update(
          "INSERT INTO claims(id,slots,phase,created,updated) VALUES(?,?,'request',?,?)",
          id,
          encode(slots),
          now,
          now,
        )
      },
      map(id, leases) {
        const now = Date.now()
        tx(() => {
          update(
            "UPDATE claims SET phase=?,updated=?,error=NULL,hints=NULL WHERE id=? AND phase='request'",
            leases.length ? 'mapped' : 'done',
            now,
            id,
          )
          for (const { session, task, slot, digest } of leases)
            update(
              "INSERT INTO jobs(session,task,claim,slot,digest,phase,updated) VALUES(?,?,?,?,?,'assigned',?)",
              session,
              task,
              id,
              slot,
              digest,
              now,
            )
        })
      },
      start(session, phase) {
        return commit(() =>
          update(
            "UPDATE jobs SET phase='running',error=NULL,hints=NULL,updated=? WHERE session=? AND phase=?",
            Date.now(),
            session,
            phase,
          ),
        )
      },
      prepare(session, report, action, expected) {
        return commit(() =>
          update(
            "UPDATE jobs SET phase='prepared',report=?,action=?,expected=?,updated=? WHERE session=? AND phase='running'",
            report,
            action,
            encode(expected),
            Date.now(),
            session,
          ),
        )
      },
      finish(session, result) {
        const now = Date.now()
        return commit(() => {
          const { claim } = job(session)
          update(
            "UPDATE jobs SET phase='done',result=?,error=NULL,hints=NULL,updated=? WHERE session=? AND phase='prepared'",
            encode(result),
            now,
            session,
          )
          complete(claim, now)
        })
      },
      note(which, id, error, hints) {
        const target = which === 'job' ? 'jobs' : 'claims',
          field = which === 'job' ? 'session' : 'id'
        update(
          `UPDATE ${target} SET error=?,hints=coalesce(?,hints),updated=? WHERE ${field}=? AND phase NOT IN ('done','dismissed')`,
          error,
          hints && Object.keys(hints).length ? encode(hints) : null,
          Date.now(),
          id,
        )
      },
      dismiss(which, id, review) {
        const now = Date.now()
        if (which === 'claim')
          update(
            "UPDATE claims SET phase='dismissed',updated=?,error=? WHERE id=? AND phase='request'",
            now,
            review,
            id,
          )
        else
          tx(() => {
            const claim = job(id)?.claim
            update(
              "UPDATE jobs SET phase='dismissed',updated=?,error=? WHERE session=? AND phase IN ('assigned','running','prepared')",
              now,
              review,
              id,
            )
            complete(claim, now)
          })
      },
      prune() {
        sql(
          `DELETE FROM claims WHERE id IN(SELECT id FROM claims WHERE phase IN ('done','dismissed') ORDER BY updated DESC,rowid DESC LIMIT -1 OFFSET 512)`,
        ).run()
      },
    }
  } catch (e) {
    close()
    throw e instanceof PoggleError ? e : new PoggleError('journal_unavailable')
  }
}
