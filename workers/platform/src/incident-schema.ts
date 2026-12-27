// A reserved private audience, never a project or a personal actor ID.
export const monitorAudience = '!workspace-monitor'

export const incidentTables = [
  `CREATE TABLE IF NOT EXISTS objective_rules(
     kind TEXT PRIMARY KEY, family TEXT NOT NULL, enabled INTEGER NOT NULL, version INTEGER NOT NULL,
     config TEXT NOT NULL, updated INTEGER NOT NULL, since INTEGER NOT NULL, author TEXT NOT NULL,
     track TEXT, due INTEGER)`,
  `CREATE TABLE IF NOT EXISTS incidents(
     seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
     version INTEGER NOT NULL, revision INTEGER NOT NULL, definition TEXT NOT NULL, opened INTEGER NOT NULL,
     first TEXT NOT NULL, peak TEXT NOT NULL, last_bad TEXT NOT NULL, breaches INTEGER NOT NULL,
     acknowledged INTEGER, acknowledger TEXT, ended INTEGER, ending TEXT, reason TEXT, closer TEXT, final TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_incident ON incidents(kind) WHERE ended IS NULL`,
  `CREATE INDEX IF NOT EXISTS incident_history ON incidents(ended) WHERE ended IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS unconfirmed_minute ON metric_queue(start) WHERE receipt IS NULL`,
]
