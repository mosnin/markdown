// Definitions are immutable. Activating a revision grants a finite project
// instruction, never a credential. The clock, launch and tasks commit together.
export const workflowTables = [
  `CREATE TABLE IF NOT EXISTS workflows(
 id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,kind TEXT NOT NULL,
 watched TEXT,revision INTEGER NOT NULL,version INTEGER NOT NULL,state TEXT NOT NULL,
 author TEXT NOT NULL,activated_by TEXT,updated INTEGER NOT NULL,created INTEGER NOT NULL,
 started INTEGER NOT NULL DEFAULT 0,allowed INTEGER NOT NULL,parallel INTEGER NOT NULL,
 due INTEGER,reason TEXT,skipped INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS workflow_directory ON workflows(project,updated DESC,id)`,
  `CREATE INDEX IF NOT EXISTS workflow_watcher ON workflows(project,watched,state) WHERE watched IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS workflow_clock ON workflows(due,id) WHERE due IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS workflow_versions(
 workflow TEXT NOT NULL REFERENCES workflows(id),revision INTEGER NOT NULL,definition TEXT NOT NULL,
 pins TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,author TEXT NOT NULL,PRIMARY KEY(workflow,revision))`,
  `CREATE TABLE IF NOT EXISTS workflow_runs(
 id TEXT PRIMARY KEY,workflow TEXT NOT NULL,revision INTEGER NOT NULL,project TEXT NOT NULL,number INTEGER NOT NULL,
 occurrence TEXT NOT NULL,input TEXT NOT NULL,started INTEGER NOT NULL,nominal INTEGER NOT NULL,
 actor TEXT NOT NULL,approver TEXT NOT NULL,origin_task TEXT,origin_run TEXT,
 total INTEGER NOT NULL,accepted INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'running',finished INTEGER,reason TEXT,
 UNIQUE(workflow,revision,occurrence),UNIQUE(workflow,revision,number),
 FOREIGN KEY(workflow,revision) REFERENCES workflow_versions(workflow,revision))`,
  `CREATE INDEX IF NOT EXISTS workflow_active ON workflow_runs(workflow,state)`,
  `CREATE INDEX IF NOT EXISTS workflow_timeline ON workflow_runs(workflow,started DESC,id)`,
  `CREATE TABLE IF NOT EXISTS workflow_capacity(
    instance TEXT PRIMARY KEY REFERENCES workflow_runs(id),stamp TEXT NOT NULL,record TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS workflow_steps(
 task TEXT PRIMARY KEY REFERENCES tasks(id),instance TEXT NOT NULL REFERENCES workflow_runs(id),step TEXT NOT NULL,
 position INTEGER NOT NULL, UNIQUE(instance,position))`,
  `CREATE TABLE IF NOT EXISTS workflow_inbox(
 workflow TEXT NOT NULL REFERENCES workflows(id),task TEXT NOT NULL,run TEXT NOT NULL,received INTEGER NOT NULL,
 PRIMARY KEY(workflow,run))`,
  `CREATE INDEX IF NOT EXISTS workflow_fifo ON workflow_inbox(workflow,received)`,
  // Only a normal task can fire an acceptance trigger. Never recurse from
  // generated work. Fetch the actual passing record again at delivery.
  `DROP TRIGGER IF EXISTS workflow_receive`,
  `CREATE TRIGGER IF NOT EXISTS workflow_receive_v2 AFTER UPDATE OF state ON tasks
 WHEN NEW.state='accepted' AND OLD.state<>'accepted' AND NEW.suite IS NOT NULL
 AND NEW.result IS NOT NULL AND EXISTS(SELECT 1 FROM workflows WHERE project=NEW.project AND watched=NEW.suite AND state='active')
 AND NOT EXISTS(SELECT 1 FROM workflow_steps WHERE task=NEW.id) BEGIN
 INSERT OR IGNORE INTO workflow_inbox SELECT w.id,NEW.id,NEW.result,NEW.updated FROM workflows w
 WHERE project=NEW.project AND watched=NEW.suite AND state='active' AND
 (SELECT count(*) FROM workflow_inbox i WHERE i.workflow=w.id)<256;
 UPDATE workflows SET skipped=skipped+1,reason='queue_full',updated=NEW.updated WHERE project=NEW.project AND watched=NEW.suite AND state='active'
 AND NOT EXISTS(SELECT 1 FROM workflow_inbox i WHERE i.workflow=workflows.id AND i.run=NEW.result);
 UPDATE workflows SET due=NEW.updated WHERE project=NEW.project AND watched=NEW.suite AND state='active' AND due IS NULL;
 END`,
  `CREATE TRIGGER IF NOT EXISTS workflow_progress AFTER UPDATE OF state ON tasks
 WHEN NEW.state='accepted' AND OLD.state<>'accepted' AND NEW.result IS NOT NULL
 AND EXISTS(SELECT 1 FROM workflow_steps WHERE task=NEW.id)
 BEGIN UPDATE workflow_runs SET accepted=accepted+1,
 finished=CASE WHEN accepted+1=total THEN NEW.updated END,
 state=CASE WHEN accepted+1=total THEN 'complete' ELSE 'running' END
 WHERE id=(SELECT instance FROM workflow_steps WHERE task=NEW.id) AND state='running'; END`,
  `CREATE TRIGGER IF NOT EXISTS workflow_cancel AFTER UPDATE OF state ON tasks
 WHEN NEW.state='cancelled' AND OLD.state<>'cancelled' AND EXISTS(SELECT 1 FROM workflow_steps WHERE task=NEW.id)
 BEGIN UPDATE workflow_runs SET state='cancelled',reason=NEW.reason,finished=NEW.updated,accepted=0
 WHERE id=(SELECT instance FROM workflow_steps WHERE task=NEW.id) AND state<>'cancelled'; END`,
  `CREATE TRIGGER IF NOT EXISTS workflow_wake AFTER UPDATE OF state ON workflow_runs
 WHEN OLD.state='running' AND NEW.state<>'running' BEGIN
 UPDATE workflows SET due=NEW.finished WHERE id=NEW.workflow AND state='active' AND kind='accepted'
 AND EXISTS(SELECT 1 FROM workflow_inbox i WHERE i.workflow=NEW.workflow); END`,
]
