import { prismaDatabase, isPrismaVerificationEnabled } from "@/server/prisma-postgres/db";
import { evaluationMcp, legacyEvaluationTool } from "@/server/prisma-postgres/evaluation-mcp";
import { RelayEvidenceError } from "@/server/domain/errors/relay_evidence_error";
import { NextRequest, NextResponse } from "next/server";
import { looksLikeJwt } from "@/lib/admetos/agent_token";
import { admetosScopeForTool } from "@/lib/admetos/person_token";
import { resolveAdmetosBearer } from "@/server/auth/admetos_agent_auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  parseBearerAccessToken,
  resolveAccessToken,
} from "@/server/services/oauth_token_service";
import {
  hasScope,
  canAccessBox,
  type OAuthScope,
  type OAuthCapabilityScope,
} from "@/server/services/oauth_scope_service";
import { getWorkspaceRole } from "@/server/repositories/workspace_membership_repository";
import { listBoxesByWorkspace } from "@/server/repositories/box_repository";
import { getNoteById } from "@/server/repositories/note_repository";
import { searchWorkspace } from "@/server/services/workspace_search_service";
import { semanticSearch } from "@/server/services/embedding_service";
import { createAuditEvent } from "@/server/repositories/audit_event_repository";
import { auditMcp } from "@/server/services/audit_service";
import { getCanonicalBaseUrl } from "@/lib/canonical_url";
import { apiWriteLimit } from "@/lib/api/rate_limit";
import {
  getProjectBySlug,
  toProjectSlug,
} from "@/server/repositories/project_repository";
import { listSessionsForProject } from "@/server/repositories/agent_session_repository";
import { createBriefForProject } from "@/server/services/handoff_brief_service";
import {
  ingestEvents,
  validateRelayBatch,
  openOrResumeSession,
} from "@/server/services/session_ingest_service";
import {
  readTranscriptWindow,
  searchTranscripts,
} from "@/server/services/transcript_service";
import {
  addCases,
  createSuite,
  getRunDetail,
  getSuiteDetail,
  listSuites,
  setBaseline,
  verify,
  type EvalActor,
} from "@/server/services/eval_service";
import {
  checkDrift,
  driftReport,
  getRecordDetail,
  getStateCheckDetail,
  recordContext,
  scheduleDriftCheck,
  verifyState,
} from "@/server/services/context_ledger_service";
import { GRAPH_EFFECTS, stateCheck } from "@/lib/verifier/effects";
import { targetArguments, toolAnnotations } from "@/lib/admetos/tool_policy";
import {
  AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/server/domain/errors";
import {
  answerNotice,
  checkIn,
  listActiveAgents,
  postNotice,
  type ClaimRequest,
} from "@/server/services/coordination_service";

/**
 * HTTP MCP endpoint.
 *
 * This is the connector-facing surface. It speaks JSON-RPC 2.0 over
 * HTTP POST, authenticates via an OAuth 2.1 Bearer token in the
 * Authorization header, and delegates tool calls to the same service
 * layer the human UI uses — scoped to the user + workspace the OAuth
 * token was granted for.
 *
 * Key differences from the legacy stdio MCP server:
 *
 *   1. Identity is per-request (resolved from the bearer token) rather
 *      than per-process (resolved from an env var). Audit attribution
 *      names the real human who consented.
 *   2. Scopes gate tool access explicitly. A token with only
 *      `context:read` cannot call `create_write_proposal` even if the
 *      user's workspace role would permit it.
 *   3. Workspace role gates writes. Viewers cannot write regardless of
 *      scope.
 *   4. No token in URL. The bearer token is in the Authorization
 *      header. Any other pattern is rejected.
 *
 * Not all legacy stdio tools are covered in V1 — the most-used read
 * and propose tools are exposed here; the rest can be ported in
 * follow-ups without further auth work.
 */

export const dynamic = "force-dynamic";

// ─── JSON-RPC 2.0 helpers ────────────────────────────────────────────────────

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string | null;
  method: string;
  params?: unknown;
}

