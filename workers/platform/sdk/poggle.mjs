#!/usr/bin/env node
import { checkManifest } from './registration.mjs'
export { checkManifest }
import { verifyCollection } from '../shared/collection-proof.ts'
export { verifyCollection }
import { parseMaterial } from '../shared/material.ts'
import { pathToFileURL } from 'node:url'
import { existsSync, realpathSync } from 'node:fs'
import {
  fromEnvironment,
  PoggleError,
  verifyResultFile,
  resultSummary,
  verifyDeliveries,
  deliveryPlan,
  deliverySummary,
} from './client.mjs'
import { loadResultFile, saveResultFile, saveGradePacket } from './result-file.mjs'
import { passedRubric, rubricSummary } from './rubrics.mjs'
import { inspectFleet, checkFleet, fleetCoverage } from './fleet.mjs'
export {
  fleetOptions,
  fleetCoverage,
  approvedFleetOptions,
  checkFleet,
  fleetProfileDigest,
  inspectFleet,
  runFleet,
  reconcileFleet,
  retireFleet,
} from './fleet.mjs'
import {
  compareSources,
  sourceSummary,
  quoteSources,
  inspectSources,
  inspectionSummary,
  checkedSources,
} from './products.mjs'
export {
  AdmetosSources,
  sourceOptions,
  compareSources,
  sourceSummary,
  quoteSources,
  inspectSources,
  inspectionSummary,
  checkedSources,
  sourcePlanDigest,
} from './products.mjs'
export { connectionRequest, verifyConnection } from '../shared/connection-proof.ts'
export { openInbox } from './inbox.mjs'
export {
  Poggle,
  PoggleError,
  verifyResultFile,
  resultSummary,
  verifyDeliveries,
  deliveryPlan,
  deliverySummary,
  checkAttestation,
  checkEffectProof,
  assignmentBrief,
  digestJson,
  endpoint,
  fromEnvironment,
  runWave,
  runWorkflow,
  runReproduction,
} from './client.mjs'

