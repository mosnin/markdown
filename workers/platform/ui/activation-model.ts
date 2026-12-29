import { serviceReview, type Activation, type Probe } from '../shared/activation'

export const routes = {
  agent: 'Govern agent through Admetos MCP',
  user: 'My Admetos identity through MCP',
  direct: 'Project token',
  graph: 'Read the Admetos work graph',
  publish: 'Publish verification results',
}
export type Pathway = keyof typeof routes
export type Remediation =
  | 'operator'
  | 'install'
  | 'manager'
  | 'grant'
  | 'access'
  | 'policy'
  | 'projects'
  | 'auth'
  | 'docs'
  | 'service'
  | 'test'
type Check = {
  name: string
  detail: string
  status: 'pass' | 'missing' | 'untested'
  label: string
  action?: Remediation
}
const tests: Record<Pathway, Probe | null> = {
  agent: 'discovery',
  user: 'discovery',
  direct: null,
  graph: 'graph',
  publish: 'publish',
}
const check = (
  name: string,
  ok: boolean,
  yes: string,
  no: string,
  detail: string,
  action?: Remediation,
): Check => ({
  name,
  status: ok ? 'pass' : 'missing',
  label: ok ? yes : no,
  detail,
  ...(!ok && action ? { action } : {}),
})
export const defaultsFor = (raw?: string): Pathway =>
  raw && Object.hasOwn(routes, raw) ? (raw as Pathway) : 'agent'
const failed = (c: Activation['checks']) =>
  Object.entries({
    origin: 'product address',
    redirects: 'callbacks',
    endpoint: 'MCP endpoint',
    scopes: 'app scopes',
    delegation: 'agent scopes',
    objects: 'object types',
    declarations: 'tool policies',
  })
    .filter(([key]) => !c[key as keyof Activation['checks']])
    .map(([, label]) => label)
    .join(', ')