function rpcResult(id: JsonRpcRequest["id"], result: unknown) {
  return NextResponse.json({ jsonrpc: "2.0", id, result });
}
function rpcError(id: JsonRpcRequest["id"], code: number, message: string, data?: unknown) {
  return NextResponse.json({
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

// ─── Tool schema ─────────────────────────────────────────────────────────────

/**
 * Tool → OAuth scope map. Every tool declares the minimum scope it
 * needs; tools that write also declare `writes: true` so the role gate
 * (viewer rejection) fires uniformly.
 *
 * `extraScopes` optionally declares additional scopes beyond `scope`
 * that must ALL be present for the tool to be callable.
 */
interface ToolDef {
  name: string;
  description: string;
  scope: OAuthCapabilityScope;
  extraScopes?: OAuthCapabilityScope[];
  writes: boolean;
  inputSchema: object;
}

const TOOLS: ToolDef[] = [
  {
    name: "list_boxes",
    description: "List every box in the authorized workspace.",
    scope: "context:read",
    writes: false,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_box_overview",
    description:
      "Full hierarchy + link graph for a single box: folders, notes, files, skills, agents, note links, and object links.",
    scope: "context:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { box_id: { type: "string" } },
      required: ["box_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_folder_contents",
    description:
      "Folders and notes at one hierarchy level inside a box. Pass folder_id=null for box-root contents.",
    scope: "context:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        box_id: { type: "string" },
        folder_id: { type: ["string", "null"] },
      },
      required: ["box_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_note",
    description: "Fetch a single note (title, body, tags, summary) by id.",
    scope: "context:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { note_id: { type: "string" } },
      required: ["note_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_linked_notes",
    description:
      "Notes linked to or from the given note with relationship_type metadata. Returns both inbound and outbound links.",
    scope: "context:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { note_id: { type: "string" } },
      required: ["note_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_workspace",
    description:
      "Cross-type search (notes, files, skills, agents, folders, boxes) in the authorized workspace. Returns ranked hits. " +
      "Optional branch_scope controls branch visibility: main_only restricts to workspace/main rows, main_plus_branch overlays the active branch's draft rows, branch_only returns only the active branch's drafts. " +
      "When branch_scope is main_plus_branch or branch_only, branch_id selects which branch to overlay.",
    scope: "context:search",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
        branch_scope: {
          type: "string",
          enum: ["main_only", "main_plus_branch", "branch_only"],
        },
        branch_id: { type: "string" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "semantic_search",
    description:
      "Semantic search over notes in the authorized workspace using vector embeddings. " +
      "Finds notes by meaning rather than keyword matching. Returns ranked results with similarity scores.",
    scope: "context:search",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural-language search query" },
        limit: { type: "number", description: "Maximum results to return (default 20)" },
        branch_id: { type: "string", description: "Optional branch id to scope results" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_context_bundle",
    description:
      "Deterministic context bundle centered on a note: guide note, ancestor summary, linked notes. Bounded size, deduplicated. " +
      "Set include_user_branches=true to overlay open draft branches the authenticated user owns that touch any object in the bundle — useful for reasoning about in-flight drafts, not just main.",
    scope: "context:bundles",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        note_id: { type: "string" },
        linked_limit: { type: "number" },
        include_archived: { type: "boolean" },
        include_user_branches: { type: "boolean" },
      },
      required: ["note_id"],
      additionalProperties: false,
    },
  },
  {
    name: "create_write_proposal",
    description:
      "Submit a proposal to update or create a note. Humans in the workspace will review and approve before any change is applied.",
    scope: "context:propose",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        proposal_type: {
          type: "string",
          enum: ["create_note", "update_note", "append_note", "replace_note"],
        },
        target_note_id: { type: "string" },
        target_folder_id: { type: "string" },
        proposed_title: { type: "string" },
        proposed_content: { type: "string" },
        proposed_summary: { type: "string" },
        proposed_tags: { type: "array", items: { type: "string" } },
        rationale: { type: "string" },
      },
      required: ["proposal_type"],
      additionalProperties: false,
    },
  },
  {
    name: "create_generated_note",
    description:
      "Create a note directly in a folder that is explicitly marked as accepting generated content. Requires context:generate scope AND the folder's accepts_generated_notes flag. Reusable skills and agents still require proposals.",
    scope: "context:generate",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        folder_id: { type: "string" },
        title: { type: "string" },
        markdown_content: { type: "string" },
        summary: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["folder_id", "title", "markdown_content"],
      additionalProperties: false,
    },
  },
  {
    name: "create_branch",
    description:
      "Create a new draft branch owned by this MCP client. The branch is the unit of AI-generated work — batch writes onto it, then hand it off for human review at /app/branches.",
    scope: "context:branch",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "write_to_branch",
    description:
      "Batch-write operations (create, update, append notes) onto a branch this client owns. Each operation lands as a branch head; nothing touches main until a human promotes.",
    scope: "context:branch",
    extraScopes: ["context:propose"],
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        branch_id: { type: "string" },
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["create_note", "update_note", "append_note"] },
              note_id: { type: "string" },
              title: { type: "string" },
              content: { type: "string" },
              folder_id: { type: "string" },
              box_id: { type: "string" },
            },
            required: ["type", "content"],
            additionalProperties: false,
          },
        },
      },
      required: ["branch_id", "operations"],
      additionalProperties: false,
    },
  },
  {
    name: "get_branch_diff",
    description:
      "Preview what a branch will change when promoted: per-head content diffs, byte deltas, pending ops, and metadata changes.",
    scope: "context:branch",
    extraScopes: ["context:read"],
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        branch_id: { type: "string" },
      },
      required: ["branch_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_branches",
    description:
      "List draft branches in the workspace, optionally filtered by status.",
    scope: "context:branch",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "promoted", "discarded"] },
      },
      additionalProperties: false,
    },
  },
  // ── Agent context relay ───────────────────────────────────────────────────
  // These are the tools an agent uses to participate in a handoff: read what
  // earlier sessions did, and log what this one is doing. They are the MCP
  // equivalent of the hook shim, for runtimes that speak MCP but have no hooks.
  {
    name: "get_handoff_brief",
    description:
      "Read what earlier agent sessions did on a project before you: the goal, what is blocked or already failed, decisions taken, what was left in flight, and why the last session stopped. " +
      "Call this FIRST on any project you have not worked on in this session — it is far cheaper than rediscovering the work by reading files. " +
      "Returns markdown sized to a token budget. " +
      "Follow it with check_in so the other agents on this project can see you arrive and you can see what they are holding.",
    scope: "relay:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Project slug, repo URL, or directory name.",
        },
        budget_tokens: {
          type: "number",
          description: "Token budget for the brief. Default 4000, max 32000.",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "list_agent_sessions",
    description:
      "List recent agent sessions on a project — which tool and account ran them, when, and how each one ended (notably whether it stopped on a usage cap with work unfinished).",
    scope: "relay:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        limit: { type: "number" },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "log_agent_event",
    description:
      "Append an entry to the shared agent session log so the next agent inherits it. " +
      "Log decisions you make, approaches that failed, and blockers you hit — those are what a later session cannot recover on its own. " +
      "Pass files so the note reaches the next agent that opens them; if a file looks like the right place but is not, log a note against it. " +
      "Do not log routine file reads; the hooks capture mechanical activity already.",
    scope: "relay:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        account_label: {
          type: "string",
          description: "Original account label for a labelled session. This grants no access.",
        },
        session_external_id: {
          type: "string",
          description:
            "Stable id for this agent run. Reuse the same value for every event in one session.",
        },
        client_event_id: {
          type: "string",
          description: "Reuse this stable event ID on an identical retry.",
        },
        event_type: {
          type: "string",
          description:
            "One of: decision, blocker, question, note, checkpoint, error, custom.",
        },
        summary: {
          type: "string",
          description: "One line. This is what the next agent reads.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Paths relative to the repository root, e.g. src/charges/create.ts.",
        },
      },
      required: ["project", "session_external_id", "event_type", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "search_agent_history",
    description:
      "Search what earlier agents actually SAID and DID on this project — their reasoning, the approaches they tried, the errors they hit — not just the summary in the handoff brief. " +
      "Use this the moment you are about to spend more than a couple of minutes working out WHY something is the way it is, or before trying an approach that might already have been ruled out. " +
      "Searching is far cheaper than rediscovering. Returns matching conversation with a session_id and ordinal for each hit.",
    scope: "relay:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        query: {
          type: "string",
          description:
            "What you want to know, in natural language or as an exact identifier. Both work: matching runs over keywords and meaning together.",
        },
        limit: { type: "number" },
      },
      required: ["project", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "read_transcript_window",
    description:
      "Read the conversation surrounding a point in an earlier session. " +
      "Use after search_agent_history: a single matching paragraph is rarely enough to act on, and the reason an approach was abandoned is usually spread across the prompt, the reasoning, and the tool result that followed.",
    scope: "relay:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        around: {
          type: "number",
          description: "Ordinal from a search hit to centre the window on.",
        },
        radius: {
          type: "number",
          description: "Segments either side. Default 6, max 30.",
        },
      },
      required: ["session_id"],
      additionalProperties: false,
    },
  },
  {
    name: "check_in",
    description:
      "Report what you are doing and find out what other agents on this project have been doing since you last asked. " +
      "CALL THIS: (1) immediately after get_handoff_brief when you start, (2) before your first edit to any file, claiming it, " +
      "(3) after finishing a chunk of work, releasing what you no longer need, and (4) every few minutes during long stretches of work. " +
      "It renews your claims, returns what changed, and tells you if another agent edited something you claimed — a collision you hear about now is a merge conflict you do not get later. " +
      "If it returns conflicts, read the named files again before you touch them: your copy is stale. " +
      "Notes earlier agents left on the files you claim come back in file_notes; read them before you edit. " +
      "Claiming is advisory and costs nothing; the whole value is that the other agent gets told, so claim early rather than perfectly.",
    scope: "relay:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        account_label: {
          type: "string",
          description: "Original account label for a labelled session. This grants no access.",
        },
        session_external_id: {
          type: "string",
          description: "Stable id for this agent run. Reuse it across all calls in one session.",
        },
        intent: {
          type: "string",
          description:
            "One line: what you are doing RIGHT NOW. Every other agent sees this, so make it specific — 'rewriting the retry middleware', not 'working'.",
        },
        claim: {
          type: "array",
          description: "Files or directories you are about to change, relative to the repository root.",
          items: {
            type: "object",
            properties: {
              resource: { type: "string" },
              kind: { type: "string" },
              intent: { type: "string" },
            },
            required: ["resource"],
          },
        },
        release: {
          type: "array",
          description: "Resources you are done with. Release promptly — a held claim blocks a peer.",
          items: { type: "string" },
        },
      },
      required: ["project", "session_external_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_active_agents",
    description:
      "See which agents are working on this project right now, what each says it is doing, and which files each has claimed. " +
      "Use before starting a chunk of work to pick something nobody else is on.",
    scope: "relay:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { project: { type: "string" } },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "post_notice",
    description:
      "Tell the other agents on this project something they need to know now — a schema you changed, an interface you moved, a decision that affects their work. " +
      "Use kind='question' when you need an answer: questions keep surfacing in every agent's check-in until one is answered, so they do not scroll away. " +
      "Use kind='alert' only for things that should interrupt.",
    scope: "relay:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        account_label: {
          type: "string",
          description: "Original account label for a labelled session. This grants no access.",
        },
        session_external_id: { type: "string" },
        body: { type: "string" },
        kind: {
          type: "string",
          description: "broadcast (default) | direct | alert | question | answer",
        },
        answers_notice_id: {
          type: "string",
          description: "When answering a question, its notice id — this closes it.",
        },
      },
      required: ["project", "body"],
      additionalProperties: false,
    },
  },

  // Eval suites and the verification gate.
  {
    name: "list_eval_suites",
    description: "List the eval suites in this workspace with their pass threshold and baseline.",
    scope: "evals:read",
    writes: false,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_eval_suite",
    description: "One eval suite by slug or id: its cases, its baseline and its latest runs.",
    scope: "evals:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { suite: { type: "string", description: "Suite slug or id." } },
      required: ["suite"],
      additionalProperties: false,
    },
  },
  {
    name: "create_eval_suite",
    description:
      "Create an eval suite, optionally with cases. A case has a key, an input, and either expected (equals) or a grader: " +
      "{kind:'equals',expected}, {kind:'contains',expected}, {kind:'regex',pattern,flags?}, {kind:'json_schema',schema}, " +
      "{kind:'numeric',expected,tolerance,relative?} or {kind:'model',rubric}. must:true fails the gate whatever the pass rate.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        slug: { type: "string", description: "Lowercase letters, digits and dashes. Defaults to one made from the name." },
        description: { type: "string" },
        pass_threshold: { type: "number", description: "Share of checked cases that must pass, 0 to 1. Default 1." },
        cases: { type: "array", items: { type: "object" }, maxItems: 100 },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "add_eval_cases",
    description: "Add cases to a suite. A case whose key already exists is replaced.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        suite: { type: "string", description: "Suite slug or id." },
        cases: { type: "array", items: { type: "object" }, minItems: 1, maxItems: 100 },
      },
      required: ["suite", "cases"],
      additionalProperties: false,
    },
  },
  {
    name: "verify",
    description:
      "The gate: check a subject (any Admetos URN, urn:admetos:<app>:<kind>:<id>) against a suite. Give one output every case reads, " +
      "or outputs keyed by case key. Answers pass, hold or fail with evidence per case, and records the run. " +
      "Hold means something could not be checked or the pass rate fell below the baseline: a person decides.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        urn: { type: "string", description: "What is being verified." },
        suite: { type: "string", description: "Suite slug or id." },
        output: { description: "One output graded by every case." },
        outputs: { type: "object", description: "Outputs keyed by case key; a key here wins over output." },
      },
      required: ["urn", "suite"],
      additionalProperties: false,
    },
  },
  {
    name: "get_verification",
    description: "One verification run: its verdict, pass rate, baseline and the evidence for each case.",
    scope: "evals:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { run_id: { type: "string", description: "Run id, or its urn:admetos:poggle:verification URN." } },
      required: ["run_id"],
      additionalProperties: false,
    },
  },
  {
    name: "set_eval_baseline",
    description: "Make a run its suite's baseline. Later runs that pass the threshold but fall below this pass rate hold.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: { run_id: { type: "string" } },
      required: ["run_id"],
      additionalProperties: false,
    },
  },

  // The context ledger and the state verifier.
  {
    name: "record_context",
    description:
      "Record what you believed when you made a decision: the context pack, the memories you retrieved and the tool results you acted on. " +
      "Each belief is {kind: 'context_pack'|'memory'|'tool_result', ref, hash (SHA-256 hex) or content (hashed here and never stored), excerpt?, " +
      "urn? (the Admetos record it is about), observed_at?, facts? (the card fields you took from it, e.g. {state:'open'})}. " +
      "Poggle later compares the beliefs with the Admetos Graph and reports drift.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Who decided. An Admetos agent's own token names it." },
        run: { type: "string", description: "The run the decision belongs to." },
        decision: { type: "string", description: "A short label for the decision, at most 280 characters." },
        subject: { type: "string", description: "The Admetos URN the decision was about." },
        decided_at: { type: "string", description: "When the decision was made (ISO 8601). Defaults to now." },
        beliefs: { type: "array", items: { type: "object" }, minItems: 1, maxItems: 50 },
      },
      required: ["beliefs"],
      additionalProperties: false,
    },
  },
  {
    name: "check_context_drift",
    description:
      "Compare a context record's beliefs with the Admetos Graph as it stood at the decision. Each belief is consistent, stale (changed after it was read), " +
      "contradicted (the Graph already said otherwise), missing (the Graph has no such record) or unchecked. The first drift found is published.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: { record_id: { type: "string", description: "Record id, or its urn:admetos:poggle:context_record URN." } },
      required: ["record_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_context_record",
    description: "One context record: the decision, each belief's hash and excerpt, and its drift result once checked.",
    scope: "evals:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { record_id: { type: "string", description: "Record id, or its urn:admetos:poggle:context_record URN." } },
      required: ["record_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_context_drift",
    description: "Context drift per agent and per run over the latest records, optionally for one agent or one run.",
    scope: "evals:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { agent: { type: "string" }, run: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "verify_state",
    description:
      "Check that an effect you claim is real, against the Admetos Graph: {effect:'record_exists', urn}, {effect:'field_changed', urn, field, value}, " +
      "{effect:'record_deleted', urn} or {effect:'message_sent', urn}, each with at? (when it happened). " +
      "Answers verified, refuted or unknown with evidence; unknown when the Graph cannot tell.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        effect: { type: "string", enum: ["record_exists", "field_changed", "record_deleted", "message_sent"] },
        urn: { type: "string" },
        field: { type: "string", description: "field_changed: the card field." },
        value: { description: "field_changed: the value it now holds." },
        at: { type: "string", description: "When the effect happened (ISO 8601)." },
        agent: { type: "string" },
        run: { type: "string" },
      },
      required: ["effect", "urn"],
      additionalProperties: false,
    },
  },
  {
    name: "verify_url",
    description:
      "Check that a URL serves: one GET from Poggle, no redirects followed. Verified when it answers the status (any 2xx by default) and, if given, " +
      "contains the text; refuted when it answers otherwise; unknown when it cannot be reached.",
    scope: "evals:write",
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        status: { type: "integer" },
        contains: { type: "string" },
        at: { type: "string" },
        agent: { type: "string" },
        run: { type: "string" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "get_state_check",
    description: "One state check: the claimed effect, the answer and its evidence.",
    scope: "evals:read",
    writes: false,
    inputSchema: {
      type: "object",
      properties: { check_id: { type: "string", description: "Check id, or its urn:admetos:poggle:state_check URN." } },
      required: ["check_id"],
      additionalProperties: false,
    },
  },
];

