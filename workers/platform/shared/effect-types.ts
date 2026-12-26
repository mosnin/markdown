export const documentTargets = {
  issuer: 'https://admetos.si/.well-known/openid-configuration',
  docs: 'https://docs.admetos.si/poggle',
} as const
export const fields = ['state', 'status', 'is', 'outcome', 'due', 'bytes'] as const
export const conditions = {
  record_exists: 'Record exists',
  field_changed: 'Field matches',
  record_deleted: 'Deletion recorded',
  message_sent: 'Message published',
  url_serves: 'Page responds',
} as const
