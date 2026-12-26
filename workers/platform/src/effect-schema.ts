// Expectations are immutable. Retiring disables future probes and fresh
// attestations without rewriting the history of a verification run.
export const effectTables = [
  `CREATE TABLE IF NOT EXISTS effects(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,claim TEXT NOT NULL,digest TEXT NOT NULL,
    source TEXT NOT NULL,author TEXT NOT NULL,created INTEGER NOT NULL,ttl INTEGER NOT NULL,daily INTEGER NOT NULL,
    retired INTEGER,retired_by TEXT,session_only INTEGER NOT NULL DEFAULT 0,
    latest TEXT,head TEXT,number INTEGER NOT NULL DEFAULT 0,negative INTEGER NOT NULL DEFAULT 0,
    day TEXT,used INTEGER NOT NULL DEFAULT 0,available INTEGER,ticket TEXT,lease INTEGER)`,
  `CREATE INDEX IF NOT EXISTS effect_list ON effects(project,retired,created DESC,id)`,
  `CREATE TABLE IF NOT EXISTS effect_checks(
    id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),rule TEXT NOT NULL REFERENCES effects(id),
    number INTEGER NOT NULL,session TEXT REFERENCES sessions(id),task TEXT REFERENCES tasks(id),
    actor TEXT NOT NULL,result TEXT NOT NULL,at INTEGER NOT NULL,until_at INTEGER NOT NULL,digest TEXT NOT NULL,record TEXT NOT NULL,
    UNIQUE(rule,number))`,
  `CREATE INDEX IF NOT EXISTS effect_task ON effect_checks(task) WHERE task IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS effect_history ON effect_checks(project,at DESC)`,
  `CREATE INDEX IF NOT EXISTS effect_assignments ON effect_checks(session,rule) WHERE session IS NOT NULL`,
]