const help = `Poggle project client • Node 24+
Configure POGGLE_TOKEN, POGGLE_ORG and POGGLE_PROJECT using the host secret store.
Use POGGLE_ACTOR and POGGLE_KEY_PIN to pin a grant and workspace signing key.
For direct MCP set POGGLE_TRANSPORT=mcp. For a team gateway use POGGLE_TRANSPORT=admetos,
POGGLE_TEAM and a separate ADMETOS_MCP_TOKEN. There is no fallback to a project token.
inspect-sources --local validates and prices a plan offline with POGGLE_TEAM, POGGLE_ORG and POGGLE_PROJECT.
POGGLE_SOURCE_MAX_READS (0..1024) caps business reads, including graph pages. Discovery is separate.
inspect-sources checks metadata only. --checked requires independent POGGLE_SOURCE_PIN and POGGLE_KEY_PIN.
Keys identify logical writes. Preserve the exact input and key until reconciled.

node poggle.mjs check-manifest [--summary] (public declaration only, requires POGGLE_MANIFEST_PIN)
node poggle.mjs doctor [witness]
node poggle.mjs inspect-deliveries < approved.json (offline profile, no token)
node poggle.mjs check-deliveries [--summary] < approved.json
node poggle.mjs export-deliveries evidence.json < approved.json
node poggle.mjs verify-deliveries evidence.json < approved.json (offline)
node poggle.mjs recheck-deliveries evidence.json < approved.json
Delivery checks require POGGLE_DELIVERY_PIN, POGGLE_KEY_PIN, POGGLE_ORG and POGGLE_PROJECT.
A verified file is historical. Use a current check before relying on the result.
node poggle.mjs check-access < request.json
node poggle.mjs verify-collection END_MS MINUTES < comparison.json
node poggle.mjs fleet-status JOURNAL_PATH
node poggle.mjs fleet-coverage [--summary] < reviewed-fleet.json (offline first-batch skills only)
node poggle.mjs check-fleet [--summary] < reviewed-fleet.json (requires POGGLE_FLEET_PIN and POGGLE_KEY_PIN)
node poggle.mjs inspect-sources [--summary | --local] < approved-plan.json
node poggle.mjs compare-sources [--summary | --checked] < approved-plan.json
node poggle.mjs focus [after]
node poggle.mjs witness-focus
node poggle.mjs brief TASK_ID
node poggle.mjs trace TASK_ID < options.json
node poggle.mjs check-chain TASK_ID < expectation.json
node poggle.mjs export-results FILE < request.json
node poggle.mjs verify-results FILE < expectation.json
node poggle.mjs extract-results FILE NEW_OUTPUT_FILE < expectation.json
node poggle.mjs recheck-results FILE < expectation.json
node poggle.mjs check-stream SUBSCRIPTION_ID
node poggle.mjs check-rubric RUN_ID < expectation.json
node poggle.mjs check-rubrics < batch.json
node poggle.mjs export-rubric RUN_ID NEW_PACKET_FILE < expectation.json
node poggle.mjs replay RUN_ID < expectation.json
node poggle.mjs check-reading RUN_ID < expectation.json
node poggle.mjs check-effect OBSERVATION_ID < expectation.json
node poggle.mjs receipt WRITE_KEY
node poggle.mjs approval HANDLE
node poggle.mjs check RUN_ID
node poggle.mjs history ROLLOUT_ID
node poggle.mjs check-capacity WORKFLOW_RUN_ID < expected-digest-and-stamp.json
node poggle.mjs workflow WORKFLOW_RUN_ID < expectations.json
node poggle.mjs read VIEW < input.json
node poggle.mjs expect RUN_ID < conditions.json
node poggle.mjs write work.plan|workflow.start|work.claim|work.step|verify|witness|change.propose|rollout.sample|tool.call|session.record|stream.dispatch|effect.check < request.json

Result commands require an independent POGGLE_KEY_PIN and {"task":"TASK_ID","run":"RUN_ID"}.
verify-results and extract-results work offline with POGGLE_ORG and POGGLE_PROJECT, no token.
extract-results verifies the entire file and saves the included final output as private JSON.
A historical file cannot establish current approval. Use recheck-results before relying on it.
Rubric expectation is {"task":"...","suiteDigest":"...","outputDigest":"..."} with optional outputDigest.
A batch is {"checks":[{"run":"...",...expectation}]}, 1 to 64 distinct runs.
Use requireAccepted:false only to inspect nonpassing or pending results. Exit 2 means stop.
Read input contains the fields for one view.
Write input is {"key":"unique-key","input":{...}}.
Check verifies a record and prints its status. Expect verifies required claims and fails on mismatches.
See https://poggle.admetos.si/skills/poggle/references/work.md`

