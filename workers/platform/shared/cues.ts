// Product Pro identifiers, compiled media are supplied only by the release build.
export const cues = [
  'account-switch',
  'agent-created',
  'button-click',
  'click',
  'close',
  'confirmation',
  'error',
  'invalid-submit',
  'popup-open',
  'radio-select',
  'send',
  'sidebar-open',
  'task-complete',
  'undo',
  'unsaved-changes-confirmation',
  'wizard-complete',
] as const
export type Cue = (typeof cues)[number]
export const defaultSounds = {
  review: 'popup-open',
  blocked: 'error',
  accepted: 'task-complete',
  handoff: 'send',
  updates: 'confirmation',
  incidents: 'popup-open',
} as const
export type Topic = keyof typeof defaultSounds
export const topics = Object.keys(defaultSounds) as Topic[]
