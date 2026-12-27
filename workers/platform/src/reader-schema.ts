import { readerSkill } from '../shared/reading'
const ready = (r: string) => `${r}.state='queued' AND ${r}.unmet=0 AND ${r}.attempts=0`
// A dispatch is recorded before inference. There is no automatic retry of a
// provider request. A host restart only settles the existing reservation.
export const readerTables = [
  `CREATE TABLE IF NOT EXISTS reader_jobs(
    task TEXT PRIMARY KEY REFERENCES tasks(id),project TEXT NOT NULL REFERENCES projects(id),
    rule TEXT NOT NULL, generation INTEGER NOT NULL, due INTEGER, reason TEXT, last TEXT, summary TEXT)`,
  `CREATE INDEX IF NOT EXISTS reader_due ON reader_jobs(due,task) WHERE due IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS reader_project ON reader_jobs(project,task)`,
  `CREATE TABLE IF NOT EXISTS reader_sponsors(
    task TEXT NOT NULL REFERENCES reader_jobs(task),actor TEXT NOT NULL,PRIMARY KEY(task,actor))`,
  `CREATE TABLE IF NOT EXISTS reader_daily(day TEXT PRIMARY KEY,started INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reader_pending(
    session TEXT PRIMARY KEY,task TEXT UNIQUE NOT NULL,project TEXT NOT NULL, deadline INTEGER NOT NULL,
    started INTEGER NOT NULL, day TEXT NOT NULL,request TEXT NOT NULL,authority TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS reader_timeout ON reader_pending(deadline)`,
  `CREATE TABLE IF NOT EXISTS reader_gate(
    id INTEGER PRIMARY KEY CHECK(id=1),generation INTEGER NOT NULL,resume INTEGER)`,
  `INSERT OR IGNORE INTO reader_gate VALUES (1,1,NULL)`,
  `CREATE TABLE IF NOT EXISTS reader_usage(
     day TEXT NOT NULL,project TEXT NOT NULL,started INTEGER NOT NULL DEFAULT 0,complete INTEGER NOT NULL DEFAULT 0,
     stopped INTEGER NOT NULL DEFAULT 0,unknown INTEGER NOT NULL DEFAULT 0,
     input INTEGER NOT NULL DEFAULT 0,output INTEGER NOT NULL DEFAULT 0,micros INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY(day,project))`,
  `CREATE TRIGGER IF NOT EXISTS reader_task_state AFTER UPDATE OF unmet,state,attempts,ready_at ON tasks
 WHEN NEW.skill='${readerSkill}' AND (OLD.state<>NEW.state OR NEW.unmet<>OLD.unmet OR NEW.attempts<>OLD.attempts OR NEW.ready_at<>OLD.ready_at)
 BEGIN
 UPDATE reader_jobs SET due=CASE WHEN ${ready('NEW')} AND EXISTS(SELECT 1 FROM projects WHERE id=NEW.project AND status='active') THEN NEW.ready_at END,
 reason=CASE WHEN NEW.state='queued' AND OLD.state='queued' OR last IS NOT NULL THEN reason END WHERE task=NEW.id;
 END`,
  `CREATE TRIGGER IF NOT EXISTS reader_funded AFTER UPDATE OF budget ON projects
 WHEN NEW.budget<>OLD.budget AND NEW.status='active' AND (NEW.budget=0 OR NEW.spent<NEW.budget) BEGIN
 UPDATE reader_jobs SET due=(SELECT ready_at FROM tasks t WHERE t.id=reader_jobs.task AND ${ready('t')}),reason=NULL
 WHERE project=NEW.id AND reason='project_budget'; END`,
  `CREATE TRIGGER IF NOT EXISTS reader_pause AFTER UPDATE OF status ON projects WHEN NEW.status<>OLD.status BEGIN
 UPDATE reader_jobs SET due=CASE WHEN NEW.status='active' THEN (SELECT ready_at FROM tasks t WHERE t.id=reader_jobs.task AND ${ready('t')}) END
 WHERE project=NEW.id AND (due IS NOT NULL OR NEW.status='active'); END`,
]
export const readerClock = `(SELECT max(resume,(SELECT min(due) FROM reader_jobs WHERE due IS NOT NULL)) FROM reader_gate WHERE id=1)`
