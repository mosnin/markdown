// These are adapters for selected record fields, never a tool router.
// The SDK builds arguments. The user or task cannot supply a request body.
// Every output variant must independently identify the original record.
export type ProductRead = {
  tool: string
  argument: string
  fixed?: Record<string, string | boolean | number>
  form?: 'urn'
  echo?: string
  variants: { at?: string; id: string; fields: Record<string, string> }[]
}
export const productReads: Readonly<Record<string, ProductRead>> = {
  'operate.task': {
    tool: 'get_task',
    argument: 'taskId',
    variants: [
      {
        at: 'result',
        id: 'taskId',
        fields: {
          statusId: 'status.statusId',
          category: 'status.category',
          requiresApproval: 'requiresApproval',
          priority: 'priority',
        },
      },
      // The person route returns statusId beside the list of possible statuses.
      { id: 'id', fields: { statusId: 'statusId', priority: 'priority', category: 'selected.category' } },
    ],
  },
  'orbit.task': {
    tool: 'research_read',
    argument: 'id',
    fixed: { view: 'task', index: true },
    variants: [{ at: 'task', id: 'id', fields: { state: 'state', revision: 'revision' } }],
  },
  'pipes.run': {
    tool: 'get_run',
    argument: 'runId',
    variants: [{ id: 'id', fields: { status: 'status', revision: 'rev', endedAt: 'endedAt' } }],
  },
  // This profile is deliberately limited to the status view. Never send a
  // quote, a search request, a rank or an instruction to run work.
  'pipes.sweep': {
    tool: 'inspect_sweep',
    argument: 'id',
    fixed: { view: 'status', limit: 1 },
    variants: [
      {
        id: 'id',
        fields: {
          state: 'state',
          revision: 'rev',
          release: 'release',
          parts: 'parts',
          done: 'done',
          held: 'held',
          decision: 'decision.id',
          confirmed: 'final.confirmed',
          safe: 'final.safe',
          improved: 'final.improved',
        },
      },
    ],
  },
  'glove.demo_flow': {
    tool: 'get_demo_flow_summary',
    argument: 'flowId',
    variants: [{ id: 'flowId', fields: { status: 'status', ctaAvailable: 'ctaAvailable' } }],
  },
  'stored.memory': {
    tool: 'memory_get',
    argument: 'id',
    variants: [{ id: 'id', fields: { status: 'status', type: 'type', createdAt: 'createdAt' } }],
  },
  'scalar.company': {
    tool: 'get_entity',
    argument: 'id',
    // Require a server that supports the contact-free projection. A legacy
    // schema fails discovery before any company data is requested.
    fixed: { summary: true },
    variants: [{ id: 'id', fields: { status: 'status', updatedAt: 'updatedAt' } }],
  },
  'overkill.task': {
    tool: 'read_record',
    argument: 'record',
    form: 'urn',
    echo: 'task:',
    variants: [{ id: 'key', fields: { updated: 'updated' } }],
  },
  'cadre.bot': {
    tool: 'cadre_get_agent',
    argument: 'botId',
    variants: [
      { at: 'value', id: 'id', fields: { status: 'status', updatedAt: 'updatedAt', spaceId: 'spaceId' } },
      { id: 'id', fields: { status: 'status', updatedAt: 'updatedAt', spaceId: 'spaceId' } },
    ],
  },
}
export const cardFields: Readonly<Record<string, readonly string[]>> = {
  agent: ['status', 'health', 'lastActiveAt'],
  work: ['state', 'due'],
  run: ['state'],
  file: ['bytes'],
  meeting: ['starts', 'ends'],
  claim: ['state', 'outcome', 'due'],
}
export const relations = ['from', 'about', 'part_of', 'blocks', 'mentions', 'result_of', 'same_as'] as const

// Orbit tasks and Fabric1 searches have specific ID formats.
// The shared graph can also contain aliases, so apply this only to direct reads.
export function supportsDirectId(app: string, id: string, kind?: string) {
  if (app === 'pipes' && kind === 'sweep') return /^sw_[0-9a-f]{40}$/.test(id)
  return app !== 'orbit' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
}
export const operateStates: Readonly<Record<string, string>> = {
  open: 'open',
  in_progress: 'active',
  complete: 'done',
  closed: 'canceled',
}
