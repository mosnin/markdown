// A subscription stores only its position, the current frozen batch and its
// confirmation history. The durable project journal is the source. An idle
// subscription has no deadline and an empty project incurs no queue writes.
import { busKinds, topics } from '../shared/stream-events'
const names = (kinds: readonly string[]) => '(' + kinds.map((k) => "'" + k + "'").join(',') + ')'
const allowed = (prefix: string) => `${prefix}kind IN ${names(busKinds)}
 AND json_extract(${prefix}detail,'$.task') IS NOT NULL
 AND json_extract(${prefix}detail,'$.suite') IS NOT NULL`
export const busPredicate = allowed('')
export const indexedKinds = 'kind IN ' + names([...new Set(Object.values(topics).flat())])
export const streamTables = [
  `CREATE TABLE IF NOT EXISTS streams(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,
    destination TEXT NOT NULL,agent TEXT,topics TEXT NOT NULL,state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL,updated INTEGER NOT NULL,
    cursor INTEGER NOT NULL,first_seq INTEGER,delivered INTEGER NOT NULL DEFAULT 0,
    head TEXT,confirmed INTEGER,attempts INTEGER NOT NULL DEFAULT 0,reason TEXT,
    body TEXT,digest TEXT,ticket TEXT,due INTEGER)`,
  `CREATE INDEX IF NOT EXISTS stream_directory ON streams(project,state,id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS stream_bus ON streams(project)
    WHERE destination='admetos' AND state<>'retired'`,
  `CREATE INDEX IF NOT EXISTS stream_abandoned ON streams(due)
    WHERE destination='consumer' AND attempts>=8 AND state='active' AND due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS stream_clock ON streams(due)
    WHERE destination='admetos' AND state='active' AND due IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS stream_filters(
    project TEXT NOT NULL,kind TEXT NOT NULL,stream TEXT NOT NULL REFERENCES streams(id),
    PRIMARY KEY(project,kind,stream)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS stream_retarget ON streams(agent) WHERE agent IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS stream_receipts(
    stream TEXT NOT NULL REFERENCES streams(id),cursor INTEGER NOT NULL,receipt TEXT NOT NULL,
    PRIMARY KEY(stream,cursor)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS stream_feed ON events(project,kind,seq)
    WHERE private_to IS NULL AND ${indexedKinds}`,
  `CREATE INDEX IF NOT EXISTS bus_feed ON events(project,kind,seq)
    WHERE private_to IS NULL AND ${busPredicate}`,
  `CREATE TRIGGER IF NOT EXISTS stream_wake AFTER INSERT ON events
    WHEN NEW.private_to IS NULL AND NEW.project IS NOT NULL
    AND EXISTS(SELECT 1 FROM stream_filters WHERE project=NEW.project AND kind=NEW.kind)
    BEGIN
      UPDATE streams SET first_seq=NEW.seq,
        due=CASE WHEN state='active' THEN NEW.created+CASE WHEN destination='admetos' THEN 300 ELSE 0 END END
      WHERE id IN(SELECT stream FROM stream_filters WHERE project=NEW.project AND kind=NEW.kind)
        AND first_seq IS NULL AND state<>'retired'
        AND (destination<>'admetos' OR (${allowed('NEW.')}));
    END`,
]
