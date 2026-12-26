// Only constrained machine-readable hints escape the transport. Never
// propagate a downstream error's text, arguments, bearer or destination.
export class PoggleError extends Error {
  constructor(code, status = 0, { key, request, afterSeconds, approval, trace, expiresAt } = {}) {
    super('Poggle ' + code)
    this.name = 'PoggleError'
    this.code = code
    this.status = status
    if (key) this.key = key
    if (request) this.request = request
    if (afterSeconds) this.afterSeconds = afterSeconds
    if (typeof approval === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(approval)) this.approval = approval
    if (typeof trace === 'string' && /^[0-9a-f]{32}$/i.test(trace)) this.trace = trace
    if (typeof expiresAt === 'string' && Number.isFinite(Date.parse(expiresAt)))
      this.expiresAt = new Date(expiresAt).toISOString()
  }
}
export function recoveryHints(e) {
  return e instanceof PoggleError
    ? {
        ...(e.trace ? { trace: e.trace } : {}),
        ...(e.approval ? { approval: e.approval } : {}),
        ...(e.expiresAt ? { expiresAt: e.expiresAt } : {}),
      }
    : {}
}