// ─── Auth context ────────────────────────────────────────────────────────────

interface McpCallContext {
  userId: string;
  workspaceId: string;
  clientId: string;
  scope: OAuthScope[];
  role: "owner" | "admin" | "member" | "viewer";
}

async function resolveMcpContext(req: NextRequest): Promise<
  { ok: true; ctx: McpCallContext } | { ok: false; status: number; error: string }
> {
  // An Admetos access token (a JWT), an agent's or a person's, instead of a
  // Poggle access token.
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (looksLikeJwt(bearer)) {
    return resolveAdmetosBearer(bearer!);
  }
  const parsed = parseBearerAccessToken(req.headers.get("authorization"));
  if (!parsed) {
    return { ok: false, status: 401, error: "Authorization: Bearer <access_token> header required" };
  }
  const admin = createAdminClient();
  const resolved = await resolveAccessToken(admin, parsed);
  if (!resolved) {
    return { ok: false, status: 401, error: "Invalid or expired access token" };
  }
  // Resolve the user's current role on the token's workspace. The token
  // binds (user, workspace) at issue time; the live role may differ if
  // an admin changed it, so we check every request.
  const role = await getWorkspaceRole(admin, resolved.workspaceId, resolved.userId);
  if (!role) {
    return { ok: false, status: 403, error: "User no longer has access to the authorized workspace" };
  }
  return {
    ok: true,
    ctx: {
      userId: resolved.userId,
      workspaceId: resolved.workspaceId,
      clientId: resolved.clientId,
      scope: resolved.scope,
      role,
    },
  };
}

// ─── Tool dispatch ───────────────────────────────────────────────────────────

