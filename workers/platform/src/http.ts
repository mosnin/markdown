import { MaterialError, parseMaterial } from '../shared/material'
import { check, Problem, type Row } from './model'
import type { Auth, Env, Reply } from './interfaces'

export const origin = 'https://poggle.admetos.si'
export const loginCookie = '__Host-poggle-authorization'
export const sessionCookie = '__Host-poggle-session'
export function cookie(key: string, value: string, seconds: number) {
  return (
    key +
    '=' +
    value +
    '; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=' +
    Math.max(0, Math.floor(seconds))
  )
}
export function handle(r: Request, key: string) {
  const all = (r.headers.get('cookie') || '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(key + '='))
  return all.length === 1 ? all[0]!.slice(key.length + 1) : ''
}
export function authorize(r: Request, bearerOnly = false): Auth {
  const token = r.headers.get('authorization')
  if (token || bearerOnly) {
    const value = /^Bearer ([A-Za-z0-9._~-]{20,16000})$/i.exec(token ?? '')?.[1]
    check(value, 401, 'invalid_token', 'Use a project grant from Poggle settings.')
    return { type: 'bearer', value }
  }
  const value = handle(r, sessionCookie)
  check(value, 401, 'reauthorize', 'Sign in with Admetos.')
  if (r.method !== 'GET') {
    check(
      r.headers.get('origin') === origin && r.headers.get('x-poggle-client') === 'workspace',
      403,
      'origin_required',
      'Use Poggle in the signed-in tab.',
    )
  }
  return { type: 'browser', value }
}
export function unwrap<T>(r: Reply<T>): T {
  if (r.ok) return r.value
  const messages: Record<string, string> = {
    reauthorize: 'Sign in again with Admetos.',
    identity_unavailable: 'Admetos could not verify access. Try again.',
    manager_required: 'Only workspace owners and admins have this permission.',
    workspace_mismatch: 'Choose the requested Admetos workspace.',
    project_grant_required: 'Ask your Admetos administrator to assign this agent to a project.',
    check_existing_grants: 'Review existing grants before issuing another key.',
    agent_unknown: 'This agent is not registered in this workspace.',
    subject_not_self: 'Use your own Admetos identity or a registered Govern agent.',
    library_unavailable: 'This Admetos account does not have a Personal Spaces library.',
    library_reconnect: 'Reconnect Personal Spaces in this workspace.',
    library_offline: 'Admetos could not return the library. Try again.',
    library_input: 'Check the selected page and fields.',
    page_unavailable: 'This page is unavailable. Reopen the library.',
    checkpoint_conflict: 'This checkpoint could not be confirmed. Check the page and recent entries.',
    library_read_only: 'Authorize checkpoint access first.',
    personal_only: 'Open your personal Admetos workspace.',
    consent_required: 'Grant Poggle access to the selected Admetos workspace.',
    grant_not_found: 'No matching project grant was found.',
    invalid_duration: 'Choose a grant lifetime of 1 to 720 hours.',
  }
  throw new Problem(r.status, r.code, messages[r.code] || 'Admetos could not authorize this request.')
}
export function redirect(target: string, ...cookies: string[]) {
  const headers = new Headers({ location: target })
  for (const value of cookies) headers.append('set-cookie', value)
  return new Response(null, { status: 303, headers })
}
export async function readBody(request: Request, limit = 512 * 1024): Promise<Row> {
  check(
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json',
    415,
    'json_required',
    'Use application/json.',
  )
  check(
    Number(request.headers.get('content-length') || 0) <= limit,
    413,
    'body_too_large',
    'Use a smaller request.',
  )
  const reader = request.body?.getReader()
  check(reader, 400, 'missing_body', 'Send a JSON object.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let length = 0,
    content = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        await reader.cancel()
        throw new Problem(413, 'body_too_large', 'Use a smaller request.')
      }
      content += decoder.decode(value, { stream: true })
    }
    const result = parseMaterial(content + decoder.decode())
    check(
      result && typeof result === 'object' && !Array.isArray(result),
      400,
      'invalid_body',
      'Send one JSON object.',
    )
    return result
  } catch (e) {
    if (e instanceof Problem) throw e
    if (e instanceof MaterialError) throw new Problem(400, 'invalid_json', e.message)
    throw new Problem(400, 'invalid_json', 'Send valid UTF-8 JSON.')
  }
}
export function verb(request: Request, method: string) {
  check(request.method === method, 405, 'method_not_allowed', 'Use ' + method + '.')
}
export function secure(res: Response, trace: string, request: Request) {
  if (res.status === 101) return res
  const response = new Response(res.body, res)
  const h = response.headers
  if (!h.has('cache-control')) h.set('cache-control', 'private, no-store')
  h.set('x-content-type-options', 'nosniff')
  h.set('referrer-policy', 'no-referrer')
  h.set('x-frame-options', 'DENY')
  const path = new URL(request.url).pathname
  const editor =
    res.status === 200 &&
    (path === '/app' || path.startsWith('/app/')) &&
    h.get('content-type')?.startsWith('text/html')
  h.set(
    'permissions-policy',
    'camera=(), microphone=' + (editor ? '(self)' : '()') + ', geolocation=(), payment=(), usb=()',
  )
  h.set('strict-transport-security', 'max-age=31536000')
  h.set('cross-origin-opener-policy', 'same-origin')
  h.set('cross-origin-resource-policy', 'same-origin')
  h.set(
    'content-security-policy',
    "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self'" +
      (editor ? ' blob:' : '') +
      "; script-src 'self'; connect-src 'self' wss://poggle.admetos.si; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'",
  )
  h.set('x-request-id', trace)
  if (res.status === 401) h.set('www-authenticate', 'Bearer realm="Poggle", error="invalid_token"')
  if (['/mcp', '/api/mcp', '/mcp/apps/poggle'].includes(path)) {
    const from = request.headers.get('origin')
    if (from && [origin, 'https://admetos.si', 'https://chatgpt.com', 'https://claude.ai'].includes(from)) {
      h.set('access-control-allow-origin', from)
      h.set('vary', 'Origin')
      h.set(
        'access-control-allow-headers',
        'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, idempotency-key, x-poggle-actor, x-poggle-workspace, x-poggle-project',
      )
      h.set('access-control-allow-methods', 'POST, OPTIONS')
      h.set('access-control-expose-headers', 'www-authenticate, x-request-id')
    }
  }
  return response
}
export async function rate(env: Env, request: Request, login: boolean) {
  const limiter = login ? env.LOGIN_LIMIT : env.CLIENT_LIMIT
  if (limiter) {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown'
    check(
      (await limiter.limit({ key: ip })).success,
      429,
      'rate_limited',
      'Slow down and retry in one minute.',
    )
  }
}
