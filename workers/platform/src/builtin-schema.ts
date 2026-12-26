import { builtinSkill } from '../shared/builtin'
// Only pinned workflow steps can own this queue. A waiting step has no
// deadline until its last dependency commits, even after a restart.
const ready = (r: string) => `${r}.state='queued' AND ${r}.unmet=0 AND ${r}.attempts<${r}.max_attempts`
export const builtinTables = [
  `CREATE TABLE IF NOT EXISTS processors(
    task TEXT PRIMARY KEY REFERENCES tasks(id), project TEXT NOT NULL REFERENCES projects(id),
    config TEXT NOT NULL, due INTEGER, reason TEXT, last TEXT, summary TEXT)`,
  `CREATE INDEX IF NOT EXISTS processor_clock ON processors(due,task) WHERE due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS processor_project ON processors(project,task)`,
  `CREATE TABLE IF NOT EXISTS processor_usage(day TEXT PRIMARY KEY,starts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS processor_gate(id INTEGER PRIMARY KEY CHECK(id=1),resume INTEGER)`,
  `INSERT OR IGNORE INTO processor_gate(id,resume) VALUES(1,NULL)`,
  `CREATE TRIGGER IF NOT EXISTS processor_state AFTER UPDATE OF unmet,state,attempts,ready_at ON tasks
 WHEN NEW.skill='${builtinSkill}' AND (
   OLD.state<>NEW.state OR NEW.unmet<>OLD.unmet OR NEW.attempts<>OLD.attempts OR NEW.ready_at<>OLD.ready_at)
 BEGIN
 UPDATE processors SET due=CASE WHEN ${ready('NEW')} AND EXISTS(SELECT 1 FROM projects WHERE id=NEW.project AND status='active') THEN NEW.ready_at END,
 reason=CASE WHEN NEW.state='queued' AND OLD.state='queued' THEN reason END
 WHERE task=NEW.id;
 END`,
  `CREATE TRIGGER IF NOT EXISTS processor_pause AFTER UPDATE OF status ON projects WHEN NEW.status<>OLD.status BEGIN
 UPDATE processors SET due=CASE WHEN NEW.status='active' THEN (SELECT ready_at FROM tasks t WHERE t.id=processors.task AND ${ready('t')}) END
 WHERE project=NEW.id AND (due IS NOT NULL OR NEW.status='active');END`,
]
export const processorClock = `(SELECT max(resume,(SELECT min(due) FROM processors WHERE due IS NOT NULL)) FROM processor_gate WHERE id=1)`
