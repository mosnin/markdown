/**
 * Typed event registry for the Inngest client.
 *
 * Every event that any function anywhere in the app emits or subscribes
 * to MUST be declared here. The typed client (`inngest.send`) will refuse
 * to publish anything else at compile time.
 */


// ─── note lifecycle ─────────────────────────────────────────────────────
export interface NoteCreatedEvent {
  name: "note.created";
  data: {
    workspaceId: string;
    noteId: string;
    boxId: string;
    userId: string;
  };
}

export interface NoteUpdatedEvent {
  name: "note.updated";
  data: {
    workspaceId: string;
    noteId: string;
    boxId: string;
    userId: string;
    isFirstSave: boolean;
  };
}

// ─── trigger invocations ────────────────────────────────────────────────
export interface AgentTriggerManualEvent {
  name: "agent_trigger.manual";
  data: {
    triggerId: string;
    workspaceId: string;
    userId: string;
  };
}

// ─── workflow execution ─────────────────────────────────────────────────
export interface WorkflowRunEvent {
  name: "workflow.run";
  data: {
    workflowId: string;
    workspaceId: string;
    userId: string | null;
    input: Record<string, unknown>;
    /** Pre-created workflow_runs row id. */
    runId: string;
  };
}

// ─── Admetos event bus ──────────────────────────────────────────────────
export interface AdmetosPublishEvent {
  name: "admetos/publish";
  data: {
    workspaceId: string;
    event: "session.started" | "session.ended" | "log_entry.created" | "note.created";
    recordId: string;
    /** The W3C traceparent of the request that made the change, when it had one. */
    traceparent?: string;
  };
}

export type AppEvents = {
  "note.created": NoteCreatedEvent;
  "note.updated": NoteUpdatedEvent;
  "agent_trigger.manual": AgentTriggerManualEvent;
  "workflow.run": WorkflowRunEvent;
  "admetos/publish": AdmetosPublishEvent;
};
