// Node 24 and newer. No dynamic service URLs or code from work items.
import { walkGraph } from './graph.mjs'
import { collectDeliveries, inspectDeliveries, reviewDeliveryPlan } from '../shared/delivery-review.ts'
import {
  collectResultFile,
  inspectResultFile,
  reconcileResult,
  ResultError,
} from '../shared/result-archive.ts'
import { checkRequest, verifyConnection } from '../shared/connection-proof.ts'
import { verifyCapacity } from '../shared/capacity-replay.ts'
import { checkChain } from '../shared/chain.ts'
import { ProjectTransport } from './mcp.mjs'
import { PoggleError, recoveryHints } from './errors.mjs'
import { reviewRubrics } from './rubrics.mjs'
import { replayRubric } from '../shared/rubric-replay.ts'
import { checkReading, hostedTotals, replayBuiltin, replayVerified } from '../shared/replay.ts'
import { setTimeout as delay } from 'node:timers/promises'
import {
  checkAttestation,
  trustedSigningKey,
  checkEffectProof,
  digestJson,
  checkWorkflowGraph,
  reviewWorkflowPlan,
} from '../shared/attest.ts'

export { checkAttestation, checkEffectProof, digestJson }
function archiveFailure(e) {
  if (e instanceof ResultError) throw new PoggleError(e.code)
  throw e
}
// Offline. The caller supplies the workspace fingerprint and intended work
// from an independent record. No credential or network connection is used.
export async function verifyResultFile(file, expected) {
  return inspectResultFile(file, expected).catch(archiveFailure)
}
// A saved selection is compared with the host's approved plan and pins.
export async function verifyDeliveries(file, plan, authority) {
  return inspectDeliveries(file, plan, authority).catch(archiveFailure)
}
export async function deliveryPlan(plan) {
  const { plan: checked, fingerprint, minimumReads } = await reviewDeliveryPlan(plan).catch(archiveFailure)
  return {
    status: 'local',
    fingerprint,
    selected: checked.targets.length,
    review: checked.review,
    reproduce: checked.reproduce,
    minimumReads,
    readLimit: checked.readLimit,
  }
}
// Only pass this projection to a model after verifying the signed pages.
export function deliverySummary({
  status,
  selected,
  checked,
  missingReviews,
  missingReproductions,
  expires,
}) {
  return {
    status,
    selected,
    checked,
    ...(missingReviews ? { missingReviews } : {}),
    ...(missingReproductions ? { missingReproductions } : {}),
    ...(expires ? { expires } : {}),
  }
}
export function resultSummary(report) {
  const { status, checked, manual, independent, reproduced, included, digest, expires } = report
  return {
    status,
    checked,
    manual,
    independent,
    reproduced,
    included,
    digest,
    ...(status === 'confirmed' ? { expires } : {}),
  }
}
export const endpoint = 'https://poggle.admetos.si/api/v1'
const reads = new Set([
  'connection.proof',
  'effects',
  'effect',
  'effect.proof',
  'streams',
  'stream',
  'workflows',
  'workflow',
  'workflow.run',
  'workflow.capacity',
  'library',
  'source',
  'related',
  'search',
  'search.status',
  'catalog',
  'paths',
  'rollouts',
  'rollout',
  'assumptions',
  'delivery',
  'session.control',
  'session.assignment',
  'fleet.preview',
  'memory.policy',
  'transcript',
  'file.notes',
  'tools',
  'tool',
  'reconcile',
  'focus',
  'object',
  'projects',
  'work',
  'brief',
  'task',
  'events',
  'graph',
  'graph.trace',
  'graph.links',
  'notes',
  'note',
  'changes',
  'change',
  'change.policy',
  'suites',
  'suite',
  'runs',
  'run',
  'sessions',
  'handoffs',
  'analytics',
  'agents',
  'receipt',
  'proof',
  'proof.key',
  'result.page',
  'attestation',
  'witness.read',
])
const writes = new Set([
  'effect.check',
  'stream.dispatch',
  'workflow.start',
  'work.plan',
  'work.claim',
  'work.step',
  'verify',
  'witness',
  'change.propose',
  'rollout.sample',
  'tool.call',
  'session.record',
])
const withProject = new Set([
  'connection.proof',
  'result.page',
  'fleet.preview',
  'effects',
  'streams',
  'workflows',
  'library',
  'search',
  'search.status',
  'memory.policy',
  'file.notes',
  'rollouts',
  'assumptions',
  'focus',
  'projects',
  'work',
  'events',
  'graph',
  'graph.trace',
  'graph.links',
  'notes',
  'suites',
  'suite',
  'runs',
  'sessions',
  'handoffs',
  'analytics',
  'agents',
  'work.plan',
  'work.claim',
  'change.propose',
  'change.policy',
  'changes',
  'verify',
])
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,127}$/
const retryable = new Set([408, 429, 500, 502, 503, 504])
const validKey = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{7,119}$/

export { PoggleError } from './errors.mjs'
const guard = (condition, code) => {
  if (!condition) throw new PoggleError(code)
}
const asObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
const unique = () => crypto.randomUUID()
const checkScope = (v) => typeof v === 'string' && id.test(v)
const reportError = (e, key) =>
  e instanceof PoggleError ? e : new PoggleError('transport_uncertain', 0, { key })