export function requirements(r: Activation, path: Pathway) {
  const direct = path === 'direct',
    events = path === 'graph' || path === 'publish'
  const rows: Check[] = []
  const probe = tests[path]
  const eligible = !!r.local.project && r.local.project === 'active'
  const issuing = r.registration === 'current'
  const installed = r.installation === 'active'
  const runner = !events
  if (runner) {
    rows.push(
      check(
        'Workspace policy',
        r.local.allowAgents && !r.local.paused,
        'Enabled',
        !r.local.allowAgents ? 'Agents off' : 'Paused',
        !r.local.allowAgents
          ? 'An owner or administrator must enable project agents.'
          : r.local.paused
            ? 'The workspace has paused new assignments.'
            : 'Agents can receive new assignments under workspace limits.',
        'policy',
      ),
    )
    rows.push(
      check(
        'Project',
        eligible,
        'Active',
        r.local.project ? 'Inactive' : 'Choose project',
        eligible
          ? 'The project can accept assignments.'
          : r.local.project
            ? 'Choose an active project or resume this one.'
            : 'Create a project before connecting a runner.',
        'projects',
      ),
    )
  }
  if (!direct) {
    rows.push(
      check(
        'App registration',
        issuing,
        'Current',
        {
          missing: 'Pending',
          disabled: 'Disabled',
          changed: 'Changed',
          invalid: 'Check metadata',
          current: 'Current',
        }[r.registration],
        issuing
          ? 'The addresses, scopes, object types and tool policies match this release.'
          : r.registration === 'changed'
            ? 'A platform operator needs to review the ' + failed(r.checks) + '.'
            : 'A platform operator must review the Poggle manifest in Admetos Accounts.',
        'operator',
      ),
    )
    const suitable = events ? r.scopes[path] : r.scopes.read && r.scopes.write
    rows.push(
      check(
        'Workspace installation',
        installed && suitable,
        'Granted',
        !installed ? (r.installation === 'inactive' ? 'Inactive' : 'Pending') : 'Limited',
        !installed
          ? 'A workspace owner or admin can install Poggle once the app is registered.'
          : events
            ? path === 'graph'
              ? 'Requires events:read for the selected workspace.'
              : 'Requires events:publish for the selected workspace.'
            : 'A full runner needs context:read and context:write.',
        'install',
      ),
    )
  }
  if (path === 'agent') {
    rows.push(
      check(
        'Govern',
        r.govern,
        'Installed',
        'Required',
        r.govern
          ? 'The workspace grants agents:act to Govern. The actual principal is checked on use.'
          : 'Set up Govern with agents:act and activate the runner identity in this workspace.',
        'manager',
      ),
    )
  }
  if (events) {
    const configured = r.services.credentials === 'configured'
    rows.push(
      check(
        'Service identity',
        configured,
        'Configured',
        r.services.credentials === 'mismatch' ? 'Mismatch' : 'Pending',
        configured
          ? 'The Events binding and service identity are configured for this app.'
          : 'An operator must configure the private receiver with the registered service identity.',
        'service',
      ),
    )
    const grant = path === 'graph' ? r.services.read : r.services.publish
    const confirmed = grant === 'confirmed'
    rows.push({
      name: 'Token issuance',
      label: confirmed
        ? 'Confirmed'
        : grant === 'denied'
          ? 'Declined'
          : grant === 'unavailable'
            ? 'Unavailable'
            : grant === 'blocked'
              ? 'Blocked'
              : 'Not checked',
      status: confirmed ? 'pass' : grant === 'unchecked' ? 'untested' : 'missing',
      detail: confirmed
        ? 'Accounts issued a signed grant for this workspace and scope. The check made no Events request.'
        : grant === 'blocked'
          ? 'Resolve the registration, installation and identity requirements before testing.'
          : grant === 'denied'
            ? 'Review the app identity and granted scope in Accounts before retrying.'
            : 'Test this service scope without fetching a record or publishing a result.',
      ...(grant !== 'blocked' && !confirmed ? { action: grant === 'denied' ? 'service' : 'test' } : {}),
    })
  } else if (!direct) {
    const consent = r.consent.listed && r.consent.endpoint && r.consent.read && r.consent.write
    rows.push(
      check(
        'Current sign-in',
        consent,
        'Listed',
        !r.consent.listed ? 'Not listed' : !r.consent.endpoint ? 'Wrong address' : 'Limited',
        consent
          ? 'Accounts lists the Poggle endpoint with both context scopes for this sign-in.'
          : 'Check the installation and sign in to this workspace again. A runner needs its own authorization.',
        'auth',
      ),
    )
    const t = r.tools
    const pinned =
      consent &&
      t.valid &&
      t.expected.length > 0 &&
      t.aligned.length === t.expected.length &&
      new Set(t.expected).size === t.expected.length &&
      t.expected.every((name) => t.aligned.includes(name)) &&
      t.changes === 0 &&
      t.pending === 0
    rows.push(
      check(
        'MCP tool policies',
        pinned,
        t.aligned.length + ' aligned',
        t.aligned.length + ' of ' + t.expected.length,
        t.pending
          ? t.pending +
              (t.pending === 1 ? ' tool change awaits' : ' tool changes await') +
              ' administrator review. Compare the declarations in Accounts.'
          : pinned
            ? 'All published tool policies match the installed declarations and current catalog.'
            : 'Only tools with matching declarations and a current catalog entry count as aligned.',
        'manager',
      ),
    )
    rows.push({
      name: 'Gateway discovery',
      label: {
        confirmed: 'Confirmed',
        unpublished: 'Unavailable',
        mismatch: 'Mismatch',
        unchecked: 'Not checked',
        unavailable: 'Unavailable',
        unsupported: 'Unsupported',
      }[r.discovery],
      status: r.discovery === 'confirmed' ? 'pass' : r.discovery === 'unchecked' ? 'untested' : 'missing',
      detail:
        r.discovery === 'confirmed'
          ? 'The resource, issuer and context scopes match the shared team address.'
          : r.discovery === 'unsupported'
            ? 'This workspace needs an operator-configured gateway address.'
            : r.discovery === 'unchecked'
              ? 'Check the public resource metadata for the selected workspace. No credential is sent.'
              : 'The team address did not return the expected resource and issuer. Ask an operator to check the gateway mount.',
      ...(r.discovery === 'confirmed' ? {} : { action: r.discovery === 'unchecked' ? 'test' : 'service' }),
    })
  }
  if (path === 'agent' || path === 'direct' || path === 'user') {
    const n = r.counts?.[path] ?? 0
    rows.push(
      check(
        'Project grant',
        n > 0,
        n + ' on file',
        'Required',
        n
          ? 'Unexpired grants with work permission. Run the host check for this exact identity, scope and signing key.'
          : path === 'user'
            ? 'Connect your current Admetos user ID with work permission.'
            : direct
              ? 'Issue a short-lived token with work permission. Keep it on the runner host.'
              : 'Connect the approved Govern agent ID with work permission. A witness-only grant is separate.',
        eligible && r.local.allowAgents ? 'grant' : 'access',
      ),
    )
  }
  const issue = rows.find((row) => row.status === 'missing')
  const unmet = issue ?? rows.find((row) => row.status === 'untested')
  const testable =
    !!probe &&
    (probe === 'discovery'
      ? r.discovery !== 'unsupported'
      : issuing &&
        installed &&
        r.scopes[probe] &&
        r.services.credentials === 'configured' &&
        (probe === 'graph' ? r.services.read : r.services.publish) !== 'blocked')
  return {
    rows,
    unmet,
    passed: rows.filter((row) => row.status === 'pass').length,
    probe,
    testable,
    runner,
  }
}

// Keep the downloadable review independent of internal RPC data and workspace identifiers.
export function exportCheck(r: Activation, path: Pathway) {
  const { rows, passed } = requirements(r, path)
  const { expected, aligned, digest, changes, pending } = r.tools
  return {
    version: 1,
    path,
    at: r.at,
    passed,
    checks: rows.map(({ name, status, label }) => ({ name, status, label })),
    ...(path !== 'direct' && serviceReview(r.manifestPin) ? { manifestPin: r.manifestPin } : {}),
    ...(path !== 'direct' && { tools: { expected, aligned, digest, changes, pending } }),
    ...(r.counts && (path === 'direct' || path === 'agent' || path === 'user')
      ? { grants: r.counts[path] }
      : {}),
  }
}
