import type { Sql } from './storage'

// All types share the immutable, digest-checked revision ledger. An absent
// type means Markdown. Type, encoding and original filename do not change.
export const libraryTables = [
  `CREATE TABLE IF NOT EXISTS library_types(
  note TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),kind TEXT NOT NULL,format TEXT NOT NULL,filename TEXT NOT NULL,
  agent_type TEXT,first INTEGER NOT NULL DEFAULT 1 CHECK(first=1),
  FOREIGN KEY(note,first) REFERENCES notes(id,version) DEFERRABLE INITIALLY DEFERRED)`,
  `CREATE INDEX IF NOT EXISTS library_kinds ON library_types(project,kind,note)`,
  `CREATE TABLE IF NOT EXISTS library_folders(
  id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),parent TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,
  version INTEGER NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,
  UNIQUE(project,parent,name COLLATE NOCASE))`,
  `CREATE INDEX IF NOT EXISTS library_children ON library_folders(project,parent,id)`,
  `CREATE TABLE IF NOT EXISTS library_refs(
  id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),parent TEXT NOT NULL REFERENCES library_folders(id),target TEXT NOT NULL,
  version INTEGER NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,
  UNIQUE(project,parent,target))`,
  `CREATE INDEX IF NOT EXISTS library_parent ON library_refs(parent)`,
  `CREATE INDEX IF NOT EXISTS library_targets ON library_refs(project,target,parent)`,
  `CREATE INDEX IF NOT EXISTS library_browse ON library_refs(project,parent,updated DESC,id)`,
  `CREATE TABLE IF NOT EXISTS library_clock(project TEXT PRIMARY KEY, tick INTEGER NOT NULL)`,
  ...['notes', 'library_refs', 'library_folders'].flatMap((table) =>
    (table === 'notes' ? ['INSERT'] : ['INSERT', 'UPDATE', 'DELETE']).map((action) => {
      const row = action === 'DELETE' ? 'OLD' : 'NEW'
      return `CREATE TRIGGER IF NOT EXISTS library_tick_${table}_${action} AFTER ${action} ON ${table} WHEN ${row}.project IS NOT NULL BEGIN
    INSERT INTO library_clock(project,tick) VALUES(${row}.project,1) ON CONFLICT(project) DO UPDATE SET tick=tick+1; END`
    }),
  ),
]

export function startLibrary(db: Sql) {
  for (const sql of [...libraryTables, ...transferTables]) db.query(sql)
  if (db.query("SELECT 1 FROM meta WHERE id='library_v1'")[0]) return
  // Install the typed projection for future writes. Existing workspaces
  // have only Markdown notes. No content is recopied or re-embedded.
  db.query('DROP TRIGGER IF EXISTS find_note')
  db.query('DROP TRIGGER IF EXISTS words_for_note')
  db.query("INSERT INTO meta(id,value) VALUES('library_v1','true')")
}

export const transferTables = [
  `CREATE TABLE IF NOT EXISTS library_attributes(
   note TEXT PRIMARY KEY,details TEXT NOT NULL,first INTEGER NOT NULL DEFAULT 1 CHECK(first=1),
   FOREIGN KEY(note,first) REFERENCES notes(id,version) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS library_transfers(
   id TEXT PRIMARY KEY,actor TEXT NOT NULL,mode TEXT NOT NULL,project TEXT,version INTEGER,header TEXT NOT NULL,
   expires INTEGER NOT NULL,name TEXT,goal TEXT,want TEXT,chain TEXT,step INTEGER NOT NULL DEFAULT 0,received INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS library_timeout ON library_transfers(expires)`,
  `CREATE INDEX IF NOT EXISTS library_senders ON library_transfers(actor,expires)`,
  `CREATE TABLE IF NOT EXISTS library_selection(
   position INTEGER PRIMARY KEY AUTOINCREMENT,batch TEXT NOT NULL REFERENCES library_transfers(id) ON DELETE CASCADE,
   kind TEXT NOT NULL,target TEXT NOT NULL,UNIQUE(batch,kind,target))`,
  `CREATE INDEX IF NOT EXISTS selection_cursor ON library_selection(batch,position)`,
  `CREATE TABLE IF NOT EXISTS library_pages(batch TEXT NOT NULL REFERENCES library_transfers(id) ON DELETE CASCADE,step INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(batch,step))`,
  `CREATE TABLE IF NOT EXISTS library_relations(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),source TEXT NOT NULL,target TEXT NOT NULL,relation TEXT NOT NULL,comment TEXT NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(project,source,target,relation))`,
  `CREATE INDEX IF NOT EXISTS incoming_relation ON library_relations(project,target)`,
  `CREATE TRIGGER IF NOT EXISTS relation_added AFTER INSERT ON library_relations BEGIN
 INSERT INTO library_clock(project,tick) VALUES(NEW.project,1) ON CONFLICT(project) DO UPDATE SET tick=tick+1; END`,
  `CREATE TRIGGER IF NOT EXISTS relation_removed AFTER DELETE ON library_relations BEGIN
 INSERT INTO library_clock(project,tick) VALUES(OLD.project,1) ON CONFLICT(project) DO UPDATE SET tick=tick+1; END`,
]
