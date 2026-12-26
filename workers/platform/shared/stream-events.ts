// Public, finite projections. Every event here is retained as durable
// evidence. Checkpoints, personal activity and private text are excluded.
export const topics = {
  work: [
    'work.planned',
    'work.handoff',
    'work.review',
    'work.accepted',
    'work.blocked',
    'work.cancel',
    'work.reopen',
    'work.reopened',
    'work.revise',
    'review.accept',
    'review.return',
    'session.expired',
  ],
  verification: ['verification.pass', 'verification.fail', 'verification.hold'],
  changes: [
    'note.saved',
    'change.requested',
    'change.promote',
    'change.undone',
    'library.source',
    'library.import',
  ],
  workflows: [
    'workflow.started',
    'workflow.complete',
    'workflow.held',
    'workflow.cancelled',
    'workflow.invalidated',
    'workflow.skipped',
  ],
  tools: [
    'tool.pending',
    'tool.approved',
    'tool.rejected',
    'tool.started',
    'tool.confirmed',
    'tool.no_effect',
    'tool.reported',
    'tool.unknown',
    'tool.expired',
    'tool.cancelled',
  ],
  effects: ['effect.verified', 'effect.refuted', 'effect.unknown'],
  rollouts: [
    'rollout.halted',
    'rollout.complete',
    'rollout.approve',
    'rollout.canary',
    'rollout.reject',
    'rollout.resume',
    'rollout.submit',
    'rollout.hold',
  ],
} as const
export const topicNames = Object.keys(topics) as (keyof typeof topics)[]
export const busKinds = ['verification.pass', 'verification.fail'] as const
export const maxStreams = 32
export const streamLease = 60_000
export const maxAttempts = 8