async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpCallContext
): Promise<unknown> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool || (legacyEvaluationTool(name) && isPrismaVerificationEnabled())) throw toolError(-32601, `Unknown tool: ${name}`);

  // Scope gate first.
  if (!hasScope(ctx.scope, tool.scope)) {
    throw toolError(-32002, `Token does not have required scope: ${tool.scope}`);
  }
  // Check additional required scopes if any.
  if (tool.extraScopes) {
    for (const extra of tool.extraScopes) {
      if (!hasScope(ctx.scope, extra)) {
        throw toolError(-32002, `Token does not have required scope: ${extra}`);
      }
    }
  }
  // Role gate — viewers cannot write regardless of scope.
  if (tool.writes && ctx.role === "viewer") {
    throw toolError(-32003, "Viewer role cannot perform write operations");
  }

  // Rate limit write tools per client. Reuses the shared
  // apiWriteLimit bucket (20 writes/min) so MCP writes share a budget
  // with the canonical /api/v1/** write routes.
  const RATE_LIMITED_WRITE_TOOLS = new Set([
    "create_branch",
    "write_to_branch",
    "create_generated_note",
    "create_write_proposal",
    "create_eval_suite",
    "add_eval_cases",
    "check_context_drift",
    "verify_state",
    "verify_url",
  ]);
  if (RATE_LIMITED_WRITE_TOOLS.has(name)) {
    const rl = await apiWriteLimit(ctx.clientId);
    if (!rl.allowed) {
      throw toolError(
        -32029,
        `Too many requests. Retry after ${rl.retryAfter} seconds.`
      );
    }
  }

  const admin = createAdminClient();

  switch (name) {
    case "list_boxes": {
      const boxes = await listBoxesByWorkspace(admin, ctx.workspaceId);
      // Box-scoped tokens see only the boxes they were granted access
      // to. Workspace-wide tokens (no box scope) see every box.
      const scoped = boxes.filter((b) => canAccessBox(ctx.scope, b.id));
      return { boxes: scoped.map((b) => ({
        id: b.id, name: b.name, slug: b.slug, description: b.description,
        created_at: b.created_at, updated_at: b.updated_at,
      })) };
    }

    case "get_note": {
      const noteId = String(args.note_id ?? "");
      if (!noteId) throw toolError(-32602, "note_id is required");
      const note = await getNoteById(admin, noteId);
      if (!note) return { note: null };
      // Verify ownership via box → workspace AND honour any per-box
      // scope narrowing. A note inside a box the token wasn't granted
      // is indistinguishable from not-found from the caller's view.
      const { data: box } = await admin.from("boxes").select("workspace_id").eq("id", note.box_id).maybeSingle();
      if (box?.workspace_id !== ctx.workspaceId) return { note: null };
      if (!canAccessBox(ctx.scope, note.box_id)) return { note: null };
      return { note };
    }

    case "search_workspace": {
      const query = String(args.query ?? "");
      if (!query) throw toolError(-32602, "query is required");
      const rawScope = args.branch_scope;
      const branchScope =
        rawScope === "main_only" || rawScope === "main_plus_branch" || rawScope === "branch_only"
          ? rawScope
          : undefined;
      const branchId = args.branch_id ? String(args.branch_id) : null;
      const hits = await searchWorkspace(admin, ctx.workspaceId, query, {
        branchScope,
        branchId,
      });
      // Filter hits whose box_id is outside the token's granted box
      // set. Hits that have no box_id (box-level hits themselves)
      // match on the hit's id.
      const filtered = hits.filter((h) => {
        if (h.objectType === "box") return canAccessBox(ctx.scope, h.id);
        if (h.boxId) return canAccessBox(ctx.scope, h.boxId);
        return true;
      });
      return { hits: filtered };
    }

    case "semantic_search": {
      const query = String(args.query ?? "");
      if (!query) throw toolError(-32602, "query is required");
      const limit = typeof args.limit === "number" ? args.limit : 20;
      const branchId = args.branch_id ? String(args.branch_id) : null;
      const results = await semanticSearch(admin, ctx.workspaceId, query, {
        limit,
        branchId,
      });
      return {
        hits: results.map((r) => ({
          note_id: r.noteId,
          title: r.title,
          snippet: r.snippet,
          similarity: r.similarity,
        })),
      };
    }

    case "get_box_overview": {
      const boxId = String(args.box_id ?? "");
      if (!boxId) throw toolError(-32602, "box_id is required");
      if (!canAccessBox(ctx.scope, boxId)) return { overview: null };
      const { getBoxById } = await import("@/server/repositories/box_repository");
      const box = await getBoxById(admin, boxId);
      if (!box || box.workspace_id !== ctx.workspaceId) return { overview: null };
      const { getBoxOverview } = await import("@/server/services/overview_service");
      const overview = await getBoxOverview(admin, box);
      return { overview };
    }

    case "list_folder_contents": {
      const boxId = String(args.box_id ?? "");
      if (!boxId) throw toolError(-32602, "box_id is required");
      if (!canAccessBox(ctx.scope, boxId)) return { folders: [], notes: [] };
      const { getBoxById } = await import("@/server/repositories/box_repository");
      const box = await getBoxById(admin, boxId);
      if (!box || box.workspace_id !== ctx.workspaceId) {
        return { folders: [], notes: [] };
      }
      const folderId = args.folder_id === null || args.folder_id === undefined
        ? null
        : String(args.folder_id);
      // Folders at this level — the repo's listFoldersByParent only
      // accepts a single parent filter so we query directly to also
      // scope by box_id and exclude trashed rows.
      const foldersQuery = admin
        .from("folders")
        .select("id, name, slug, path_cache, description, status, updated_at")
        .eq("box_id", boxId)
        .neq("status", "trashed")
        .order("name", { ascending: true });
      const { data: folders } = await (folderId === null
        ? foldersQuery.is("parent_folder_id", null)
        : foldersQuery.eq("parent_folder_id", folderId));
      // Notes scoped to the same (box, folder) level.
      const notesQuery = admin
        .from("notes")
        .select("id, title, slug, kind, status, updated_at, path_cache, summary, tags")
        .eq("box_id", boxId)
        .neq("status", "trashed");
      const { data: notes } = await (folderId === null
        ? notesQuery.is("folder_id", null)
        : notesQuery.eq("folder_id", folderId));
      return { folders: folders ?? [], notes: notes ?? [] };
    }

    case "get_linked_notes": {
      const noteId = String(args.note_id ?? "");
      if (!noteId) throw toolError(-32602, "note_id is required");
      // Ownership gate: the note must be in a box in the caller's
      // workspace AND in the token's granted box set.
      const { data: note } = await admin
        .from("notes")
        .select("id, box_id")
        .eq("id", noteId)
        .maybeSingle();
      if (!note) return { outbound: [], inbound: [] };
      const { data: box } = await admin
        .from("boxes")
        .select("workspace_id")
        .eq("id", note.box_id)
        .maybeSingle();
      if (box?.workspace_id !== ctx.workspaceId) return { outbound: [], inbound: [] };
      if (!canAccessBox(ctx.scope, note.box_id)) return { outbound: [], inbound: [] };
      const { listLinksFromNote, listLinksToNote } = await import(
        "@/server/repositories/note_link_repository"
      );
      const [outbound, inbound] = await Promise.all([
        listLinksFromNote(admin, noteId),
        listLinksToNote(admin, noteId),
      ]);
      return { outbound, inbound };
    }

    case "get_context_bundle": {
      const noteId = String(args.note_id ?? "");
      if (!noteId) throw toolError(-32602, "note_id is required");
      // Pre-check box scope so we don't leak note existence through
      // the service's error messages.
      const { data: noteRow } = await admin
        .from("notes")
        .select("box_id")
        .eq("id", noteId)
        .maybeSingle();
      if (!noteRow || !canAccessBox(ctx.scope, noteRow.box_id)) {
        return { bundle: null };
      }
      const { assembleContextBundle } = await import(
        "@/server/services/context_bundle_service"
      );
      // Branch overlay is scoped to the authenticated user's own
      // branches — safe under the existing context:bundles trust
      // boundary (no new scope required). Default false keeps the
      // shape stable for existing clients that didn't opt in.
      const includeUserBranches = args.include_user_branches === true;
      try {
        const bundle = await assembleContextBundle(admin, ctx.workspaceId, noteId, {
          linkedLimit: typeof args.linked_limit === "number" ? args.linked_limit : undefined,
          includeArchived: args.include_archived === true,
          includeUserBranches,
          userId: includeUserBranches ? ctx.userId : undefined,
        });
        // Audit the read so observability captures whether the caller
        // opted in to branch overlays. Emits after assembly so the
        // metadata can reflect the actual overlay size.
        auditMcp(admin, {
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          clientId: ctx.clientId,
          connectionId: null,
          source: "oauth",
          objectType: "note",
          objectId: noteId,
          eventType: "bundle.read",
          metadata: {
            box_id: bundle.box.id,
            linked_count: bundle.linked_notes.length,
            guide_included: bundle.guide_note !== null,
            ancestor_summary_included: bundle.ancestor_summary_note !== null,
            truncated: bundle.truncated,
            include_user_branches: includeUserBranches,
            pending_branch_count: bundle.pending_branch_changes?.length ?? 0,
          },
        });
        return { bundle };
      } catch (err) {
        // assembleContextBundle throws on not-found / ownership failure.
        // Normalize to a clean JSON-RPC response — an empty bundle is
        // indistinguishable from "you can't see this" which is the
        // right answer for attribution leakage reasons.
        if (err instanceof Error && /not found/i.test(err.message)) {
          return { bundle: null };
        }
        throw err;
      }
    }

    case "create_generated_note": {
      const folderId = String(args.folder_id ?? "");
      const title = String(args.title ?? "");
      const markdown = String(args.markdown_content ?? "");
      if (!folderId || !title || !markdown) {
        throw toolError(-32602, "folder_id, title, and markdown_content are required");
      }
      // Verify the target folder lives in a box the token has box
      // scope for before delegating to generated_note_service.
      const { data: folder } = await admin
        .from("folders")
        .select("box_id")
        .eq("id", folderId)
        .maybeSingle();
      if (!folder || !canAccessBox(ctx.scope, folder.box_id)) {
        throw toolError(-32003, "Folder is not in an authorized box");
      }

      // Build a ConnectionRequestContext that the existing
      // generated_note_service expects. allowedBoxIds is the
      // intersection of (a) live workspace boxes and (b) the token's
      // granted box set, so per-box OAuth scopes propagate all the
      // way to the service layer. permission_mode is pinned to
      // generate_in_allowed_folders because the scope gate above
      // already required context:generate.
      const { data: boxes } = await admin
        .from("boxes")
        .select("id")
        .eq("workspace_id", ctx.workspaceId)
        .neq("status", "trashed");
      const workspaceBoxIds = (boxes ?? []).map((b: { id: string }) => b.id);
      const allowedBoxIds = new Set(
        workspaceBoxIds.filter((id: string) => canAccessBox(ctx.scope, id))
      );
      const { createGeneratedNote, isQuotaExceeded } = await import(
        "@/server/services/generated_note_service"
      );
      const { getOrCreateOAuthConnection } = await import(
        "@/server/services/connection_service"
      );
      // OAuth clients have no token-based connection row, but a generated note
      // stamps notes.generated_by_connection_id (a uuid FK to connections).
      // Resolve/create the real connection for this (workspace, client) so the
      // write succeeds and the agent is attributed + counted like any other.
      const oauthConn = await getOrCreateOAuthConnection(admin, {
        workspaceId: ctx.workspaceId,
        clientId: ctx.clientId,
        name: `OAuth app (${ctx.clientId})`,
      });
      const syntheticConnection = {
        connection: {
          id: oauthConn.id,
          workspace_id: ctx.workspaceId,
          name: `OAuth app (${ctx.clientId})`,
          description: null,
          connection_type: "mcp" as const,
          status: "active" as const,
          permission_mode: "generate_in_allowed_folders" as const,
          last_used_at: null,
          usage_count: 0,
          metadata: { oauth_client_id: ctx.clientId, oauth_user_id: ctx.userId },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        workspaceId: ctx.workspaceId,
        allowedBoxIds,
        tokenId: oauthConn.id,
      };
      const result = await createGeneratedNote(admin, syntheticConnection, {
        folder_id: folderId,
        title,
        markdown_content: markdown,
        summary: typeof args.summary === "string" ? args.summary : null,
        tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
      });

      // Plan paywall — the workspace exhausted its per-period write allowance.
      // Surface a clear upgrade error to the agent (mirrors create_write_proposal).
      if (isQuotaExceeded(result)) {
        throw toolError(
          -32004,
          `Plan limit reached: ${result.used}/${result.limit} writes used this billing period. Upgrade at ${result.upgradeUrl} to continue.`
        );
      }

      return { note: result };
    }

    case "create_branch": {
      const name = String(args.name ?? "").trim();
      if (!name) throw toolError(-32602, "name is required");
      const description = typeof args.description === "string" ? args.description : null;

      const { createDraftBranch } = await import("@/server/services/branch_service");
      const branch = await createDraftBranch(admin, {
        workspace_id: ctx.workspaceId,
        name,
        description,
        created_by: ctx.userId,
      });

      // Stamp MCP authorship onto the branch row so the UI can
      // display "Authored by <client> via MCP". The
      // `authored_by_connection_id` column references `connections(id)`
      // which is the legacy csk_v1_ connection table; OAuth callers
      // don't have a row there, so we only stamp the client id here.
      // The authored_by_connection_id column stays null for OAuth
      // and is populated by the legacy-csk code path when/if it
      // gains branch support.
      //
      /** AI-authored branches auto-enter review — humans must approve before promote. */
      await admin
        .from("draft_branches")
        .update({
          authored_by_client_id: ctx.clientId,
          review_status: "review_requested",
        })
        .eq("id", branch.id);

      await auditMcp(admin, {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        clientId: ctx.clientId,
        source: "oauth",
        objectType: "branch",
        objectId: branch.id,
        eventType: "branch.mcp_created",
        metadata: { branch_name: name },
      });

      return { branch_id: branch.id, name: branch.name };
    }

    case "write_to_branch": {
      const branchId = String(args.branch_id ?? "");
      if (!branchId) throw toolError(-32602, "branch_id is required");
      const operations = args.operations;
      if (!Array.isArray(operations) || operations.length === 0) {
        throw toolError(-32602, "operations must be a non-empty array");
      }

      // Enforce per-request operation limit.
      const MAX_OPS_PER_REQUEST = 50;
      if (operations.length > MAX_OPS_PER_REQUEST) {
        throw toolError(-32602, `At most ${MAX_OPS_PER_REQUEST} operations per request`);
      }

      // Verify branch ownership.
      const { getDraftBranch } = await import("@/server/services/branch_service");
      const branch = await getDraftBranch(admin, branchId);
      if (!branch || branch.workspace_id !== ctx.workspaceId) {
        throw toolError(-32003, "Branch not found");
      }
      if (branch.status !== "open") {
        throw toolError(-32003, `Branch is ${branch.status}, cannot write`);
      }
      if (branch.authored_by_client_id !== ctx.clientId) {
        throw toolError(-32003, "Cannot write to a branch owned by another client");
      }

      const { createNoteOnBranch, updateNoteOnBranch } = await import(
        "@/server/services/note_service"
      );
      const { listBranchHeads } = await import("@/server/services/branch_service");
      const MAX_CONTENT_LENGTH = 500_000;

      let applied = 0;
      for (const op of operations as Array<Record<string, unknown>>) {
        const opType = String(op.type ?? "");
        const content = String(op.content ?? "");
        if (content.length > MAX_CONTENT_LENGTH) {
          throw toolError(-32602, `Content exceeds maximum length (${MAX_CONTENT_LENGTH} chars)`);
        }

        if (opType === "create_note") {
          const title = String(op.title ?? "Untitled");
          const folderId = typeof op.folder_id === "string" ? op.folder_id : null;
          const boxId = typeof op.box_id === "string" ? op.box_id : null;

          // Resolve a box_id: either explicitly provided or the first box
          // in the workspace the caller can access.
          let resolvedBoxId = boxId;
          if (!resolvedBoxId) {
            const { data: boxes } = await admin
              .from("boxes")
              .select("id")
              .eq("workspace_id", ctx.workspaceId)
              .neq("status", "trashed");
            resolvedBoxId =
              (boxes ?? [])
                .map((b: { id: string }) => b.id)
                .find((id) => canAccessBox(ctx.scope, id)) ?? null;
          }
          if (!resolvedBoxId) {
            throw toolError(-32003, "No box found in workspace for note creation");
          }
          // Box scope narrowing: the branch-ownership check above does
          // not by itself prove the target box is in the token's scope.
          // Enforce it explicitly so a compromised or over-broad branch
          // can't be used as a smuggling path into a box the token was
          // never granted.
          if (!canAccessBox(ctx.scope, resolvedBoxId)) {
            throw toolError(-32003, "Target box is not in authorized scope");
          }

          await createNoteOnBranch(admin, ctx.userId, ctx.workspaceId, branchId, {
            title,
            markdownContent: content,
            boxId: resolvedBoxId,
            folderId,
            kind: "note",
          });
          applied++;
        } else if (opType === "update_note") {
          const noteId = String(op.note_id ?? "");
          if (!noteId) throw toolError(-32602, "note_id is required for update_note");
          const title = typeof op.title === "string" ? op.title : undefined;

          // Fetch current note to get title if not provided.
          const { getNoteById } = await import("@/server/repositories/note_repository");
          const note = await getNoteById(admin, noteId);
          if (!note) throw toolError(-32003, "Note not found");
          // Box scope narrowing for the note's containing box.
          if (!canAccessBox(ctx.scope, note.box_id)) {
            throw toolError(-32003, "Target box is not in authorized scope");
          }

          await updateNoteOnBranch(admin, ctx.userId, ctx.workspaceId, branchId, noteId, {
            title: title ?? note.title,
            markdownContent: content,
          });
          applied++;
        } else if (opType === "append_note") {
          const noteId = String(op.note_id ?? "");
          if (!noteId) throw toolError(-32602, "note_id is required for append_note");

          // Read current content (branch-aware), append, then update.
          const { getNoteById } = await import("@/server/repositories/note_repository");
          const { resolveBranchVersion } = await import("@/server/services/branch_service");
          const note = await getNoteById(admin, noteId);
          if (!note) throw toolError(-32003, "Note not found");
          // Box scope narrowing for the note's containing box.
          if (!canAccessBox(ctx.scope, note.box_id)) {
            throw toolError(-32003, "Target box is not in authorized scope");
          }

          // Check if there's already a branch version.
          const branchVersionId = await resolveBranchVersion(admin, branchId, "note", noteId);
          let currentContent = note.markdown_content ?? "";
          if (branchVersionId) {
            const { data: bv } = await admin
              .from("note_versions")
              .select("markdown_content")
              .eq("id", branchVersionId)
              .maybeSingle();
            if (bv) currentContent = bv.markdown_content;
          }

          const appended = currentContent + "\n" + content;
          if (appended.length > MAX_CONTENT_LENGTH) {
            throw toolError(-32602, `Appended content exceeds maximum length (${MAX_CONTENT_LENGTH} chars)`);
          }

          const title = typeof op.title === "string" ? op.title : note.title;
          await updateNoteOnBranch(admin, ctx.userId, ctx.workspaceId, branchId, noteId, {
            title,
            markdownContent: appended,
          });
          applied++;
        } else {
          throw toolError(-32602, `Unknown operation type: ${opType}`);
        }
      }

      const heads = await listBranchHeads(admin, branchId);

      await auditMcp(admin, {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        clientId: ctx.clientId,
        source: "oauth",
        objectType: "branch",
        objectId: branchId,
        eventType: "branch.mcp_write",
        metadata: { applied, head_count: heads.length },
      });

      return { applied, branch_id: branchId, head_count: heads.length };
    }

    case "get_branch_diff": {
      const branchId = String(args.branch_id ?? "");
      if (!branchId) throw toolError(-32602, "branch_id is required");

      const { getDraftBranch } = await import("@/server/services/branch_service");
      const branch = await getDraftBranch(admin, branchId);
      if (!branch || branch.workspace_id !== ctx.workspaceId) {
        throw toolError(-32003, "Branch not found");
      }

      // Information-disclosure guard: connection-authored branches are
      // only viewable by the client that authored them. A branch is
      // "authored by a connection" when either authored_by_client_id or
      // authored_by_connection_id is set. Human-authored branches (both
      // null) remain viewable by anyone with context:branch scope so
      // operators can review AI-vs-human provenance side by side.
      const branchAuthoredByConnection =
        branch.authored_by_client_id !== null ||
        branch.authored_by_connection_id !== null;
      if (
        branchAuthoredByConnection &&
        branch.authored_by_client_id !== ctx.clientId
      ) {
        throw toolError(
          -32003,
          "Cannot view diff of a branch owned by another client"
        );
      }

      const { getBranchDiff } = await import("@/server/services/branch_diff_service");
      const diff = await getBranchDiff(admin, branchId, ctx.workspaceId);
      if (!diff) throw toolError(-32003, "Branch not found");

      return {
        branch_id: diff.branchId,
        branch_name: diff.branchName,
        head_count: diff.headCount,
        total_bytes_added: diff.totalBytesAdded,
        total_bytes_removed: diff.totalBytesRemoved,
        rows: diff.rows.map((r) => ({
          object_type: r.objectType,
          object_id: r.objectId,
          display_name: r.displayName,
          branch_version_id: r.branchVersionId,
          branch_bytes: r.branchBytes,
          main_version_id: r.mainVersionId,
          main_bytes: r.mainBytes,
          main_moved_ahead: r.mainMovedAhead,
          main_trashed: r.mainTrashed,
        })),
        pending_ops: diff.pendingOps.map((op) => ({
          op_type: op.opType,
          object_type: op.objectType,
          object_id: op.objectId,
          display_name: op.displayName,
        })),
      };
    }

    case "list_branches": {
      const { listDraftBranches } = await import("@/server/services/branch_service");
      const status = typeof args.status === "string" ? args.status : undefined;
      const validStatuses = ["open", "promoted", "discarded", "rolled_back"];
      if (status && !validStatuses.includes(status)) {
        throw toolError(-32602, `status must be one of: ${validStatuses.join(", ")}`);
      }
      const branches = await listDraftBranches(admin, ctx.workspaceId, {
        status: status as
          | "open"
          | "promoted"
          | "discarded"
          | "rolled_back"
          | undefined,
      });
      return {
        branches: branches.map((b) => ({
          id: b.id,
          name: b.name,
          description: b.description,
          status: b.status,
          created_at: b.created_at,
          authored_by_client_id: b.authored_by_client_id ?? null,
        })),
      };
    }

    case "create_write_proposal": {
      // Import lazily so this huge service is only loaded for clients
      // that actually call it.
      const { createProposal, isQuotaExceeded } = await import("@/server/services/write_proposal_service");
      // Proposals were originally designed for connection-auth callers.
      // We synthesize the equivalent context from the OAuth identity:
      // the workspace, the acting user, and an OAuth-specific actor
      // handle embedded in a minimal ConnectionRequestContext shape.
      const { openChangeSet, commitChangeSet, recordChangeSetItem, abortChangeSet } =
        await import("@/server/services/change_set_service");

      // Validate required input shape before we open a change set so
      // bad requests don't pollute the audit stream with aborted rows.
      const proposalInput = args as {
        proposal_type?: string;
        target_note_id?: string;
        target_folder_id?: string;
        proposed_title?: string;
        proposed_content?: string;
        proposed_summary?: string;
        proposed_tags?: string[];
        rationale?: string;
      };
      const allowedTypes = new Set([
        "create_note",
        "update_note",
        "append_note",
        "replace_note",
      ]);
      if (!proposalInput.proposal_type || !allowedTypes.has(proposalInput.proposal_type)) {
        throw toolError(
          -32602,
          `proposal_type is required and must be one of: ${Array.from(allowedTypes).join(", ")}`
        );
      }
      if (
        (proposalInput.proposal_type === "update_note" ||
          proposalInput.proposal_type === "append_note" ||
          proposalInput.proposal_type === "replace_note") &&
        !proposalInput.target_note_id
      ) {
        throw toolError(
          -32602,
          `target_note_id is required for ${proposalInput.proposal_type} proposals`
        );
      }
      if (proposalInput.proposal_type === "create_note" && !proposalInput.target_folder_id) {
        throw toolError(-32602, "target_folder_id is required for create_note proposals");
      }
      if (
        typeof proposalInput.proposed_content !== "string" ||
        proposalInput.proposed_content.length === 0
      ) {
        throw toolError(-32602, "proposed_content is required");
      }

      // Build the ConnectionRequestContext the service expects. Same
      // pattern as create_generated_note above: allowedBoxIds is the
      // intersection of live workspace boxes and the token's granted
      // box set, and permission_mode is derived so the service's
      // canPropose() check passes.
      const { data: boxes } = await admin
        .from("boxes")
        .select("id")
        .eq("workspace_id", ctx.workspaceId)
        .neq("status", "trashed");
      const workspaceBoxIds = (boxes ?? []).map((b: { id: string }) => b.id);
      const allowedBoxIds = new Set(
        workspaceBoxIds.filter((id: string) => canAccessBox(ctx.scope, id))
      );
      const { getOrCreateOAuthConnection } = await import(
        "@/server/services/connection_service"
      );
      // OAuth clients have no token-based connection row, but a write proposal
      // stamps write_proposals.connection_id (a uuid FK to connections).
      // Resolve/create the real connection for this (workspace, client) so the
      // write succeeds and the agent is attributed + counted like any other.
      const oauthConn = await getOrCreateOAuthConnection(admin, {
        workspaceId: ctx.workspaceId,
        clientId: ctx.clientId,
        name: `OAuth app (${ctx.clientId})`,
      });
      const syntheticConnection = {
        connection: {
          id: oauthConn.id,
          workspace_id: ctx.workspaceId,
          name: `OAuth app (${ctx.clientId})`,
          description: null,
          connection_type: "mcp" as const,
          status: "active" as const,
          permission_mode: "propose_writes" as const,
          last_used_at: null,
          usage_count: 0,
          metadata: { oauth_client_id: ctx.clientId, oauth_user_id: ctx.userId },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        workspaceId: ctx.workspaceId,
        allowedBoxIds,
        tokenId: oauthConn.id,
      };

      const cs = await openChangeSet(admin, {
        workspace_id: ctx.workspaceId,
        origin: "proposal_approval",
        actor_type: "user",
        actor_id: ctx.userId,
        summary: `MCP proposal from ${ctx.clientId}`,
        metadata: { oauth_client: ctx.clientId },
      });

      try {
        // Actually create the proposal via the canonical service so the
        // approval flow (review + conflict detection + audit) stays
        // identical to the /api/v1/write_proposals path.
        const proposal = await createProposal(admin, syntheticConnection, {
          proposal_type: proposalInput.proposal_type as
            | "create_note"
            | "update_note"
            | "append_note"
            | "replace_note",
          target_note_id: proposalInput.target_note_id ?? null,
          target_folder_id: proposalInput.target_folder_id ?? null,
          proposed_title: proposalInput.proposed_title ?? null,
          proposed_content: proposalInput.proposed_content ?? null,
          proposed_summary: proposalInput.proposed_summary ?? null,
          proposed_tags: proposalInput.proposed_tags ?? null,
          rationale: proposalInput.rationale ?? null,
        });

        // Plan paywall — the workspace exhausted its per-period proposal
        // allowance. Abort the change set (nothing was written) and surface
        // a clear upgrade error to the agent.
        if (isQuotaExceeded(proposal)) {
          await abortChangeSet(admin, cs.id, "quota_exceeded").catch(() => {});
          throw toolError(
            -32004,
            `Plan limit reached: ${proposal.used}/${proposal.limit} write proposals used this billing period. Upgrade at ${proposal.upgradeUrl} to continue.`
          );
        }

        await recordChangeSetItem(admin, {
          change_set_id: cs.id,
          workspace_id: ctx.workspaceId,
          operation: "create",
          object_type: "note",
          object_id: proposal.id,
          after_snapshot: { client_id: ctx.clientId, proposal_id: proposal.id },
        });
        await commitChangeSet(admin, cs.id);
        return {
          ok: true,
          proposal_id: proposal.id,
          status: proposal.status,
          note: "Proposal submitted for human review. Approve it at /app/proposals in the Context Store UI.",
        };
      } catch (err) {
        try {
          await abortChangeSet(
            admin,
            cs.id,
            err instanceof Error ? err.message : "proposal failed"
          );
        } catch {
          // Abort failures are best-effort; the original error is more
          // important to surface.
        }
        throw toolError(-32000, err instanceof Error ? err.message : "Failed to submit proposal");
      }
    }

    case "get_handoff_brief": {
      const slug = toProjectSlug(String(args.project ?? ""));
      if (!slug) throw toolError(-32602, "project is not a usable identifier");

      const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
      if (!project) {
        return {
          found: false,
          message: `No relay history for '${slug}'. You are the first session on this project — log what you do so the next one is not.`,
        };
      }

      const { assembled } = await createBriefForProject(admin, ctx.workspaceId, {
        project_id: project.id,
        budget_tokens:
          typeof args.budget_tokens === "number" ? args.budget_tokens : undefined,
      });

      return {
        found: true,
        project: project.slug,
        brief: assembled.body,
        state: assembled.state,
        token_estimate: assembled.token_estimate,
        source_sessions: assembled.source_session_ids.length,
      };
    }

    case "list_agent_sessions": {
      const slug = toProjectSlug(String(args.project ?? ""));
      if (!slug) throw toolError(-32602, "project is not a usable identifier");

      const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
      if (!project) return { project: null, sessions: [] };

      const sessions = await listSessionsForProject(admin, project.id, {
        limit: typeof args.limit === "number" ? Math.min(100, args.limit) : 25,
      });
      return { project: project.slug, sessions };
    }

    case "log_agent_event": {
      const event = {
        event_type: String(args.event_type ?? "note"),
        summary: String(args.summary ?? ""),
        files: Array.isArray(args.files) ? (args.files as string[]) : undefined,
        client_event_id: args.client_event_id as string | undefined,
      };
      validateRelayBatch([event]);
      const { session } = await openOrResumeSession(admin, ctx.workspaceId, {
        project: args.project as string,
        external_id: args.session_external_id as string,
        account_label: args.account_label as string | undefined,
        agent_tool: "custom",
      });
      const result = await ingestEvents(admin, ctx.workspaceId, session.id, [event]);
      return {
        session_id: session.id,
        logged: result.accepted,
        duplicates: result.duplicates,
        sequence: result.last_sequence,
      };
    }

    case "search_agent_history": {
      const slug = toProjectSlug(String(args.project ?? ""));
      if (!slug) throw toolError(-32602, "project is not a usable identifier");

      const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
      if (!project) return { found: false, results: [] };

      const results = await searchTranscripts(admin, ctx.workspaceId, {
        projectId: project.id,
        query: String(args.query ?? ""),
        limit: typeof args.limit === "number" ? args.limit : 12,
      });

      return {
        found: results.length > 0,
        project: project.slug,
        results,
        next_step:
          results.length > 0
            ? "Call read_transcript_window with a hit's session_id and ordinal to read it in context."
            : "Nothing matched. The conversation may not have been captured for this project, or nobody discussed this.",
      };
    }

    case "read_transcript_window": {
      const sessionId = String(args.session_id ?? "");
      if (!sessionId) throw toolError(-32602, "session_id is required");

      return await readTranscriptWindow(admin, ctx.workspaceId, sessionId, {
        around: typeof args.around === "number" ? args.around : undefined,
        radius: typeof args.radius === "number" ? args.radius : undefined,
      });
    }

    case "check_in": {
      const { session } = await openOrResumeSession(admin, ctx.workspaceId, {
        project: args.project as string,
        external_id: args.session_external_id as string,
        account_label: args.account_label as string | undefined,
        agent_tool: "custom",
      });

      const result = await checkIn(admin, ctx.workspaceId, session.id, {
        intent: typeof args.intent === "string" ? args.intent : undefined,
        claim: Array.isArray(args.claim)
          ? (args.claim as ClaimRequest[])
          : undefined,
        release: Array.isArray(args.release)
          ? (args.release as string[])
          : undefined,
      });

      return result;
    }

    case "list_active_agents": {
      const slug = toProjectSlug(String(args.project ?? ""));
      if (!slug) throw toolError(-32602, "project is not a usable identifier");

      const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
      if (!project) return { project: null, agents: [] };

      const agents = await listActiveAgents(admin, project.id);
      return { project: project.slug, agents, active_count: agents.length };
    }

    case "list_eval_suites":
    case "get_eval_suite":
    case "create_eval_suite":
    case "add_eval_cases":
    case "verify":
    case "get_verification":
    case "set_eval_baseline":
    case "record_context":
    case "check_context_drift":
    case "get_context_record":
    case "list_context_drift":
    case "verify_state":
    case "verify_url":
    case "get_state_check":
      return dispatchEvalTool(name, args, ctx, admin);

    case "post_notice": {
      const slug = toProjectSlug(String(args.project ?? ""));
      if (!slug) throw toolError(-32602, "project is not a usable identifier");

      const project = await getProjectBySlug(admin, ctx.workspaceId, slug);
      if (!project) throw toolError(-32602, `No project '${slug}' in this workspace`);

      // The notice is attributed to the caller's session when it names one, so
      // peers can see who said it rather than getting anonymous chatter.
      let sessionId: string | null = null;
      if (args.session_external_id !== undefined || args.account_label !== undefined) {
        const { session } = await openOrResumeSession(admin, ctx.workspaceId, {
          project: String(args.project ?? ""),
          external_id: args.session_external_id as string,
          account_label: args.account_label as string | undefined,
          agent_tool: "custom",
        });
        sessionId = session.id;
      }

      const notice = await postNotice(admin, ctx.workspaceId, sessionId, {
        projectId: project.id,
        body: String(args.body ?? ""),
        kind: args.kind as "broadcast" | "direct" | "alert" | "question" | "answer",
      });

      if (args.answers_notice_id) {
        await answerNotice(admin, ctx.workspaceId, String(args.answers_notice_id));
      }

      return { notice_id: notice.id, posted_at: notice.created_at };
    }

    default:
      throw toolError(-32601, `Unknown tool: ${name}`);
  }
}

/** The eval tools: one service under them, its errors read back as JSON-RPC errors. */
async function dispatchEvalTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpCallContext,
  admin: ReturnType<typeof createAdminClient>,
): Promise<unknown> {
  const actor: EvalActor = { workspaceId: ctx.workspaceId, userId: ctx.userId, clientId: ctx.clientId };
  try {
    switch (name) {
      case "list_eval_suites": {
        const suites = await listSuites(admin, actor);
        return {
          suites: suites.map((s) => ({
            id: s.id,
            slug: s.slug,
            name: s.name,
            description: s.description,
            pass_threshold: s.pass_threshold,
            baseline_run_id: s.baseline_run_id,
          })),
        };
      }
      case "get_eval_suite": {
        const d = await getSuiteDetail(admin, actor, String(args.suite ?? ""));
        return {
          suite: { id: d.suite.id, slug: d.suite.slug, name: d.suite.name, description: d.suite.description, pass_threshold: d.suite.pass_threshold },
          baseline: d.baseline ? { run_id: d.baseline.id, pass_rate: d.baseline.pass_rate } : null,
          cases: d.cases.map((c) => ({ key: c.key, input: c.input, expected: c.expected, grader: c.grader, must: c.must })),
          runs: d.runs.map((r) => ({ run_id: r.id, subject: r.subject_urn, verdict: r.verdict, pass_rate: r.pass_rate, at: r.created_at })),
        };
      }
      case "create_eval_suite": {
        const { suite, cases } = await createSuite(admin, actor, args);
        return { suite: { id: suite.id, slug: suite.slug, name: suite.name, pass_threshold: suite.pass_threshold }, cases: cases.length };
      }
      case "add_eval_cases": {
        const cases = await addCases(admin, actor, String(args.suite ?? ""), args.cases);
        return { suite: String(args.suite), written: cases.map((c) => c.key) };
      }
      case "verify":
        return await verify(admin, actor, args);
      case "get_verification": {
        const { run, suite, results } = await getRunDetail(admin, actor, String(args.run_id ?? ""));
        return {
          run_id: run.id,
          subject: run.subject_urn,
          suite: { id: suite.id, slug: suite.slug, name: suite.name },
          verdict: run.verdict,
          pass_rate: run.pass_rate,
          baseline_pass_rate: run.baseline_pass_rate,
          regressed: run.regressed,
          passed: run.passed,
          failed: run.failed,
          unevaluable: run.unevaluable,
          total: run.total,
          reasons: run.reasons,
          at: run.created_at,
          evidence: results.map((r) => ({ case: r.case_key, result: r.result, detail: r.detail, must: r.must, grader: r.grader })),
        };
      }
      case "set_eval_baseline":
        return await setBaseline(admin, actor, String(args.run_id ?? ""));
      case "record_context":
        return await recordContext(admin, actor, args, { schedule: scheduleDriftCheck });
      case "check_context_drift":
        return await checkDrift(admin, actor, String(args.record_id ?? ""));
      case "get_context_record": {
        const { record, items } = await getRecordDetail(admin, actor, String(args.record_id ?? ""));
        return {
          record_id: record.id,
          agent: record.agent_ref,
          run: record.run_ref,
          decision: record.decision,
          subject: record.subject_urn,
          decided_at: record.decided_at,
          drift: record.drift_status,
          checked_at: record.checked_at,
          beliefs: items.map((i) => ({
            kind: i.kind,
            ref: i.ref,
            urn: i.urn,
            hash: i.hash,
            excerpt: i.excerpt,
            observed_at: i.observed_at,
            facts: i.facts,
            result: i.result,
            detail: i.detail,
          })),
        };
      }
      case "list_context_drift": {
        const report = await driftReport(admin, actor, {
          agent: typeof args.agent === "string" ? args.agent : undefined,
          run: typeof args.run === "string" ? args.run : undefined,
        });
        return { agents: report.agents.slice(0, 100), runs: report.runs.slice(0, 100) };
      }
      case "verify_state":
        return await verifyState(admin, actor, args, { allow: GRAPH_EFFECTS });
      case "verify_url":
        return await verifyState(admin, actor, { ...args, effect: "url_serves" }, { allow: ["url_serves"] });
      case "get_state_check": {
        const c = await getStateCheckDetail(admin, actor, String(args.check_id ?? ""));
        return { check_id: c.id, effect: c.effect, subject: c.subject, claimed: c.claimed, ...stateCheck(c.result, c.evidence), agent: c.agent_ref, run: c.run_ref, at: c.created_at };
      }
    }
  } catch (err) {
    if (err instanceof ValidationError) throw toolError(-32602, err.message);
    if (err instanceof NotFoundError) throw toolError(-32004, err.message);
    if (err instanceof ConflictError) throw toolError(-32009, err.message);
    if (err instanceof AppError) throw toolError(-32603, "Tool error");
    throw err;
  }
  throw toolError(-32601, `Unknown tool: ${name}`);
}

