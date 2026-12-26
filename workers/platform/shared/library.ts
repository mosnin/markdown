import {
  SOURCE_FORMAT,
  SKILL_AGENT_FORMATS,
  AGENT_TYPE,
} from '../../../src/server/domain/constants/object_constants'

export const sourceKinds = ['file', 'skill', 'agent'] as const
export type SourceKind = (typeof sourceKinds)[number]
export const profileKinds = Object.values(AGENT_TYPE)
export const textFormats = Object.values(SOURCE_FORMAT).filter((f) => f !== 'binary' && f !== 'markdown')
export function formatsFor(kind: SourceKind): readonly string[] {
  return kind === 'file' ? textFormats : SKILL_AGENT_FORMATS
}
export const maxSourceSize = 50000
export const layerLimit = 9 // Box, then eight folder levels.
export const sourceLabel = (kind: string) =>
  kind === 'agent' ? 'Agent profile' : kind === 'skill' ? 'Skill' : kind === 'file' ? 'File' : 'Note'
const extensions: Record<string, string> = {
  txt: 'plain_text',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  py: 'python',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  jsx: 'javascript',
  sh: 'shell',
  sql: 'sql',
  html: 'html',
  htm: 'html',
  css: 'css',
  md: 'markdown',
  markdown: 'markdown',
}
export function formatForFilename(name: string) {
  return extensions[name.split('.').at(-1)?.toLowerCase() || ''] || 'plain_text'
}
// These names are suggestions for a download. They are never interpreted
// as a path. Hosts must choose a local destination themselves.
export function validFilename(s: string) {
  return (
    s.length > 0 &&
    s.length <= 160 &&
    s === s.trim() &&
    !s.endsWith('.') &&
    !/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/u.test(s) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)
  )
}
