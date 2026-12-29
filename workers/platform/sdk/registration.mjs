import { digestJson } from '../shared/attest.ts'
import { parseMaterial } from '../shared/material.ts'
import { serviceReview } from '../shared/activation.ts'
import { PoggleError } from './errors.mjs'

// This value is reviewed with the kit. Never learn it from discovery or an
// agent message. A permission change needs an explicit change here too.
export const reviewedManifest = '83d14e09dd7f802bb5dd4faa2bc0b81e6c832b24c035151aed2a8ce5c53f4bc1'
const target = 'https://poggle.admetos.si/.well-known/admetos-app.json'
const limit = 64 * 1024

async function declaration(response) {
  if (
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== target) ||
    !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length')) > limit ||
    !response.body
  ) {
    await response.body?.cancel()
    throw new PoggleError('manifest_unavailable')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new PoggleError('body_too_large')
    chunks.push(chunk)
  }
  try {
    return parseMaterial(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new PoggleError('invalid_manifest')
  }
}

// A single public, credential-free read. A match says nothing about client
// registration, installation, consent or which tools this runner can call.
export async function checkManifest({ manifestPin, summary = false, signal, fetcher = fetch } = {}) {
  const review = serviceReview(manifestPin)
  if (!review) throw new PoggleError('manifest_pin_required')
  if (manifestPin !== reviewedManifest) return { status: 'hold', reason: 'kit_mismatch' }
  let response, manifest
  try {
    const timeout = AbortSignal.timeout(10000)
    response = await fetcher(target, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    manifest = await declaration(response)
  } catch (error) {
    if (error instanceof PoggleError) throw error
    throw new PoggleError('manifest_unavailable')
  }
  if (
    (await digestJson(manifest)) !== manifestPin ||
    response.headers.get('x-poggle-manifest-sha256') !== manifestPin
  )
    return { status: 'hold', reason: 'manifest_mismatch' }
  const tools = manifest.mcp.tools
  const writes = tools.filter((t) => t.effect === 'write')
  const result = {
    status: 'matched',
    tools: tools.length,
    writes: writes.length,
    irreversible: writes.filter((t) => t.irreversible).map((t) => t.name),
  }
  if (summary) return result
  return {
    ...result,
    manifestPin,
    review,
    scopes: manifest.auth.scopes,
    agents: manifest.auth.agents.scopes,
    events: manifest.events.publishes.map((p) => p.type),
    objects: manifest.objects.map((o) => o.kind),
    reads: tools.filter((t) => t.effect === 'read').map((t) => t.name),
    limits: Object.fromEntries(writes.map((t) => [t.name, t.cardinality.records])),
  }
}