function toolError(code: number, message: string): Error {
  const e = new Error(message) as Error & { rpcCode?: number };
  e.rpcCode = code;
  return e;
}

// ─── Entry points ────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  if (req.headers.get("authorization")?.startsWith("Bearer pgl_") && isPrismaVerificationEnabled())
    return evaluationMcp(prismaDatabase(), req);
  let body: JsonRpcRequest;
  try {
    body = (await req.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(body?.id ?? null, -32600, "Invalid request");
  }

  const authn = await resolveMcpContext(req);
  if (!authn.ok) {
    // Respond with a WWW-Authenticate hint to help connectors discover
    // the OAuth authorize URL (per RFC 6750).
    return NextResponse.json(
      { jsonrpc: "2.0", id: body.id, error: { code: -32001, message: authn.error } },
      {
        status: authn.status,
        headers: {
          "WWW-Authenticate":
            `Bearer realm="context-store", error="invalid_token", error_description="${authn.error}"`,
        },
      }
    );
  }
  const { ctx } = authn;

  switch (body.method) {
    case "initialize":
      return rpcResult(body.id, {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "context-store", version: "1.0.0" },
        capabilities: { tools: {} },
      });

    case "ping":
      // MCP requires every server to answer ping with an empty result.
      return rpcResult(body.id, {});

    case "tools/list":
      // Only advertise the tools the token's scopes cover. Connectors
      // see a minimal menu that reflects what they actually can do.
      return rpcResult(body.id, {
        tools: TOOLS
          .filter((t) => hasScope(ctx.scope, t.scope) && !(legacyEvaluationTool(t.name) && isPrismaVerificationEnabled()))
          .map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            // What the manifest's mcp.tools declares, so the gateway and the
            // caller are told the same thing.
            annotations: toolAnnotations(t.name),
            // The Admetos MCP gateway lists a tool only when the token it
            // holds for the caller carries this scope.
            _meta: { "com.admetos/scopes": [admetosScopeForTool([t.scope, ...(t.extraScopes ?? [])])] },
          })),
      });

    case "tools/call": {
      const params = (body.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      if (!params.name) return rpcError(body.id, -32602, "name is required");
      try {
        // A target named by its Poggle URN is read back to the id the tool takes.
        const args = targetArguments(params.name, params.arguments) ?? params.arguments ?? {};
        const result = await dispatchTool(params.name, args, ctx);

        // Audit every tool call so machine activity is traceable.
        // Use the unified auditMcp writer so the attribution shape
        // (actor = user, oauth_client_id in metadata) is consistent
        // across every MCP-routed event.
        const admin = createAdminClient();
        await auditMcp(admin, {
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          clientId: ctx.clientId,
          source: "oauth",
          objectType: "oauth_client",
          objectId: ctx.clientId,
          eventType: `mcp.tool.called.${params.name}`,
          metadata: { scope: ctx.scope },
        });
        // Retain a low-cardinality structural event for legacy
        // queries that group by object_type='oauth_client'.
        void createAuditEvent;

        return rpcResult(body.id, {
          content: [
            { type: "text", text: JSON.stringify(result, null, 2) },
          ],
          // The same answer as structured content, which is what an observe
          // or compensation pointer (`/result/...`) in the manifest reads.
          ...(result && typeof result === "object" && !Array.isArray(result)
            ? { structuredContent: result }
            : {}),
        });
      } catch (err) {
        if (params.name === "log_agent_event" || params.name === "check_in" || params.name === "post_notice") {
          if (err instanceof RelayEvidenceError) return rpcError(body.id, -32009, err.message, { code: err.code });
          if (err instanceof ConflictError) return rpcError(body.id, -32009, "Session conflict. Check the original session.");
          if (err instanceof ValidationError) return rpcError(body.id, -32602, "Invalid relay request.");
          if (err instanceof AppError) return rpcError(body.id, -32603, "Relay request unconfirmed.");
        }
        const e = err as Error & { rpcCode?: number };
        return rpcError(body.id, e.rpcCode ?? -32603, e.message ?? "Tool error");
      }
    }

    default:
      return rpcError(body.id, -32601, `Method not found: ${body.method}`);
  }
}

// RFC 9728: Protected Resource Metadata (advertised at the protected
// resource itself so connectors can discover which authorization server
// to use).
export async function GET() {
  const issuer = getCanonicalBaseUrl();
  return NextResponse.json({
    resource: `${issuer}/api/mcp`,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
    resource_documentation: `${issuer}/docs/mcp_oauth_and_secure_connector_architecture_v1.md`,
  });
}
