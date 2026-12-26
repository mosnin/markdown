import type { Sql } from './storage'

// The FTS table has no content column. It holds term postings. Retrieval joins
// stable record IDs back to the current, authorized version in the same read.
export const searchCapacity = 8192
const add = (source: string, values: string) => `
 INSERT INTO search_docs(project,kind,ref,part,revision,label)
 VALUES(NEW.project,'${source}',${values},${source === 'entry' ? 'NEW.kind' : 'NEW.title'});`
const remove = (kind: string, ref: string) =>
  `DELETE FROM search_docs WHERE kind='${kind}' AND ref=${ref} AND project=NEW.project;`
export const searchTables = [
  `CREATE TABLE IF NOT EXISTS search_docs(
   id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,part INTEGER NOT NULL,revision INTEGER NOT NULL,label TEXT NOT NULL,
   UNIQUE(project,kind,ref,part))`,
  `CREATE INDEX IF NOT EXISTS docs_recency ON search_docs(project,kind,id DESC)`,
  `CREATE INDEX IF NOT EXISTS docs_sources ON search_docs(project,id DESC) WHERE kind IN ('note','file','agent','skill')`,
  `CREATE INDEX IF NOT EXISTS docs_exact ON search_docs(project,label COLLATE NOCASE,id DESC)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS project_terms USING fts5(project,kind,title,body,content='',contentless_delete=1,prefix='1 2',tokenize='unicode61 remove_diacritics 2')`,
  `CREATE TABLE IF NOT EXISTS search_scan(kind TEXT PRIMARY KEY,pos INTEGER NOT NULL,until_row INTEGER NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS find_task AFTER INSERT ON tasks BEGIN ${add('task', 'NEW.id,0,1')} END`,
  `CREATE TRIGGER IF NOT EXISTS edit_task_terms AFTER UPDATE OF title,brief,acceptance ON tasks
 WHEN NEW.title<>OLD.title OR NEW.brief<>OLD.brief OR NEW.acceptance<>OLD.acceptance
 BEGIN ${remove('task', 'NEW.id')} ${add('task', 'NEW.id,0,1')} END`,
  `CREATE TRIGGER IF NOT EXISTS find_note AFTER INSERT ON notes WHEN NEW.project IS NOT NULL BEGIN
   DELETE FROM search_docs WHERE project=NEW.project AND kind IN ('note','file','skill','agent') AND ref=NEW.id;
   INSERT INTO search_docs(project,kind,ref,part,revision,label)
   VALUES(NEW.project,coalesce((SELECT kind FROM library_types WHERE note=NEW.id),'note'),NEW.id,0,NEW.version,NEW.title);
   END`,
  `CREATE TRIGGER IF NOT EXISTS find_log AFTER INSERT ON log_segments BEGIN ${add('entry', 'NEW.session,NEW.seq,1')} END`,
  `CREATE TRIGGER IF NOT EXISTS forget_log AFTER DELETE ON log_segments BEGIN
   DELETE FROM search_docs WHERE kind='entry' AND project=OLD.project AND ref=OLD.session AND part=OLD.seq; END`,
  `CREATE TRIGGER IF NOT EXISTS words_for_task AFTER INSERT ON search_docs WHEN NEW.kind='task' BEGIN
   INSERT INTO project_terms(rowid,project,kind,title,body)
   SELECT NEW.id,project,NEW.kind,title,brief||' '||acceptance FROM tasks WHERE id=NEW.ref AND project=NEW.project;END`,
  `CREATE TRIGGER IF NOT EXISTS words_for_note AFTER INSERT ON search_docs WHEN NEW.kind IN ('note','file','skill','agent') BEGIN
   INSERT INTO project_terms(rowid,project,kind,title,body)
   SELECT NEW.id,project,NEW.kind,title,body FROM notes WHERE id=NEW.ref AND version=NEW.revision AND project=NEW.project;END`,
  `CREATE TRIGGER IF NOT EXISTS words_for_log AFTER INSERT ON search_docs WHEN NEW.kind='entry' BEGIN
   INSERT INTO project_terms(rowid,project,kind,title,body)
   SELECT NEW.id,project,NEW.kind,kind||' '||paths,content FROM log_segments WHERE session=NEW.ref AND seq=NEW.part AND project=NEW.project; END`,
  `CREATE TRIGGER IF NOT EXISTS forget_terms AFTER DELETE ON search_docs BEGIN DELETE FROM project_terms WHERE rowid=OLD.id; END`,
]
searchTables.push(
  `CREATE TABLE IF NOT EXISTS semantic_projects(
    project TEXT PRIMARY KEY REFERENCES projects(id),version INTEGER NOT NULL,enabled INTEGER NOT NULL,agents INTEGER NOT NULL,
    daily INTEGER NOT NULL,due INTEGER,attempts INTEGER NOT NULL DEFAULT 0,updated INTEGER,size INTEGER NOT NULL DEFAULT 0,epoch INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS semantic_schedule ON semantic_projects(due) WHERE due IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS semantic_usage(
    project TEXT NOT NULL,day TEXT NOT NULL,documents INTEGER NOT NULL DEFAULT 0,queries INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project,day))`,
  `CREATE INDEX IF NOT EXISTS semantic_day ON semantic_usage(day)`,
  `CREATE TABLE IF NOT EXISTS semantic_vectors(
    doc INTEGER PRIMARY KEY REFERENCES search_docs(id) ON DELETE CASCADE,project TEXT NOT NULL,vector TEXT)`,
  `CREATE INDEX IF NOT EXISTS semantic_shard ON semantic_vectors(project,doc)`,
  `CREATE INDEX IF NOT EXISTS semantic_queue ON semantic_vectors(project,doc) WHERE vector IS NULL`,
  `CREATE TRIGGER IF NOT EXISTS count_vector AFTER INSERT ON semantic_vectors BEGIN
   UPDATE semantic_projects SET size=size+1 WHERE project=NEW.project; END`,
  `CREATE TRIGGER IF NOT EXISTS queue_document AFTER INSERT ON search_docs
   WHEN NEW.kind='note' AND EXISTS(SELECT 1 FROM semantic_projects WHERE project=NEW.project AND enabled=1) BEGIN
   INSERT INTO semantic_vectors(doc,project) VALUES(NEW.id,NEW.project);
   DELETE FROM semantic_vectors WHERE doc=(SELECT doc FROM semantic_vectors WHERE project=NEW.project ORDER BY doc LIMIT 1)
     AND (SELECT size FROM semantic_projects WHERE project=NEW.project)>${searchCapacity};
   UPDATE semantic_projects SET due=1 WHERE project=NEW.project AND due IS NULL;END`,
  `CREATE TRIGGER IF NOT EXISTS resume_indexing AFTER UPDATE OF status ON projects WHEN NEW.status='active' BEGIN
   UPDATE semantic_projects SET due=1 WHERE project=NEW.id AND enabled=1; END`,
  `CREATE TRIGGER IF NOT EXISTS remove_vector AFTER DELETE ON semantic_vectors BEGIN
   UPDATE semantic_projects SET size=size-1,epoch=epoch+1 WHERE project=OLD.project; END`,
)
const tables = {
  task: ['tasks', 'id,0,1,title', ''],
  note: [
    'notes',
    'id,0,version,title',
    'AND project IS NOT NULL AND version=(SELECT max(n.version) FROM notes n WHERE n.id=s.id)',
  ],
  entry: ['log_segments', 'session,seq,1,kind', ''],
} as const
export function startSearch(db: Sql) {
  if (db.query("SELECT 1 FROM meta WHERE id='search_v1'")[0]) return
  for (const [kind, [name]] of Object.entries(tables)) {
    db.query(`INSERT INTO search_scan SELECT ?,0,max(rowid) FROM ${name} HAVING max(rowid)>0`, kind)
  }
  db.query("INSERT INTO meta(id,value) VALUES('search_v1','true')")
  scanSearch(db)
}
// Existing tenants are indexed in capped rowid windows. Triggers cover new
// rows synchronously and newer versions always beat an old backfill window.
export function scanSearch(db: Sql) {
  const s = db.query('SELECT * FROM search_scan ORDER BY rowid LIMIT 1')[0]
  if (!s) return
  const [source, fields, where] = tables[s.kind as keyof typeof tables]
  const size = s.kind === 'note' ? 32 : 128
  const { last } = db.query(
    `SELECT max(rowid) last FROM (SELECT rowid FROM ${source} WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?)`,
    s.pos,
    s.until_row,
    size,
  )[0]!
  if (last)
    db.query(
      `INSERT OR IGNORE INTO search_docs(project,kind,ref,part,revision,label)
  SELECT project,?,${fields} FROM ${source} s WHERE rowid>? AND rowid<=? ${where}`,
      s.kind,
      s.pos,
      last,
    )
  if (!last || last >= s.until_row) db.query('DELETE FROM search_scan WHERE kind=?', s.kind)
  else db.query('UPDATE search_scan SET pos=? WHERE kind=?', last, s.kind)
}