function encode(value) {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new PoggleError('invalid_number')
    return v
  })
}
function readResult(row) {
  if (row?.status !== 200 || row.error)
    throw new PoggleError(row?.error?.code || 'read_unavailable', row?.status, recoveryHints(row?.error))
  return row.data
}
// Only locally verified claims cross the lease boundary. A field in a
// report response cannot substitute for the host's attestation check.
const verifiedSubmission = Symbol('verifiedSubmission')
export const submittedClaims = (row) => row?.[verifiedSubmission]
export class Poggle {
  #credential
  #mcp
  #send
  #attempts
  #timeout
  #actor
  #pin
  #onWrite
  #approvedActor
  #offset = 0
  constructor({
    token,
    transport = 'api',
    team,
    gatewayToken,
    org,
    project,
    actor,
    pin,
    fetch: send = globalThis.fetch,
    attempts = 3,
    timeoutMs = 12000,
    onWrite,
  }) {
    guard(['api', 'mcp', 'admetos'].includes(transport), 'invalid_transport')
    if (transport === 'admetos') {
      guard(!token && gatewayToken, 'gateway_token_required')
      token = gatewayToken
    } else guard(!gatewayToken && !team, 'invalid_transport')
    guard(
      typeof token === 'function' || (typeof token === 'string' && token.length >= 20),
      'token_required',
    )
    guard(checkScope(org) && checkScope(project), 'scope_required')
    guard(!actor || /^agent:[\w-]{1,136}$/.test(actor), 'invalid_actor')
    guard(
      Number.isInteger(attempts) &&
        attempts >= 1 &&
        attempts <= 5 &&
        Number.isInteger(timeoutMs) &&
        timeoutMs >= 500 &&
        timeoutMs <= 60000,
      'invalid_transport',
    )
    this.#credential = typeof token === 'function' ? token : () => token
    if (transport !== 'api')
      this.#mcp = new ProjectTransport({
        transport,
        team,
        org,
        project,
        send,
        credential: this.#credential,
        timeout: timeoutMs,
      })
    this.#send = send
    this.#timeout = timeoutMs
    this.#attempts = attempts
    this.#actor = actor
    this.#approvedActor = actor
    this.#onWrite = onWrite
    this.#pin = pin
    Object.defineProperties(this, {
      transport: { value: transport, enumerable: true },
      team: { value: team, enumerable: true },
      org: { value: org, enumerable: true },
      project: { value: project, enumerable: true },
    })
  }
  get actor() {
    return this.#actor
  }
  now() {
    return Date.now() + this.#offset
  }
  #envelope(op, input = {}, key) {
    guard(asObject(input), 'invalid_input')
    guard(reads.has(op) || writes.has(op), 'unknown_operation')
    guard(!input.project || input.project === this.project, 'wrong_project')
    if (writes.has(op)) guard(typeof key === 'string' && validKey.test(key), 'key_required')
    const data = withProject.has(op) ? { ...input, project: this.project } : input
    return { op, input: data, ...(writes.has(op) ? { key } : {}) }
  }
  async #request(path, payload, { key, signal, retry = true } = {}) {
    signal?.throwIfAborted()
    const body = encode(payload)
    if (this.#onWrite && (key || payload.commands?.some((x) => x.key))) {
      // Journal each command once before its first transport attempt, with
      // exactly the same fingerprint as a standalone retry of that command.
      const frozen = JSON.parse(body)
      for (const command of frozen.commands ?? [frozen]) {
        if (!command.key) continue
        await this.#onWrite(
          Object.freeze({
            key: command.key,
            op: command.op,
            project: this.project,
            org: this.org,
            actor: this.#actor,
            hash: await digestJson(command),
          }),
        )
      }
    }
    if (this.#mcp) return this.#mcp.request(JSON.parse(body), { key, signal, actor: this.#actor })
    for (let attempt = 1; attempt <= this.#attempts; attempt++) {
      signal?.throwIfAborted()
      const token = await this.#credential()
      guard(typeof token === 'string' && /^[A-Za-z0-9._~-]{20,16000}$/.test(token), 'invalid_token')
      const deadline = AbortSignal.timeout(this.#timeout)
      let error
      try {
        const response = await this.#send(endpoint + path, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          credentials: 'omit',
          signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
            accept: 'application/json',
            'x-poggle-workspace': this.org,
            'x-poggle-project': this.project,
            ...(this.#actor ? { 'x-poggle-actor': this.#actor } : {}),
            ...(key ? { 'idempotency-key': key } : {}),
          },
          body,
        })
        const request = response.headers.get('x-request-id')
        const afterSeconds = Number(response.headers.get('retry-after')) || undefined
        const json = await response.json().catch(() => null)
        if (response.ok && json && Object.hasOwn(json, 'data')) return json.data
        const code =
          typeof json?.error?.code === 'string' && /^[a-z_]{1,64}$/.test(json.error.code)
            ? json.error.code
            : 'http_' + response.status
        error = new PoggleError(response.ok ? 'transport_uncertain' : code, response.status, {
          key,
          request,
          afterSeconds,
        })
        if (!retryable.has(response.status) && !response.ok) throw error
      } catch (e) {
        if (e instanceof PoggleError && !retryable.has(e.status)) throw e
        signal?.throwIfAborted()
        error = reportError(e, key)
      }
      // Bound retry time. A client can explicitly schedule a later retry of the
      // same logical write using the operation key if the server requests it.
      if (!retry || attempt === this.#attempts || error.afterSeconds > 2) throw error
      const ms = Math.max((error.afterSeconds || 0) * 1000, 100 * 2 ** (attempt - 1) + Math.random() * 80)
      await delay(ms, undefined, { signal })
    }
  }
  // Show readiness without writing or disclosing assignments, titles, cursors
  // or transcripts. The caller compares the fingerprint independently.
  async doctor({ witness = false, signal, reports = false } = {}) {
    const f = await this.focus({ limit: 1 }, { witness, signal })
    guard(
      typeof f.active === 'boolean' &&
        Array.isArray(f.permissions) &&
        f.permissions.length > 0 &&
        f.permissions.every((p) =>
          ['read', 'work', 'verify', 'witness', 'observe', 'propose', 'plan', 'deliver', 'invoke'].includes(
            p,
          ),
        ),
      'invalid_focus',
    )
    guard(
      witness
        ? f.permissions.length === 1 && f.permissions[0] === 'witness'
        : f.permissions.includes('read'),
      'scope_required',
    )
    let fingerprint,
      reportEvidence = false
    if (!witness) {
      const keys = await this.read('proof.key', {}, { signal })
      try {
        reportEvidence = reports === true && this.transport === 'api' && keys?.reportEvidence === true
        const chosen = this.#pin ? keys.keys.find((k) => k.kid === this.#pin) : keys.keys[0]
        fingerprint = (await trustedSigningKey(chosen, this.#pin)).kid
      } catch {
        throw new PoggleError('proof_key_unconfirmed')
      }
    }
    return {
      transport: this.transport,
      org: this.org,
      project: this.project,
      actor: this.actor,
      active: f.active,
      permissions: f.permissions,
      expiresAt: new Date(f.expires).toISOString(),
      ...(witness ? {} : { fingerprint, pinned: !!this.#pin }),
      ...(reportEvidence ? { reportEvidence } : {}),
    }
  }
  // The request never overrides host configuration. An exact proof can be
  // returned to the administrator without sending a bearer or work metadata.
  async checkAccess(request, { signal } = {}) {
    guard(
      this.#approvedActor &&
        this.#actor === this.#approvedActor &&
        this.#pin &&
        /^[A-Za-z0-9_-]{43}$/.test(this.#pin),
      'host_pins_required',
    )
    guard(asObject(request), 'invalid_input')
    const scope = {
      org: this.org,
      project: this.project,
      actor: this.#actor,
      via: this.transport === 'admetos' ? request.via : 'direct',
      wire: this.transport === 'api' ? 'api' : 'mcp',
      permissions: request.permissions,
      version: request.version,
    }
    guard(this.transport !== 'admetos' || ['user', 'agent'].includes(scope.via), 'connection_changed')
    try {
      await checkRequest(request, scope, this.now())
    } catch {
      throw new PoggleError('connection_changed')
    }
    const { at, nonce, binding } = request
    const response = await this.read('connection.proof', { at, nonce, binding }, { signal })
    try {
      const { receipt, key } = response
      await verifyConnection(receipt, key, this.#pin, request, scope, this.now())
      return { receipt }
    } catch {
      throw new PoggleError('connection_unconfirmed')
    }
  }
  async approvalStatus(handle, options = {}) {
    guard(this.transport === 'admetos', 'invalid_transport')
    return this.#mcp.approvalStatus(handle, options)
  }
  async focus(input = {}, options = {}) {
    const began = Date.now()
    const r = options.witness
      ? await this.read('witness.read', { view: 'focus' }, options)
      : await this.read('focus', input, options)
    guard(
      r.org === this.org &&
        r.project === this.project &&
        typeof r.actor === 'string' &&
        /^agent:[\w-]{1,136}$/.test(r.actor) &&
        (!this.#actor || this.#actor === r.actor),
      'scope_changed',
    )
    guard(Number.isSafeInteger(r.now) && Number.isSafeInteger(r.expires) && r.expires > r.now, 'expired')
    this.#actor = r.actor
    // Bias expiry calculations toward stopping early by a full round trip.
    this.#offset = r.now - began
    return r
  }
  read(op, input = {}, options = {}) {
    guard(reads.has(op), 'unknown_view')
    return this.#request('/command', this.#envelope(op, input), {
      signal: options.signal,
      retry: options.retry !== false,
    })
  }
  // Verify a contiguous history without retaining measurement content. An
  // independently retained receipt pins a specific version across later writes.
  async checkRollout(id, { signal, receipt, pageSize = 50, maxEntries = 10000 } = {}) {
    guard(
      Number.isInteger(pageSize) &&
        pageSize > 0 &&
        pageSize <= 100 &&
        Number.isSafeInteger(maxEntries) &&
        maxEntries > 0,
      'invalid_limit',
    )
    if (receipt)
      guard(
        receipt.id === id &&
          Number.isSafeInteger(receipt.version) &&
          receipt.version > 0 &&
          typeof receipt.head === 'string',
        'invalid_rollout_pin',
      )
    let first, before, expected, link
    do {
      const page = await this.read(
        'rollout',
        { id, limit: pageSize, ...(before ? { before } : {}) },
        { signal },
      )
      guard(
        page.id === id &&
          page.project === this.project &&
          page.contract.project === this.project &&
          page.contract.taskId === page.task &&
          page.contract.run === page.run &&
          page.contract.task === 'urn:admetos:poggle:task:' + page.task,
        'wrong_rollout',
      )
      if (!first) {
        guard(
          Number.isSafeInteger(page.version) && page.version > 0 && page.version <= maxEntries,
          'history_limit',
        )
        guard(!receipt || receipt.version <= page.version, 'rollout_pin_unavailable')
        first = page
        expected = first.version
        link = first.head
        guard(first.contractDigest === (await digestJson(first.contract)), 'procedure_changed')
        const snapshot = Object.fromEntries(
          [
            'contract',
            'stage',
            'contributors',
            'step',
            'spent',
            'opened',
            'since',
            'canaryAt',
            'reason',
            'reviewer',
            'sample',
            'observerEpoch',
            'observerUntil',
          ]
            .filter((k) => Object.hasOwn(first, k))
            .map((k) => [k, first[k]]),
        )
        guard((await digestJson(snapshot)) === first.snapshotDigest, 'state_changed')
      }
      guard(
        page.head === first.head &&
          page.version === first.version &&
          page.snapshotDigest === first.snapshotDigest &&
          page.contractDigest === first.contractDigest,
        'rollout_advanced',
      )
      guard(
        Array.isArray(page.history) && page.history.length > 0 && page.history.length <= pageSize,
        'history_gap',
      )
      for (const { digest, ...entry } of page.history) {
        guard(
          entry.version === expected &&
            entry.rollout === id &&
            link === digest &&
            digest === (await digestJson({ ...entry, contractDigest: first.contractDigest })),
          'history_gap',
        )
        if (expected === first.version)
          guard(
            entry.snapshotDigest === first.snapshotDigest && entry.stage === first.stage,
            'state_changed',
          )
        if (expected === receipt?.version) guard(receipt.head === digest, 'rollout_pin_mismatch')
        if (expected === 1) guard(entry.action === 'open' && entry.previous === null, 'history_gap')
        link = entry.previous
        expected--
      }
      before = page.next
      guard(before === (expected > 0 ? expected + 1 : null), 'history_gap')
    } while (before)
    guard(link === null && expected === 0, 'history_gap')
    const { project, task, run, stage, version, head, contractDigest, snapshotDigest, current, hold } =
      first
    return {
      id,
      project,
      task,
      run,
      stage,
      version,
      head,
      contractDigest,
      snapshotDigest,
      current,
      hold,
      pinnedVersion: receipt?.version ?? null,
      history: 'consistent',
    }
  }
  async #readBatch(commands, { signal } = {}) {
    guard(Array.isArray(commands) && commands.length >= 1 && commands.length <= 16, 'invalid_batch')
    const batch = commands.map(({ op, input }) => {
      guard(reads.has(op), 'unknown_view')
      return this.#envelope(op, input)
    })
    const result = await this.#request('/batch', { commands: batch }, { signal })
    guard(result.results?.length === commands.length, 'invalid_batch')
    return result.results
  }
  async readMany(commands, options = {}) {
    return (await this.#readBatch(commands, options)).map(readResult)
  }
  async settleReads(commands, options = {}) {
    const results = await this.#readBatch(commands, options)
    return Promise.allSettled(results.map(async (r) => readResult(r)))
  }
  async write(op, input, { key, signal } = {}) {
    guard(writes.has(op), 'unknown_write')
    const envelope = this.#envelope(op, input, key)
    if (!this.#actor) await this.focus({ limit: 1 }, { signal, witness: op === 'witness' })
    return this.#request('/command', envelope, { key, signal })
  }
  receipt(key, options) {
    return this.read('receipt', { key }, options)
  }
  claim(input, options) {
    return this.write('work.claim', input, options)
  }
  report(input, options) {
    return this.write('work.step', input, options)
  }
  async #settleReport(reply, j, { command: { key, input }, expect }, attached) {
    const row = reply.results[j]
    if (
      row?.status !== 200 ||
      row.error ||
      row.data?.session !== input.session ||
      row.data?.task !== input.task
    )
      return {
        status: 'rejected',
        reason: new PoggleError(row?.error?.code ?? 'transport_uncertain', row?.status, {
          key,
          ...recoveryHints(row?.error),
        }),
      }
    const result = { status: 'fulfilled', value: row.data }
    if (!attached) return result
    try {
      if (input.action !== 'submit') {
        guard(!row.data.run && reply.evidence[j] === null, 'invalid_report_receipt')
        return result
      }
      const bundle = readResult(reply.evidence[j])
      guard(
        checkScope(row.data.run) && asObject(bundle?.record) && !Object.hasOwn(bundle.record, 'artifact'),
        'invalid_attestation',
      )
      const binding = {
        task: input.task,
        assignment: input.session,
        agent: this.actor,
        grade: row.data.verdict,
      }
      for (const [name, value] of Object.entries(binding))
        guard(!Object.hasOwn(expect, name) || expect[name] === value, 'evidence_mismatch')
      const { claims } = await this.#verifyBundle(
        row.data.run,
        {
          proof: bundle.proof,
          record: { ...bundle.record, artifact: input.artifact },
        },
        readResult(reply.signing),
        this.#pin,
        { ...expect, ...binding },
      )
      return { ...result, claims: Object.freeze(claims) }
    } catch (e) {
      return {
        status: 'rejected',
        reason: new PoggleError(e instanceof PoggleError ? e.code : 'invalid_attestation', e?.status, {
          key,
        }),
      }
    }
  }
  // A transport envelope only. Every item has its own transaction, replay
  // key, status and receipt. Never combine approval takes or tool dispatches.
  async reportMany(reports, { signal, observe = 'separate' } = {}) {
    guard(['attached', 'separate'].includes(observe), 'invalid_observation')
    const attached = observe === 'attached'
    if (attached) {
      guard(this.transport === 'api' && !this.#mcp, 'invalid_transport')
      guard(this.#pin && /^[a-zA-Z0-9_-]{43}$/.test(this.#pin), 'key_pin_required')
    }
    guard(Array.isArray(reports) && reports.length >= 1 && reports.length <= 16, 'invalid_batch')
    guard(new Set(reports.map((r) => r?.key)).size === reports.length, 'duplicate_key')
    if (attached)
      guard(new Set(reports.map((r) => r?.input?.session)).size === reports.length, 'duplicate_report')
    const groups = []
    const results = []
    let current = [],
      bytes = 20
    for (const [i, r] of reports.entries()) {
      try {
        guard(['handoff', 'block', 'submit'].includes(r?.input?.action), 'invalid_report')
        const encoded = encode(this.#envelope('work.step', r?.input, r?.key))
        const command = JSON.parse(encoded)
        const n = Buffer.byteLength(encoded) + 1
        guard(n <= 512 * 1024, 'output_too_large')
        if (current.length && bytes + n > 500 * 1024) {
          groups.push(current)
          current = []
          bytes = 20
        }
        // Copy the local expectations alongside the exact wire image. Never
        // send the expectations or derive them from the response.
        const expect = attached ? structuredClone(r.expect ?? {}) : undefined
        if (attached) guard(asObject(expect), 'invalid_report')
        current.push({ i, command, expect })
        bytes += n
      } catch (e) {
        results[i] = {
          status: 'rejected',
          reason: e instanceof PoggleError ? e : new PoggleError('invalid_report'),
        }
      }
    }
    if (current.length) groups.push(current)
    if (groups.length && !this.#actor) await this.focus({ limit: 1 }, { signal })
    await Promise.all(
      groups.map(async (group) => {
        try {
          if (group.length === 1 && !attached) {
            const [{ i, command }] = group
            const value = await this.report(command.input, { key: command.key, signal })
            results[i] = { status: 'fulfilled', value }
            return
          }
          const reply = await this.#request(
            attached ? '/reports' : '/batch',
            { commands: group.map((r) => r.command) },
            { signal },
          )
          guard(Array.isArray(reply?.results) && reply.results.length === group.length, 'invalid_batch')
          if (attached)
            guard(
              Array.isArray(reply.evidence) && reply.evidence.length === group.length,
              'invalid_attestation',
            )
          await Promise.all(
            group.map(async (item, j) => {
              results[item.i] = await this.#settleReport(reply, j, item, attached)
            }),
          )
        } catch (e) {
          for (const { i, command } of group) {
            const err = reportError(e, command.key)
            results[i] = {
              status: 'rejected',
              reason: new PoggleError(err.code, err.status, {
                key: command.key,
                request: err.request,
                afterSeconds: err.afterSeconds,
                ...recoveryHints(err),
              }),
            }
          }
        }
      }),
    )
    return results
  }
  walk(root, options) {
    return walkGraph(this, root, options)
  }
  async checkChain(
    task,
    { run, inputDigest, outputDigest, requireChecks = true, pin = this.#pin, signal, ...options } = {},
  ) {
    guard(
      typeof pin === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(pin) && (!this.#pin || this.#pin === pin),
      'proof_key_unconfirmed',
    )
    const hash = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
    guard(
      checkScope(task) &&
        typeof requireChecks === 'boolean' &&
        ((run === undefined && hash(inputDigest) && outputDigest === undefined) ||
          (checkScope(run) &&
            inputDigest === undefined &&
            (outputDigest === undefined || hash(outputDigest)))) &&
        Object.keys(options).every((k) => ['maxTasks', 'maxDepth', 'maxPages', 'at'].includes(k)),
      'expectation_required',
    )
    const graph = await this.walk(
      { kind: 'task', id: task },
      { ...options, direction: 'upstream', expectedRun: run, signal },
    )
    return checkChain(
      { task, project: this.project, run, inputDigest, outputDigest, requireChecks },
      graph,
      (rows) =>
        this.evidenceMany(
          rows.map((t) => ({ run: t.run, expect: { task: t.id, accepted: true, current: true } })),
          { pin, signal },
        ),
      (op, input) => this.read(op, input, { signal }),
      guard,
      () => Math.max(Date.now(), this.now()),
    )
  }
  async checkDeliveries(
    selection,
    { planPin, signal, parallel = this.transport === 'admetos' ? 1 : 4, pageSize, ...extra } = {},
  ) {
    guard(!Object.keys(extra).length && (this.transport !== 'admetos' || parallel === 1), 'invalid_input')
    const controller = new AbortController()
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      const result = await collectDeliveries(
        selection,
        {
          org: this.org,
          project: this.project,
          pin: this.#pin,
          planPin,
        },
        // A delivery budget bounds page calls including failed transport attempts.
        (op, input) => this.read(op, input, { signal: combined, retry: false }),
        { parallel, pageSize, signal: combined },
      )
      combined.throwIfAborted()
      return result
    } catch (e) {
      controller.abort()
      signal?.throwIfAborted()
      archiveFailure(e)
    }
  }
  async recheckDeliveries(file, selection, { planPin, ...options } = {}) {
    const plan = structuredClone(selection)
    const saved = await verifyDeliveries(file, plan, {
      org: this.org,
      project: this.project,
      pin: this.#pin,
      planPin,
    })
    const { report } = await this.checkDeliveries(plan, { planPin, ...options })
    guard(saved.evidence === report.evidence, 'delivery_changed')
    return report
  }
  async exportResults(
    task,
    {
      run,
      includeOutput = false,
      pin = this.#pin,
      signal,
      pageSize,
      parallel = this.transport === 'admetos' ? 1 : 4,
      ...options
    } = {},
  ) {
    guard(this.transport !== 'admetos' || parallel === 1, 'invalid_input')
    guard(!this.#pin || this.#pin === pin, 'proof_key_unconfirmed')
    guard(
      Object.keys(options).every((k) =>
        ['outputDigest', 'requireChecks', 'maxTasks', 'maxPages'].includes(k),
      ),
      'invalid_input',
    )
    const request = new AbortController()
    const combined = signal ? AbortSignal.any([signal, request.signal]) : request.signal
    try {
      const archive = await collectResultFile(
        { org: this.org, project: this.project, task, run, pin, ...options },
        (op, input) => this.read(op, input, { signal: combined }),
        includeOutput,
        { pageSize, parallel },
      )
      combined.throwIfAborted()
      return archive
    } catch (e) {
      // Stop any outstanding sibling pages after a failure. A retry must
      // start from a fresh cursor and an empty archive.
      request.abort()
      signal?.throwIfAborted()
      archiveFailure(e)
    }
  }
  async recheckResults(
    file,
    task,
    {
      run,
      pin = this.#pin,
      signal,
      requireChecks = true,
      requireOutput = false,
      outputDigest,
      maxTasks = 1024,
      maxPages = 1024,
      maxDepth = 128,
      ...options
    } = {},
  ) {
    guard(!this.#pin || this.#pin === pin, 'proof_key_unconfirmed')
    guard(!Object.keys(options).length, 'invalid_input')
    const report = await verifyResultFile(file, {
      org: this.org,
      project: this.project,
      task,
      run,
      pin,
      outputDigest,
      requireChecks,
      requireOutput,
      maxTasks,
      maxPages,
    })
    const current = await this.checkChain(task, {
      run,
      pin,
      signal,
      outputDigest: report.outputDigest,
      requireChecks,
      maxTasks,
      maxPages,
      maxDepth,
    })
    signal?.throwIfAborted()
    try {
      return reconcileResult(report, current)
    } catch (e) {
      archiveFailure(e)
    }
  }
  propose(input, options) {
    return this.write('change.propose', input, options)
  }
  capacity(id, revision, scenario, { detail = false, signal } = {}) {
    return this.read('workflow.capacity', { id, revision, scenario, detail }, { signal })
  }
  async checkCapacity(run, { digest, stamp, pin = this.#pin, signal, ...extra } = {}) {
    guard(
      typeof pin === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(pin) && (!this.#pin || this.#pin === pin),
      'proof_key_unconfirmed',
    )
    guard(
      checkScope(run) &&
        [digest, stamp].every((s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)) &&
        !Object.keys(extra).length,
      'expectation_required',
    )
    const history = await this.read('workflow.capacity', { run, detail: true }, { signal })
    guard(
      history?.stamp === stamp &&
        history?.digest === digest &&
        history.run === run &&
        history.org === this.org &&
        history.project === this.project &&
        checkScope(history.id),
      'capacity_mismatch',
    )
    const workflow = await this.read(
      'workflow',
      { id: history.id, revision: history.revision, full: true, limit: 1 },
      { signal },
    )
    try {
      return await verifyCapacity(history, workflow, {
        run,
        org: this.org,
        project: this.project,
        digest,
        stamp,
        pin,
      })
    } catch {
      throw new PoggleError('capacity_mismatch')
    }
  }
  startWorkflow(workflow, options) {
    return this.write('workflow.start', workflow, options)
  }
  // Recalculate the operation on the host. Keep source bytes and derived
  // output out of model context.
  async checkRubric(run, { pin = this.#pin, ...options } = {}) {
    guard(
      typeof pin === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(pin) && (!this.#pin || this.#pin === pin),
      'proof_key_unconfirmed',
    )
    return replayRubric(this, run, { ...options, pin }, guard, () => Math.max(this.now(), Date.now()))
  }
  async checkRubrics(checks, { pin = this.#pin, signal, ...extra } = {}) {
    guard(
      typeof pin === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(pin) && (!this.#pin || this.#pin === pin),
      'proof_key_unconfirmed',
    )
    guard(!Object.keys(extra).length, 'invalid_input')
    return reviewRubrics(this, checks, { pin, signal })
  }
  // Rebuild all citations from exact approved source revisions. Relevance
  // remains a decision for the independent reviewer.
  async checkReading(run, options = {}) {
    return checkReading(this, run, options, guard)
  }
  async replayBuiltin(run, options = {}) {
    return replayBuiltin(this, run, options, guard)
  }
  // Verify each signed requirement against a single immutable workflow
  // revision. Confirm that the graph still points at those decisions after
  // fetching evidence. A changed run must be checked afresh.
  async checkWorkflow(id, { digest, requireChecks = false, replay = false, signal, pin } = {}) {
    guard(typeof replay === 'boolean' && (!replay || /^[0-9a-f]{64}$/.test(digest)), 'expectation_required')
    return checkWorkflowGraph(
      { id, project: this.project, digest, requireChecks },
      () => this.read('workflow.run', { id, limit: 48 }, { signal }),
      (batch) =>
        this.evidenceMany(
          batch.map((t) => ({ run: t.result, expect: { task: t.id, current: true, accepted: true } })),
          { pin, signal },
        ),
      (run) =>
        this.read(
          'workflow',
          { id: run.workflow, revision: run.revision, full: true, limit: 1 },
          { signal },
        ),
      guard,
      replay
        ? async (records, run) =>
            hostedTotals(await replayVerified(this, records, run, guard, { pin, signal }))
        : undefined,
    )
  }
  plan(tasks, options) {
    return this.write('work.plan', { tasks }, options)
  }
  tool(input, options) {
    return this.write('tool.call', input, options)
  }
  async checkEffect(id, { rule, digest, session, pin = this.#pin, signal } = {}) {
    guard(checkScope(id) && checkScope(rule) && /^[a-f0-9]{64}$/.test(digest), 'expectation_required')
    const [result, trust] = await this.readMany(
      [
        { op: 'effect.proof', input: { id } },
        { op: 'proof.key', input: {} },
      ],
      { signal },
    )
    try {
      return await checkEffectProof(result, trust.keys, {
        org: this.org,
        project: this.project,
        id,
        rule,
        digest,
        session,
        pin,
      })
    } catch {
      throw new PoggleError('effect_proof_unverified')
    }
  }
  async observeEffect({ id, digest, session }, { key, signal, pin } = {}) {
    guard(checkScope(id) && /^[a-f0-9]{64}$/.test(digest), 'expectation_required')
    const r = await this.write('effect.check', { id, digest, session }, { key, signal })
    const status = await this.checkEffect(r.id, { rule: id, digest, session: session ?? null, pin, signal })
    guard(r.digest === status.recordDigest && status.result === r.result, 'observation_changed')
    return {
      ...status,
      ...(status.current ? (session ? { observation: r.id } : { output: { observation: r.id } }) : {}),
    }
  }
  async consume(id, receive, { key = unique(), signal } = {}) {
    guard(checkScope(id) && typeof receive === 'function', 'adapter_required')
    const began = Date.now()
    const [focus, state] = await this.readMany(
      [
        { op: 'focus', input: { limit: 1 } },
        { op: 'stream', input: { id, limit: 1 } },
      ],
      { signal },
    )
    guard(
      focus.org === this.org &&
        focus.project === this.project &&
        (!this.#actor || this.#actor === focus.actor) &&
        focus.permissions.includes('deliver'),
      'delivery_grant_required',
    )
    guard(
      Number.isSafeInteger(focus.now) && Number.isSafeInteger(focus.expires) && focus.expires > focus.now,
      'expired',
    )
    this.#actor = focus.actor
    this.#offset = focus.now - began
    guard(
      state.id === id &&
        state.project === this.project &&
        state.agent === this.actor &&
        state.destination === 'consumer',
      'wrong_stream',
    )
    if (!state.ready)
      return { state: state.state, delivered: 0, afterSeconds: state.afterSeconds, head: state.head }
    const r = await this.write(
      'stream.dispatch',
      { id, action: 'take', cursor: state.cursor },
      { key, signal },
    )
    const batch = r.batch
    guard(
      r.id === id &&
        r.authorizedOnce === true &&
        batch?.v === 1 &&
        batch.stream === id &&
        batch.project === this.project &&
        Array.isArray(batch.events) &&
        batch.events.length > 0 &&
        batch.events.length <= 16 &&
        checkScope(r.ticket) &&
        r.digest === (await digestJson(batch)) &&
        r.useBefore > this.now() + 500,
      'delivery_uncertain',
    )
    const accepted = batch.events.map((e) => e.id)
    guard(
      new Set(accepted).size === accepted.length &&
        batch.events.every(
          (e, i) =>
            /^[0-9A-HJKMNP-TV-Z]{26}$/.test(e.id) &&
            Number.isSafeInteger(e.seq) &&
            e.seq > (i ? batch.events[i - 1].seq : state.cursor) &&
            e.seq <= batch.cursor,
        ) &&
        batch.cursor === batch.events.at(-1).seq,
      'invalid_delivery',
    )
    // Receiver must durably deduplicate by id before performing any work.
    // This method hands it no credentials or network client.
    const timeout = AbortSignal.timeout(Math.max(1, Math.floor(r.useBefore - this.now() - 400)))
    const live = signal ? AbortSignal.any([signal, timeout]) : timeout
    const ack = { id, ticket: r.ticket, digest: r.digest }
    let reason, stop
    try {
      const aborted = new Promise((_, reject) => {
        stop = () => reject(new PoggleError('delivery_expired'))
        if (live.aborted) stop()
        else live.addEventListener('abort', stop, { once: true })
      })
      const ids = await Promise.race([
        aborted,
        Promise.resolve().then(() => {
          live.throwIfAborted()
          return receive({ batch: structuredClone(batch), digest: r.digest, signal: live })
        }),
      ])
      if (!Array.isArray(ids) || ids.length !== accepted.length || !accepted.every((v, i) => v === ids[i]))
        reason = 'mismatch'
    } catch {
      reason = 'unknown'
    } finally {
      if (stop) live.removeEventListener('abort', stop)
    }
    // Retries of either write use the same key and the same body. An
    // ambiguous confirmation can be looked up as receipt("ack:"+ticket).
    const result = await this.write(
      'stream.dispatch',
      reason ? { ...ack, action: 'fail', reason } : { ...ack, action: 'confirm', accepted },
      { key: 'ack:' + r.ticket, signal },
    )
    if (reason)
      return {
        state: result.state,
        delivered: 0,
        reason,
        afterSeconds: result.afterSeconds,
        head: result.head,
      }
    const { head, ...record } = result.receipt || {}
    guard(
      record.id === id &&
        record.by === this.actor &&
        record.digest === r.digest &&
        record.cursor === batch.cursor &&
        record.previous === state.head &&
        record.after === state.cursor &&
        JSON.stringify(record.accepted) === JSON.stringify(accepted) &&
        head === (await digestJson(record)),
      'delivery_receipt_changed',
    )
    return {
      state: 'confirmed',
      delivered: accepted.length,
      pending: result.pending,
      head,
      cursor: record.cursor,
      receipt: result.receipt,
    }
  }
  async checkStream(id, { receipt, maxPages = 20, signal } = {}) {
    guard(
      checkScope(id) && Number.isSafeInteger(maxPages) && maxPages > 0 && maxPages <= 500,
      'invalid_stream',
    )
    let previous,
      cursor,
      before,
      first,
      count = 0
    for (let page = 0; page < maxPages; page++) {
      const s = await this.read('stream', { id, before, limit: 50 }, { signal })
      guard(s.id === id && s.project === this.project && Array.isArray(s.receipts), 'wrong_stream')
      if (!first) {
        first = s
        previous = s.head
        cursor = s.cursor
      }
      for (const { head, ...r } of s.receipts) {
        guard(
          r.id === id &&
            previous === head &&
            r.cursor === cursor &&
            r.after < r.cursor &&
            head === (await digestJson(r)) &&
            Array.isArray(r.accepted) &&
            r.accepted.length > 0 &&
            r.accepted.length <= 16,
          'delivery_receipt_changed',
        )
        if (receipt && receipt.head === head) {
          guard(receipt.cursor === r.cursor && receipt.id === id, 'delivery_receipt_changed')
          return {
            id,
            head: first.head,
            cursor: first.cursor,
            eventsSincePin: count,
            history: 'consistent',
          }
        }
        previous = r.previous
        cursor = r.after
        count += r.accepted.length
      }
      if (s.next == null) {
        guard(!receipt && previous === null && count === first.delivered, 'delivery_receipt_changed')
        return { id, head: first.head, cursor: first.cursor, delivered: count, history: 'consistent' }
      }
      guard(
        s.next === s.receipts.at(-1)?.cursor && (!before || s.next < before),
        'delivery_receipt_changed',
      )
      before = s.next
    }
    throw new PoggleError('receipt_limit')
  }
  async dispatch(
    { id, expected, digest, tool, target, arguments: reviewed },
    perform,
    { key, signal, guardIntent = false } = {},
  ) {
    guard(
      typeof perform === 'function' &&
        asObject(reviewed) &&
        typeof tool === 'string' &&
        typeof target === 'string',
      'adapter_required',
    )
    const intended = await digestJson(reviewed)
    // A host can pin its intended projection before consuming the one-time
    // approval. This also prevents a human edit starting an unexecutable call.
    const intent = guardIntent ? await digestJson({ tool, target, arguments: reviewed }) : undefined
    const approval = await this.tool(
      { action: 'take', id, expected, digest, ...(intent ? { intent } : {}) },
      { key, signal },
    )
    guard(
      approval.id === id &&
        approval.authorizedOnce === true &&
        approval.effectKey === id &&
        approval.tool === tool &&
        approval.target === target &&
        approval.digest === digest &&
        (await digestJson(approval.arguments)) === intended,
      'tool_reconcile',
    )
    guard(approval.useBefore > this.now() + 500, 'tool_reconcile')
    // Delegate only to a caller-supplied, allowlisted adapter. Never replay
    // an uncertain provider call. Its own authorization remains mandatory.
    const deadline = AbortSignal.timeout(Math.max(1, Math.floor(approval.useBefore - this.now() - 250)))
    const live = signal ? AbortSignal.any([signal, deadline]) : deadline
    const done = async (result) => {
      guard(
        asObject(result) &&
          ['reported', 'unknown', 'no_effect'].includes(result.outcome) &&
          typeof result.evidence === 'string' &&
          result.evidence.trim().length > 0 &&
          result.evidence.length <= 1200 &&
          (result.outcome !== 'reported' ||
            (typeof result.effect === 'string' &&
              result.effect.trim().length > 0 &&
              result.effect.length <= 256)),
        'invalid_effect_report',
      )
      return {
        outcome: result.outcome,
        evidence: result.evidence,
        ...(result.effect ? { effect: result.effect } : {}),
      }
    }
    let report, stop
    const expired = new Promise((_, reject) => {
      stop = () => reject(new PoggleError('tool_expired'))
      if (live.aborted) stop()
      else live.addEventListener('abort', stop, { once: true })
    })
    try {
      report = await Promise.race([
        expired,
        Promise.resolve()
          .then(() => {
            live.throwIfAborted()
            return perform({ tool, target, arguments: approval.arguments, effectKey: id, signal: live })
          })
          .then(done),
      ])
    } catch {
      report = {
        outcome: 'unknown',
        evidence:
          'The provider outcome is uncertain. Reconcile the original effect key before taking further action.',
      }
    } finally {
      live.removeEventListener('abort', stop)
    }
    const reportKey = unique()
    try {
      const result = await this.tool(
        { action: 'report', id, expected: approval.version, ...report },
        { key: reportKey, signal },
      )
      return { ...result, key: reportKey }
    } catch {
      throw new PoggleError('tool_reconcile', 0, { key: reportKey })
    }
  }
  sample(input, options) {
    return this.write('rollout.sample', input, options)
  }
  verify(input, options) {
    return this.write('verify', input, options)
  }
  async evidence(run, { pin, signal, expect = {} } = {}) {
    guard(checkScope(run), 'invalid_run')
    const [bundle, keys] = await this.readMany(
      [{ op: 'attestation', input: { id: run } }, { op: 'proof.key' }],
      { signal },
    )
    return this.#verifyBundle(run, bundle, keys, pin, expect)
  }
  // Each group shares one authorized transport and public key lookup. A bad
  // record, expectation or signature affects only that item in the result.
  async evidenceMany(checks, { pin, signal } = {}) {
    guard(
      Array.isArray(checks) &&
        checks.length >= 1 &&
        checks.length <= 16 &&
        checks.every((x) => checkScope(x?.run)),
      'invalid_batch',
    )
    const batches = []
    for (let i = 0; i < checks.length; i += 8) {
      const group = checks.slice(i, i + 8)
      const items = group.map(({ run }) => ({ op: 'attestation', input: { id: run } }))
      batches.push(
        this.#readBatch([...items, { op: 'proof.key' }], { signal }).then(
          (rows) =>
            Promise.allSettled(
              group.map(async ({ run, expect = {} }, j) =>
                this.#verifyBundle(run, readResult(rows[j]), readResult(rows.at(-1)), pin, expect),
              ),
            ),
          (reason) => group.map(() => ({ status: 'rejected', reason })),
        ),
      )
    }
    return (await Promise.all(batches)).flat()
  }
  async #verifyBundle(run, { record, proof }, keys, pin, expect) {
    let claims
    try {
      guard(asObject(record) && (!this.#pin || !pin || this.#pin === pin), 'invalid_attestation')
      claims = await checkAttestation(
        proof.receipt,
        keys.keys,
        { org: this.org, project: this.project, run, pin: this.#pin || pin },
        record,
      )
    } catch {
      throw new PoggleError('invalid_attestation')
    }
    for (const [name, value] of Object.entries(expect)) {
      guard(
        [
          'grade',
          'basis',
          'reproduction_required',
          'reproduced',
          'reproduction_digest',
          'source',
          'revision',
          'output_digest',
          'record_digest',
          'inputs_digest',
          'requirement_digest',
          'task',
          'assignment',
          'agent',
          'latest_suite_revision',
          'current',
          'accepted',
          'independent',
          'decision',
          'suite',
          'suite_digest',
          'suite_revision',
        ].includes(name) &&
          value !== undefined &&
          claims[name] === value,
        'evidence_mismatch',
      )
    }
    return { record, claims, receipt: proof.receipt, expires: proof.expires, fingerprint: keys.keys[0].kid }
  }
  // Cursor movement is owned by the caller. Breaking the iterator leaves any
  // later page unread. Save the cursor only after consuming a whole page.
  async *changes(after, { signal, limit = 60, maxPages = 100 } = {}) {
    guard(
      Number.isSafeInteger(after) && after >= 0 && Number.isInteger(maxPages) && maxPages > 0,
      'invalid_cursor',
    )
    for (let i = 0; i < maxPages; i++) {
      const page = await this.read('events', { after, limit }, { signal })
      guard(page.cursor >= after && (!page.more || page.cursor > after), 'invalid_cursor')
      yield page
      after = page.cursor
      if (!page.more) return
    }
  }
}
export function fromEnvironment(env = process.env) {
  return new Poggle({
    ...(env.POGGLE_TRANSPORT === 'admetos'
      ? { transport: 'admetos', team: env.POGGLE_TEAM, gatewayToken: env.ADMETOS_MCP_TOKEN }
      : { transport: env.POGGLE_TRANSPORT ?? 'api', token: env.POGGLE_TOKEN }),
    org: env.POGGLE_ORG,
    project: env.POGGLE_PROJECT,
    actor: env.POGGLE_ACTOR,
    pin: env.POGGLE_KEY_PIN,
  })
}

// Optional model-facing projection. The host still owns the lease, keys,
// signature checks, timers, budgets and zero-based input resolution. No
// truncation of the task's actual brief, acceptance or handoff.
export function assignmentBrief(job) {
  guard(
    asObject(job) &&
      typeof job.title === 'string' &&
      typeof job.acceptance === 'string' &&
      Array.isArray(job.notes) &&
      Array.isArray(job.prerequisites),
    'invalid_assignment',
  )
  const lines = {
    title: job.title,
    ...(job.brief ? { brief: job.brief } : {}),
    acceptance: job.acceptance,
    ...(job.source ? { source: job.source } : {}),
    ...(job.deadline ? { due: new Date(job.deadline).toISOString() } : {}),
    ...(job.resources?.length ? { exclusive: [...job.resources] } : {}),
    ...(job.standard ? { standard: [job.standard.slug, job.standard.version] } : {}),
    ...(job.review ? { review: true } : {}),
    ...(job.reproduction ? { reproduction: true } : {}),
    ...(job.notes.length ? { notes: job.notes.length } : {}),
    ...(job.prerequisites.length ? { prerequisites: job.prerequisites.length } : {}),
    ...(job.limits ? { limits: { tokens: job.limits.tokens, cents: job.limits.cents } } : {}),
    ...(job.handoff ? { handoff: { progress: job.handoff.progress, next: job.handoff.next_step } } : {}),
  }
  return structuredClone(lines)
}

// This memo exists for one call of runWorkflow. Only exact accepted
// results verified in this invocation can be reused. New leases and a
// second live run read must still reference those exact result IDs.
function workflowMemo(client, { id, digest, pin, signal }) {
  const verified = new Map()
  function remember(bundle) {
    const { claims: c, record } = bundle
    const w = record.requirement?.workflow
    if (c.current && c.accepted && w?.instance === id && w.digest === digest && verified.size < 48)
      verified.set(c.run, bundle)
  }
  function find(task, run) {
    const r = verified.get(run)
    if (
      !r ||
      r.claims.task !== task ||
      Math.min(r.expires, r.claims.exp * 1000) <= Math.max(client.now(), Date.now()) + 30_000
    )
      return
    return r
  }
  async function evidence(batch) {
    const missing = [],
      indices = []
    const ordered = batch.map(({ id: task, result: run }, i) => {
      const value = find(task, run)
      if (value) return { status: 'fulfilled', value }
      missing.push({ run, expect: { task, current: true, accepted: true } })
      indices.push(i)
      return undefined
    })
    if (missing.length) {
      const fresh = await client.evidenceMany(missing, { signal, pin })
      for (const [i, item] of fresh.entries()) ordered[indices[i]] = item
    }
    return ordered
  }
  return { remember, find, evidence, pin }
}
// Drive an approved run while dependencies become ready. Zero polling
// between waves. Stop at the first missing review, hold or loss of evidence.
// Handlers are explicitly supplied by the caller and selected by step ref.
export async function runWorkflow(
  client,
  {
    id,
    digest,
    steps,
    slots = [{}],
    maxWaves = 48,
    maxRunMs = 900000,
    heartbeatMs = 60000,
    requireChecks = false,
    pin,
    signal,
  } = {},
) {
  guard(
    client instanceof Poggle && checkScope(id) && /^[0-9a-f]{64}$/.test(digest) && asObject(steps),
    'workflow_required',
  )
  guard(
    Number.isSafeInteger(maxWaves) &&
      maxWaves > 0 &&
      maxWaves <= 48 &&
      Number.isSafeInteger(maxRunMs) &&
      maxRunMs >= 1000 &&
      maxRunMs <= 86400000,
    'invalid_deadline',
  )
  const deadline = Date.now() + maxRunMs
  const scope = { id, digest }
  const memo = workflowMemo(client, { id, digest, pin, signal })
  const load = () => client.read('workflow.run', { id, limit: 48 }, { signal })
  let run = await load()
  guard(
    run.id === id &&
      run.project === client.project &&
      run.digest === digest &&
      run.items.length === run.total &&
      run.total <= 48,
    'workflow_mismatch',
  )
  const approved = await client.read(
    'workflow',
    { id: run.workflow, revision: run.revision, full: true, limit: 1 },
    { signal },
  )
  const inspect = await reviewWorkflowPlan(run, approved, guard)
  if (pin) {
    const keys = await client.read('proof.key', {}, { signal })
    guard(
      keys.keys.some((k) => k.kid === pin),
      'invalid_attestation',
    )
  }
  const jobs = new Map(
    run.items
      .filter((t) => {
        const step = approved.definition.steps[t.position]
        return !step.builtin && !step.reader
      })
      .map((t) => [t.id, t.step]),
  )
  guard(
    [...jobs.values()].every((ref) => Object.hasOwn(steps, ref) && typeof steps[ref] === 'function'),
    'executor_required',
  )
  const waves = []
  const summary = (reason, afterSeconds = 0) => ({
    id,
    state: run.state,
    accepted: run.accepted,
    total: run.total,
    reason,
    afterSeconds,
    waves,
  })
  while (run.state === 'running' && waves.length < maxWaves) {
    const ready = run.items.filter((t) => t.state === 'queued' && !t.unmet)
    if (ready.length && ready.every((t) => !jobs.has(t.id)))
      return summary(ready.some((t) => t.reader) ? 'reader' : 'processor', 5)
    if (
      !ready.length &&
      run.items.every((t) => !jobs.has(t.id) || ['blocked', 'review', 'accepted'].includes(t.state))
    ) {
      if (run.counts.blocked) return summary('blocked')
      if (run.counts.review) return summary('review', 15)
      if (run.items.some((t) => t.reader && t.state === 'active')) return summary('reader', 5)
    }
    signal?.throwIfAborted()
    const remaining = deadline - Date.now()
    if (remaining < 1000) return summary('deadline')
    const wave = await executeWave(
      client,
      {
        slots,
        workflow: scope,
        signal,
        heartbeatMs,
        maxRunMs: remaining,
        confirm: true,
        perform: async (job, ctx) => {
          const step = jobs.get(job.task)
          guard(
            step && job.workflow?.id === id && job.workflow.digest === digest && job.workflow.step === step,
            'workflow_mismatch',
          )
          inspect(job.task, job)
          return steps[step](job, ctx)
        },
      },
      memo,
    )
    waves.push(wave)
    run = await load()
    guard(run.id === id && run.digest === digest, 'workflow_changed')
    if (wave.jobs.some((j) => j.state === 'unconfirmed' || j.checked === false))
      return summary('unconfirmed')
    if (run.state !== 'running') break
    if (run.counts.blocked) return summary('blocked')
    if (wave.jobs.some((j) => !['accepted', 'review'].includes(j.state))) return summary('interrupted')
    if (run.counts.review && !run.items.some((t) => t.state === 'queued' && !t.unmet))
      return summary('review', 15)
    if (!wave.jobs.length) {
      if (run.items.some((t) => !jobs.has(t.id) && t.state === 'queued' && !t.unmet))
        return summary('processor', 5)
      return summary(run.counts.review ? 'review' : wave.reason, wave.afterSeconds)
    }
  }
  if (run.state !== 'complete') return summary(run.state === 'running' ? 'wave_limit' : run.state)
  let first = true
  const proof = await checkWorkflowGraph(
    { id, project: client.project, digest, requireChecks },
    () => {
      if (first) {
        first = false
        return Promise.resolve(run)
      }
      return load()
    },
    memo.evidence,
    () => Promise.resolve(approved),
    guard,
    approved.pins.reader
      ? async (records, instance) =>
          hostedTotals(await replayVerified(client, records, instance, guard, { pin, signal }))
      : undefined,
  )
  return { ...summary('complete'), proof }
}

// One bounded wave, with explicit concurrency and a caller-owned implementation.
// The host owns all tools, model choices and side effects. The service never
// supplies executable code or credentials to the host callback.
export async function runWave(client, options = {}) {
  return executeWave(client, options)
}
async function executeWave(
  client,
  {
    slots = [{}],
    task,
    workflow,
    match,
    perform,
    signal,
    heartbeatMs = 60000,
    maxRunMs = 900000,
    confirm = false,
  } = {},
  memo,
) {
  guard(client instanceof Poggle && typeof perform === 'function', 'executor_required')
  guard(
    Array.isArray(slots) && slots.length >= 1 && slots.length <= 16 && (!task || slots.length === 1),
    'invalid_slots',
  )
  guard(
    Number.isSafeInteger(heartbeatMs) &&
      heartbeatMs >= 1000 &&
      Number.isSafeInteger(maxRunMs) &&
      maxRunMs >= 1000 &&
      maxRunMs <= 86400000,
    'invalid_deadline',
  )
  const focus = await client.focus({ limit: 1 }, { signal })
  guard(focus.permissions.includes('work'), 'scope_required')
  if (!focus.active) return { jobs: [], reason: 'paused', afterSeconds: 60, cursor: focus.cursor }
  if (!focus.ready && !workflow && !task && !focus.assigned.length)
    return { jobs: [], reason: 'idle', afterSeconds: 10, cursor: focus.cursor }
  const key = unique()
  const response = await client.claim(
    { slots, ...(workflow ? { workflow } : {}), ...(task ? { task } : {}), ...(match ? { match } : {}) },
    { key, signal },
  )
  if (!response.leases?.length)
    return {
      jobs: [],
      key,
      reason: response.reason,
      afterSeconds: response.afterSeconds,
      cursor: focus.cursor,
    }
  const inputs = new Map(),
    proofs = new Map()
  const readInput = waveReader(client, signal),
    readEvidence = waveEvidence(client, signal, memo),
    publish = waveReporter(client, signal, response.leases.length)
  const jobs = await Promise.all(
    response.leases.map((lease) =>
      executeLease(client, lease, perform, {
        signal,
        heartbeatMs,
        maxRunMs,
        confirm,
        inputs,
        readInput,
        readEvidence,
        proofs,
        publish,
      }),
    ),
  )
  if (confirm && proofs.size) {
    const selected = jobs.filter((j) => proofs.has(j.session))
    const checked = await client.evidenceMany(
      selected.map((job) => proofs.get(job.session)),
      { signal, pin: memo?.pin },
    )
    for (const [i, result] of checked.entries()) {
      const job = selected[i]
      if (result.status === 'fulfilled') {
        const { current, accepted, independent } = result.value.claims
        memo?.remember(result.value)
        Object.assign(job, { checked: true, current, accepted, independent })
      } else
        Object.assign(job, {
          state: 'unconfirmed',
          checked: false,
          submitted: true,
          error: reportError(result.reason).code,
          ...recoveryHints(result.reason),
        })
    }
  }
  return { key, jobs, cursor: focus.cursor }
}
// Coalesce only requests made by this runner in the same event loop turn.
// No prefetch of unrequested documents and no state across waves.
function waveReader(client, signal) {
  let pending = []
  const flush = async () => {
    const group = pending.splice(0, 16)
    if (pending.length) queueMicrotask(flush)
    if (!group.length) return
    try {
      if (group.length === 1) {
        const [{ args, resolve }] = group
        resolve(await client.read('note', args, { signal }))
        return
      }
      const results = await client.settleReads(
        group.map(({ args }) => ({ op: 'note', input: args })),
        { signal },
      )
      for (const [i, result] of results.entries()) {
        if (result.status === 'fulfilled') group[i].resolve(result.value)
        else group[i].reject(result.reason)
      }
    } catch (error) {
      for (const item of group) item.reject(error)
    }
  }
  return (args) =>
    new Promise((resolve, reject) => {
      pending.push({ args, resolve, reject })
      if (pending.length === 1) queueMicrotask(flush)
    })
}
// Deduplicate simultaneous requests for the same signed parent. Retain
// only inflight checks: another call after settlement observes any drift.
function waveEvidence(client, signal, memo) {
  const active = new Map(),
    pending = []
  const flush = async () => {
    const group = pending.splice(0, 16)
    if (pending.length) queueMicrotask(flush)
    if (!group.length) return
    try {
      const replies = await client.evidenceMany(
        group.map(({ check }) => check),
        { signal, pin: memo?.pin },
      )
      for (const [i, result] of replies.entries()) {
        if (result.status === 'fulfilled') group[i].resolve(result.value)
        else group[i].reject(result.reason)
      }
    } catch (e) {
      for (const row of group) row.reject(e)
    } finally {
      for (const row of group) active.delete(row.key)
    }
  }
  return async (task, run, local) => {
    local.throwIfAborted()
    const prior = memo?.find(task, run)
    if (prior) return structuredClone(prior)
    const key = JSON.stringify([task, run])
    let inflight = active.get(key)
    if (!inflight) {
      inflight = new Promise((resolve, reject) => {
        pending.push({
          key,
          check: { run, expect: { task, current: true, accepted: true } },
          resolve,
          reject,
        })
        if (pending.length === 1) queueMicrotask(flush)
      })
      active.set(key, inflight)
    }
    const result = await inflight
    local.throwIfAborted()
    memo?.remember(result)
    return structuredClone(result)
  }
}
function waveReporter(client, signal, remaining, observe = 'separate') {
  let pending = [],
    timer
  const flush = async () => {
    clearTimeout(timer)
    const group = pending
    pending = []
    const entries = group.filter((x) => {
      if (!x.signal.aborted) return true
      x.reject(x.signal.reason)
      return false
    })
    if (!entries.length) return
    try {
      if (entries.length === 1 && observe !== 'attached') {
        const [x] = entries
        x.resolve(await client.report(x.input, { key: x.key, signal: x.signal }))
        return
      }
      const results = await client.reportMany(
        entries.map(({ input, key, expect }) => ({ input, key, expect })),
        { signal, observe },
      )
      for (const [i, result] of results.entries()) {
        if (result.status === 'fulfilled')
          entries[i].resolve(
            observe === 'attached' && result.claims
              ? { ...result.value, [verifiedSubmission]: result.claims }
              : result.value,
          )
        else entries[i].reject(result.reason)
      }
    } catch (error) {
      for (const x of entries) x.reject(error)
    }
  }
  return (input, { key, signal, expect }) =>
    new Promise((resolve, reject) => {
      pending.push({ input, key, signal, expect, resolve, reject })
      // Allow local digest completions to arrive together. Never hold a
      // finished job for the duration of another job's model or tool call.
      if (--remaining === 0) queueMicrotask(flush)
      else if (pending.length === 1) timer = setTimeout(flush, 2)
    })
}
// Internal to the Node host. Keep coalescing claim-local, so simultaneous
// submissions share a round trip without waiting for slow siblings.
export function leaseRunner(client, { signal, heartbeatMs, maxRunMs, count, beforeReport, observe }) {
  const inputs = new Map(),
    readInput = waveReader(client, signal),
    readEvidence = waveEvidence(client, signal),
    submit = waveReporter(client, signal, count, observe)
  return (job, perform) =>
    executeLease(client, job, perform, {
      inputs,
      readInput,
      readEvidence,
      signal,
      heartbeatMs,
      maxRunMs,
      fleet: true,
      publish: async (data, opts) => {
        const expect = await beforeReport(job, data, opts.key)
        return submit(data, { ...opts, expect })
      },
    })
}
async function executeLease(client, job, perform, options) {
  const identity = { task: job.task, session: job.session }
  const outcome = { ...identity, slot: job.slot }
  const fail = (code, key) => ({ ...outcome, state: 'unconfirmed', error: code, ...(key ? { key } : {}) })
  if (job.expires <= client.now() + 1000 || options.signal?.aborted) return fail('lease_unavailable')
  const stop = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
  let expires = job.expires,
    sending = Promise.resolve(),
    timer,
    expiry,
    halting = false,
    failure
  let usage = job.usage ? { ...job.usage } : { tokens: 0, cents: 0 }
  const setTotals = (next) => {
    guard(
      asObject(next) &&
        Number.isSafeInteger(next.cents) &&
        Number.isSafeInteger(next.tokens) &&
        next.cents >= usage.cents &&
        next.tokens >= usage.tokens,
      'usage_regressed',
    )
    guard(next.tokens <= job.limits.tokens && next.cents <= job.limits.cents, 'reservation_exceeded')
    usage = { tokens: next.tokens, cents: next.cents }
  }
  const cancel = (error) => {
    failure ??= reportError(error)
    stop.abort(failure)
  }
  const disarm = () => {
    clearTimeout(timer)
    clearTimeout(expiry)
  }
  const arm = () => {
    disarm()
    if (halting || signal.aborted) return
    const left = expires - client.now()
    if (left <= 1000) return cancel(new PoggleError('lease_lost'))
    expiry = setTimeout(() => cancel(new PoggleError('lease_lost')), left - 500)
    timer = setTimeout(
      () => {
        if (!halting && !signal.aborted) enqueue({ action: 'heartbeat' }).catch(() => {})
      },
      Math.max(500, Math.min(options.heartbeatMs, Math.floor(left / 3))),
    )
  }
  function enqueue(fields) {
    const data = { ...identity, ...fields, usage: { ...usage } },
      key = unique()
    const next = sending.then(async () => {
      signal.throwIfAborted()
      guard(client.now() < expires - 500, 'lease_lost')
      const reply = options.witness
        ? await client.write(
            'witness',
            { action: 'heartbeat', session: job.session, usage: data.usage },
            { key, signal },
          )
        : await client.report(data, { key, signal })
      if (!reply.expires || reply.session !== job.session)
        throw new PoggleError('invalid_reply', 0, { key })
      if (options.fleet && reply.guidance?.paused) throw new PoggleError('session_paused', 409, { key })
      if (options.fleet && reply.guidance?.pending) throw new PoggleError('guidance_pending', 409, { key })
      expires = reply.expires
      arm()
      return reply
    })
    sending = next.catch(cancel)
    return next
  }
  const maintain = {
    signal,
    now: () => client.now(),
    remaining: () => ({
      tokens: job.limits.tokens - usage.tokens,
      cents: job.limits.cents - usage.cents,
      ms: Math.max(0, expires - client.now()),
    }),
    usage: (next) => {
      guard(!halting && !signal.aborted, 'closed')
      setTotals(next)
    },
    checkpoint: (progress, next, totals) => {
      guard(!halting && !signal.aborted, 'closed')
      if (totals) setTotals(totals)
      return enqueue({ action: 'checkpoint', progress, next })
    },
    ...(!options.witness
      ? {
          observe: (pin, { key } = {}) => {
            guard(!halting && !signal.aborted && asObject(pin), 'closed')
            return client.observeEffect(
              { id: pin.id, digest: pin.digest, session: job.session },
              { key, signal },
            )
          },
          transcript: (window = {}) =>
            client.read('transcript', { ...window, session: job.session }, { signal }),
          search: (q, options = {}) =>
            client.read('search', { limit: 3, budget: 480, ...options, q }, { signal }),
          recall: (path, budget) =>
            client.read(
              'file.notes',
              { path, excludeSession: job.session, ...(budget ? { budget } : {}) },
              { signal },
            ),
          record: (fields, { key } = {}) => {
            guard(!halting && !signal.aborted, 'closed')
            return client.write('session.record', { ...fields, session: job.session }, { key, signal })
          },
          guidance: (after = 0) =>
            client.read('session.control', { session: job.session, after }, { signal }),
          acknowledge: (version) => {
            guard(!halting && !signal.aborted, 'closed')
            return enqueue({ action: 'heartbeat', acknowledge: version })
          },
          requestTool: (request, { key } = {}) => {
            guard(!halting && !signal.aborted, 'closed')
            return client.tool({ ...request, session: job.session, action: 'request' }, { key, signal })
          },
          toolState: async (id) => {
            guard(!halting && !signal.aborted, 'closed')
            const r = await client.read('tool', { id }, { signal })
            guard(r.session === job.session, 'wrong_assignment')
            return r
          },
        }
      : {}),
    ...(!options.witness
      ? {
          brief: () => assignmentBrief(job),
          noteAt: (index) => {
            guard(Number.isInteger(index) && index >= 0 && index < job.notes.length, 'unknown_input')
            return maintain.note(job.notes[index][0])
          },
          // A pinned excerpt is for discovery. Only noteAt verifies the full bytes.
          sourceAt: async (index, { start = 0, limit = 1200 } = {}) => {
            guard(Number.isInteger(index) && index >= 0 && index < job.notes.length, 'unknown_input')
            const [id, version, digest] = job.notes[index]
            const n = await client.read('source', { id, version, start, limit }, { signal })
            guard(
              n.id === id &&
                n.project === client.project &&
                n.version === version &&
                digest === n.digest &&
                n.start === start,
              'inputs_changed',
            )
            return n
          },
          prerequisiteAt: (index) => {
            guard(
              Number.isInteger(index) && index >= 0 && index < job.prerequisites.length,
              'unknown_input',
            )
            return maintain.prerequisite(job.prerequisites[index][0])
          },
        }
      : {}),
    // Read only pinned references. No token, arbitrary fetch or write handle is
    // passed to the executor. Delegate network authority separately if needed.
    note: async (id) => {
      const match = job.notes.find(([key]) => key === id)
      guard(match, 'unknown_input')
      if (options.witness) {
        const n = await client.read('witness.read', { view: 'note', id, session: job.session }, { signal })
        guard(n.version === match[1] && n.digest === match[2], 'inputs_changed')
        return n
      }
      signal.throwIfAborted()
      const key = JSON.stringify(match)
      let pending = options.inputs?.get(key)
      if (!pending) {
        pending = options.readInput({ id, version: match[1] }).then(async (n) => {
          guard(
            n.id === id &&
              n.version === match[1] &&
              n.project === client.project &&
              (!match[2] || match[2] === n.digest) &&
              (await digestJson({ title: n.title, body: n.body, source: n.source ?? null })) === n.digest,
            'inputs_changed',
          )
          return n
        })
        if (options.inputs && options.inputs.size < 64) options.inputs.set(key, pending)
        pending.catch(() => options.inputs?.delete(key))
      }
      const result = await pending
      signal.throwIfAborted()
      return structuredClone(result)
    },
    prerequisite: async (id) => {
      const match = job.prerequisites.find(([key]) => key === id)
      guard(match, 'unknown_input')
      if (options.witness) {
        const r = await client.read(
          'witness.read',
          { view: 'prerequisite', id, session: job.session },
          { signal },
        )
        guard(r.task === id && r.version === match[1], 'inputs_changed')
        return r
      }
      return options.readEvidence(id, match[1], signal)
    },
  }
  const shutdown = setTimeout(() => cancel(new PoggleError('execution_timeout')), options.maxRunMs)
  let onAbort
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(failure || new PoggleError('cancelled'))
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  let reportKey,
    submitted = false
  try {
    arm()
    let result
    try {
      result = await Promise.race([
        Promise.resolve().then(() => {
          signal.throwIfAborted()
          return perform(structuredClone(job), Object.freeze(maintain))
        }),
        cancelled,
      ])
    } catch (e) {
      if (signal.aborted || failure) throw e
      // Never copy an exception from the executor into a shared checkpoint.
      result = {
        action: 'block',
        progress: 'Executor stopped before producing a complete result.',
        next: 'Check the executor and confirm the last checkpoint before retrying.',
      }
    }
    halting = true
    clearTimeout(timer)
    await sending
    if (failure) throw failure
    signal.throwIfAborted()
    guard(asObject(result) && ['submit', 'handoff', 'block'].includes(result.action), 'invalid_report')
    guard(
      typeof result.progress === 'string' && result.progress.trim() && result.progress.length <= 4000,
      'progress_required',
    )
    if (result.action === 'submit') {
      guard(asObject(result.artifact) && asObject(result.usage), 'artifact_and_usage_required')
    } else guard(typeof result.next === 'string' && result.next.trim(), 'next_required')
    if (result.usage) setTotals(result.usage)
    // A result cannot replace the task, key, session or actor.
    reportKey = unique()
    const data = {
      ...identity,
      progress: result.progress,
      action: result.action,
      usage,
      ...(result.action === 'submit'
        ? {
            artifact: result.artifact,
            ...(result.observations ? { observations: result.observations } : {}),
          }
        : { next: result.next }),
    }
    guard(client.now() < expires - 500, 'lease_lost')
    const r = options.witness
      ? await client.write(
          'witness',
          {
            action: result.action,
            session: job.session,
            usage,
            method: options.witness,
            ...(result.action === 'submit' ? { artifact: result.artifact } : {}),
          },
          { key: reportKey, signal },
        )
      : await options.publish(data, { key: reportKey, signal })
    if (!options.witness)
      guard(
        r?.session === job.session &&
          r?.task === job.task &&
          (result.action !== 'submit' || checkScope(r.run)),
        'invalid_reply',
      )
    submitted = true
    disarm()
    if (options.confirm && r.run) {
      options.proofs.set(job.session, {
        run: r.run,
        expect: {
          task: job.task,
          assignment: job.session,
          agent: client.actor,
          suite: job.standard?.slug ?? null,
          suite_revision: job.standard?.version ?? null,
          suite_digest: job.standard?.digest ?? null,
          current: true,
          grade: r.verdict,
          output_digest: await digestJson(result.artifact),
        },
      })
    }
    return { ...outcome, ...r, key: reportKey }
  } catch (e) {
    const error =
      failure ??
      (e instanceof PoggleError ? e : new PoggleError(signal.aborted ? 'cancelled' : 'executor_stopped'))
    return {
      ...fail(error.code, reportKey || error.key),
      ...recoveryHints(error),
      ...(submitted ? { submitted: true } : {}),
    }
  } finally {
    halting = true
    clearTimeout(shutdown)
    disarm()
    signal.removeEventListener('abort', onAbort)
    stop.abort()
  }
}

// A dedicated credential cannot read project records, standards or the
// candidate result. Keep the independently configured method outside task text.
export async function runReproduction(
  client,
  {
    method,
    task,
    skills = [],
    processors,
    perform,
    signal,
    heartbeatMs = 60000,
    maxRunMs = 900000,
    session,
  } = {},
) {
  guard(client instanceof Poggle && typeof perform === 'function', 'executor_required')
  guard(
    typeof method === 'string' && method.trim().length > 0 && method.trim().length <= 180,
    'method_required',
  )
  guard(
    Number.isSafeInteger(heartbeatMs) &&
      heartbeatMs >= 1000 &&
      Number.isSafeInteger(maxRunMs) &&
      maxRunMs >= 1000 &&
      maxRunMs <= 86400000,
    'invalid_deadline',
  )
  const f = await client.focus({}, { witness: true, signal })
  guard(f.permissions.length === 1 && f.permissions[0] === 'witness', 'scope_required')
  const key = unique()
  let job
  if (session) {
    guard(
      f.assigned.some((s) => s.session === session && (!task || task === s.task)),
      'lease_lost',
    )
    job = await client.read('witness.read', { view: 'assignment', session }, { signal })
  } else {
    if (!f.active) return { state: 'idle', reason: 'paused', afterSeconds: 60 }
    const reply = await client.write(
      'witness',
      { action: 'claim', skills, ...(processors ? { processors } : {}), ...(task ? { task } : {}) },
      { key, signal },
    )
    if (!reply.lease) return { state: 'idle', key, reason: reply.reason, afterSeconds: reply.afterSeconds }
    job = reply.lease
  }
  return executeLease(
    client,
    job,
    async (input, ctx) => {
      const { signal, usage, remaining, note, prerequisite, now } = ctx
      const result = await perform(
        input,
        Object.freeze({ signal, usage, remaining, note, prerequisite, now }),
      )
      guard(result && asObject(result.artifact) && asObject(result.usage), 'artifact_and_usage_required')
      return {
        action: 'submit',
        progress: 'Independent calculation',
        usage: result.usage,
        artifact: result.artifact,
      }
    },
    { signal, heartbeatMs, maxRunMs, witness: method },
  )
}