async function jsonInput(input) {
  const chunks = []
  let size = 0
  for await (const part of input) {
    const buf = Buffer.from(part)
    size += buf.byteLength
    if (size > 480000) throw new PoggleError('body_too_large')
    chunks.push(buf)
  }
  try {
    const result = parseMaterial(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
    return result
  } catch {
    throw new PoggleError('invalid_json')
  }
}
export async function runCommand(client, argv, stdin, options = {}) {
  const [verb, arg, ...rest] = argv
  if (
    (['extract-results', 'export-rubric', 'verify-collection'].includes(verb)
      ? rest.length !== 1 || !rest[0]
      : rest.length) ||
    (!arg &&
      ![
        'focus',
        'witness-focus',
        'doctor',
        'check-manifest',
        'check-access',
        'inspect-deliveries',
        'check-deliveries',
        'check-fleet',
        'fleet-coverage',
        'inspect-sources',
        'compare-sources',
        'check-rubrics',
      ].includes(verb))
  )
    throw new PoggleError('usage')
  switch (verb) {
    case 'inspect-deliveries':
      if (arg !== undefined) throw new PoggleError('usage')
      return deliveryPlan(await jsonInput(stdin))
    case 'check-deliveries':
    case 'verify-deliveries':
    case 'export-deliveries':
    case 'recheck-deliveries': {
      const live = verb === 'check-deliveries'
      if (live ? arg !== undefined && arg !== '--summary' : !arg || arg.startsWith('-'))
        throw new PoggleError('usage')
      const plan = await jsonInput(stdin)
      const planPin = options.deliveryPin
      if (verb === 'verify-deliveries')
        return verifyDeliveries(await loadResultFile(arg), plan, {
          org: options.org,
          project: options.project,
          pin: options.pin,
          planPin,
        })
      const opts = { planPin, signal: options.signal }
      if (verb === 'recheck-deliveries')
        return client.recheckDeliveries(await loadResultFile(arg), plan, opts)
      const { file, report } = await client.checkDeliveries(plan, opts)
      if (verb === 'export-deliveries') await saveResultFile(arg, file)
      return live && arg ? deliverySummary(report) : report
    }
    case 'check-manifest':
      if (arg !== undefined && arg !== '--summary') throw new PoggleError('usage')
      return checkManifest({
        manifestPin: options.manifestPin,
        summary: arg === '--summary',
        fetcher: options.fetcher,
        signal: options.signal,
      })
    case 'extract-results':
    case 'verify-results':
    case 'recheck-results':
    case 'export-results': {
      const { task, run, summary = false, ...input } = await jsonInput(stdin)
      if (typeof summary !== 'boolean') throw new PoggleError('invalid_input')
      const present = (report) => (summary ? resultSummary(report) : report)
      const allowed = [
        'outputDigest',
        'requireChecks',
        'maxTasks',
        'maxPages',
        ...(verb === 'export-results' ? ['includeOutput', 'parallel', 'pageSize'] : ['requireOutput']),
        ...(verb === 'recheck-results' ? ['maxDepth'] : []),
      ]
      if (!task || !run || Object.keys(input).some((k) => !allowed.includes(k)))
        throw new PoggleError('invalid_input')
      if (verb === 'export-results') {
        const { file, report } = await client.exportResults(task, { run, ...input })
        await saveResultFile(arg, file)
        return present(report)
      }
      const file = await loadResultFile(arg)
      if (verb === 'recheck-results')
        return present(await client.recheckResults(file, task, { run, ...input }))
      if (verb === 'extract-results') {
        if (input.requireOutput !== undefined && input.requireOutput !== true)
          throw new PoggleError('invalid_input')
        input.requireOutput = true
      }
      const report = await verifyResultFile(file, {
        org: options.org,
        project: options.project,
        pin: options.pin,
        task,
        run,
        ...input,
      })
      if (verb === 'extract-results') await saveResultFile(rest[0], file.artifact)
      return present(report)
    }
    case 'inspect-sources':
    case 'compare-sources': {
      if (
        arg !== undefined &&
        arg !== '--summary' &&
        !(verb === 'inspect-sources' && arg === '--local') &&
        !(verb === 'compare-sources' && arg === '--checked')
      )
        throw new PoggleError('usage')
      const plan = await jsonInput(stdin)
      const raw = options.maxReads
      const maxReads =
        typeof raw === 'string' ? (/^(0|[1-9][0-9]{0,3})$/.test(raw) ? Number(raw) : NaN) : raw
      if (arg === '--local')
        return quoteSources(client ?? options, plan, { sourcePin: options.sourcePin, maxReads })
      const route = {
        gatewayToken: options.gatewayToken,
        fetch: options.fetch,
        sourcePin: options.sourcePin,
        maxReads,
      }
      if (verb === 'inspect-sources') {
        const report = await inspectSources(client, plan, route)
        return arg ? inspectionSummary(report) : report
      }
      if (arg === '--checked') return checkedSources(client, plan, route)
      const report = await compareSources(client, plan, route)
      return arg ? sourceSummary(report.results) : report
    }
    case 'fleet-coverage':
      if (arg !== undefined && arg !== '--summary') throw new PoggleError('usage')
      return fleetCoverage(await jsonInput(stdin), {
        profilePin: options.profilePin,
        summary: arg === '--summary',
      })
    case 'check-fleet':
      if (arg !== undefined && arg !== '--summary') throw new PoggleError('usage')
      return checkFleet(client, await jsonInput(stdin), {
        profilePin: options.profilePin,
        summary: arg === '--summary',
        signal: options.signal,
      })
    case 'fleet-status':
      return inspectFleet(arg)
    case 'verify-collection': {
      if (!/^[1-9]\d{11,14}$/.test(arg) || !['60', '360', '1440'].includes(rest[0]))
        throw new PoggleError('usage')
      if (!options.pin) throw new PoggleError('proof_key_unconfirmed')
      const source = await jsonInput(stdin)
      try {
        return await verifyCollection(source, {
          pin: options.pin,
          end: Number(arg),
          minutes: Number(rest[0]),
          release: options.release,
        })
      } catch {
        throw new PoggleError('collection_unverified')
      }
    }
    case 'check-access':
      if (arg !== undefined) throw new PoggleError('usage')
      return client.checkAccess(await jsonInput(stdin))
    case 'doctor':
      if (arg !== undefined && arg !== 'witness') throw new PoggleError('usage')
      return client.doctor({ witness: arg === 'witness' })
    case 'approval':
      return client.approvalStatus(arg)
    case 'witness-focus':
      if (arg) throw new PoggleError('usage')
      return client.focus({}, { witness: true })
    case 'focus':
      if (arg && !/^\d{1,15}$/.test(arg)) throw new PoggleError('invalid_cursor')
      return client.focus(arg ? { after: Number(arg) } : { limit: 2 })
    case 'trace': {
      const input = await jsonInput(stdin)
      if (Object.keys(input).some((k) => !['direction', 'titles', 'depth', 'limit', 'at'].includes(k)))
        throw new PoggleError('invalid_input')
      return client.read('graph.trace', { root: { kind: 'task', id: arg }, ...input })
    }
    case 'check-chain': {
      const input = await jsonInput(stdin)
      if (
        Object.keys(input).some(
          (k) =>
            ![
              'run',
              'inputDigest',
              'outputDigest',
              'requireChecks',
              'maxDepth',
              'maxTasks',
              'maxPages',
              'at',
            ].includes(k),
        )
      )
        throw new PoggleError('invalid_input')
      return client.checkChain(arg, input)
    }
    case 'brief':
      return client.read('brief', { id: arg })
    case 'check-rubrics': {
      const { checks, ...other } = await jsonInput(stdin)
      if (arg || Object.keys(other).length) throw new PoggleError('invalid_input')
      return rubricSummary(await client.checkRubrics(checks))
    }
    case 'export-rubric':
    case 'check-rubric': {
      const input = await jsonInput(stdin)
      if (
        Object.keys(input).some(
          (k) => !['task', 'suiteDigest', 'outputDigest', 'requireAccepted'].includes(k),
        )
      )
        throw new PoggleError('invalid_input')
      const { packet, report } = await client.checkRubric(arg, {
        ...input,
        includePacket: verb === 'export-rubric',
      })
      if (verb === 'export-rubric') await saveGradePacket(rest[0], packet)
      return report
    }
    case 'check-reading':
    case 'replay': {
      const { digest, task, requireAccepted, ...other } = await jsonInput(stdin)
      if (Object.keys(other).length) throw Error('Use digest, task and requireAccepted only.')
      if (verb === 'check-reading')
        return client.checkReading(arg, { digest, task, requireAccepted, pin: options.pin })
      return client.replayBuiltin(arg, { digest, task, requireAccepted })
    }
    case 'check-effect': {
      const { rule, digest, session } = await jsonInput(stdin)
      return client.checkEffect(arg, { rule, digest, session })
    }
    case 'check-stream':
      return client.checkStream(arg)
    case 'receipt':
      return client.receipt(arg)
    case 'read':
      return client.read(arg, await jsonInput(stdin))
    case 'write': {
      const request = await jsonInput(stdin)
      if (!request.key || !Object.hasOwn(request, 'input') || Object.keys(request).length !== 2)
        throw new PoggleError('key_and_input_required')
      return client.write(arg, request.input, { key: request.key })
    }
    case 'check-capacity': {
      const { digest, stamp, ...extra } = await jsonInput(stdin)
      if (Object.keys(extra).length) throw new PoggleError('expectation_required')
      return client.checkCapacity(arg, { digest, stamp, pin: options.pin })
    }
    case 'workflow': {
      const { digest, requireChecks = false, replay = false, ...extra } = await jsonInput(stdin)
      if (
        typeof digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(digest) ||
        typeof requireChecks !== 'boolean' ||
        typeof replay !== 'boolean' ||
        Object.keys(extra).length
      )
        throw new PoggleError('workflow_expectations_required')
      const { results, ...summary } = await client.checkWorkflow(arg, {
        digest,
        requireChecks,
        replay,
        pin: options.pin,
      })
      return { ...summary, signatures: results.length }
    }
    case 'history':
      return client.checkRollout(arg)
    case 'check':
    case 'expect': {
      const expect = verb === 'expect' ? await jsonInput(stdin) : {}
      if (verb === 'expect' && !Object.keys(expect).length) throw new PoggleError('conditions_required')
      const { claims, fingerprint, expires } = await client.evidence(arg, { pin: options.pin, expect })
      const {
        org,
        project,
        task,
        run,
        source,
        revision,
        grade,
        basis,
        output_digest,
        suite,
        suite_revision,
        current,
        accepted,
        independent,
        reproduction_required,
        reproduced,
        decision,
      } = claims
      return {
        signature: 'verified',
        fingerprint,
        expires,
        org,
        project,
        task,
        run,
        source,
        revision,
        grade,
        basis,
        output_digest,
        suite,
        suite_revision,
        current,
        accepted,
        independent,
        reproduction_required,
        reproduced,
        decision,
      }
    }
    default:
      throw new PoggleError('usage')
  }
}
if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const argv = process.argv.slice(2)
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) console.log(help)
  else {
    try {
      const c =
        (argv[0] === 'inspect-sources' && argv[1] === '--local') ||
        [
          'check-manifest',
          'fleet-status',
          'fleet-coverage',
          'verify-deliveries',
          'inspect-deliveries',
          'verify-results',
          'extract-results',
          'verify-collection',
        ].includes(argv[0])
          ? undefined
          : fromEnvironment()
      const result = await runCommand(c, argv, process.stdin, {
        manifestPin: process.env.POGGLE_MANIFEST_PIN,
        pin: process.env.POGGLE_KEY_PIN,
        release: process.env.POGGLE_RELEASE,
        profilePin: process.env.POGGLE_FLEET_PIN,
        deliveryPin: process.env.POGGLE_DELIVERY_PIN,
        sourcePin: process.env.POGGLE_SOURCE_PIN,
        team: process.env.POGGLE_TEAM,
        maxReads: process.env.POGGLE_SOURCE_MAX_READS,
        org: process.env.POGGLE_ORG,
        project: process.env.POGGLE_PROJECT,
        gatewayToken: process.env.ADMETOS_MCP_TOKEN,
      })
      console.log(JSON.stringify(result))
      if (['check-rubric', 'export-rubric'].includes(argv[0]) && !passedRubric(result)) process.exitCode = 2
      if (
        ['check-deliveries', 'export-deliveries', 'verify-deliveries', 'recheck-deliveries'].includes(
          argv[0],
        ) &&
        (result.status === 'hold' || result.meetsPolicy === false)
      )
        process.exitCode = 2
      if (argv[0] === 'check-fleet' && result.reason !== 'ready') process.exitCode = 2
      if (argv[0] === 'check-rubrics' && result.total !== result.passed) process.exitCode = 2
      if (['verify-collection', 'check-manifest'].includes(argv[0]) && result.status !== 'matched')
        process.exitCode = 2
      if (argv[0] === 'inspect-sources' && (result.supported === false || result.withinBudget === false))
        process.exitCode = 2
      if (argv[0] === 'compare-sources' && !result.matched) process.exitCode = 2
    } catch (e) {
      const { code, status, key, request, afterSeconds, approval, trace, expiresAt } =
        e instanceof PoggleError ? e : new PoggleError('client_failed')
      console.error(
        JSON.stringify({ error: code, status, key, request, afterSeconds, approval, trace, expiresAt }),
      )
      process.exitCode = 1
    }
  }
}
