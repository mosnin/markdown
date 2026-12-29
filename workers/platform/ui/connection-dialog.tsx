import { useRef, useState } from 'react'
import { CheckCircle2, Download } from 'lucide-react'
import { type JWK } from 'jose'
import { api, useApp, useNow, useRemote } from './use'
import { admins, short, type Row } from './types'
import { Button, Copy, Facts, Field, Identifier, Load, ModalFrame, When } from './parts'
import { downloadJson } from './lists'
import { trustedSigningKey } from '../shared/attest'
import {
  challengeMs,
  grantKinds,
  type ConnectionKind,
  type ConnectionRequest,
  type ConnectionScope,
  type ConnectionWire,
} from '../shared/connection'
import { connectionRequest, verifyConnection } from '../shared/connection-proof'

type Grant = { id: string; name: string; actor: string; expires: number; permissions: string[] }
type Check = { request: ConnectionRequest; scope: ConnectionScope; grant: Grant; key: JWK; pin: string }
type Route = { org: string; project: string; connection: ConnectionKind }
const command = 'node --env-file=runner.env poggle/scripts/poggle.mjs check-access < request.json'
const describe = (scope: ConnectionScope) =>
  scope.via === 'agent'
    ? 'Govern agent · Admetos MCP'
    : scope.via === 'user'
      ? 'Admetos user · Team MCP'
      : scope.wire === 'api'
        ? 'Project token · API'
        : 'Project token · Direct MCP'

async function current(r: Route, id: string, wire: ConnectionWire) {
  const { org, project, connection } = r
  const [page, keys, state] = await Promise.all([
    api.grants('runners', { project, connection, id }),
    api.read('proof.key'),
    api.read('activation.local', { project }),
  ])
  const grant = page.items?.[0] as Grant
  if (
    !grant ||
    page.items.length !== 1 ||
    grant.id !== id ||
    grant.expires <= Date.now() ||
    !state.allowAgents ||
    state.paused ||
    state.project !== 'active'
  )
    throw Error()
  const key = await trustedSigningKey(keys.keys?.[0])
  const scope = {
    org,
    project,
    wire,
    via: connection,
    version: keys.version,
    actor: grant.actor,
    permissions: grant.permissions,
  }
  return { scope, grant, key, pin: key.kid }
}

export function ConnectionDialog({ data }: { data: Row }) {
  const { ws } = useApp()
  const project = ws.projects.find((p) => p.id === data.project)
  const available =
    admins(ws.actor) &&
    data.org === ws.actor.org &&
    grantKinds.includes(data.path) &&
    project?.status === 'active' &&
    !ws.policy.pause &&
    ws.policy.allowAgents
  return (
    <ModalFrame title="Verify a runner" description={available ? project.name : undefined}>
      {available ? (
        <CheckRunner
          key={[data.org, data.project, data.path].join('/')}
          org={data.org}
          project={data.project}
          connection={data.path}
        />
      ) : (
        <p className="dialog-lede" role="alert">
          The project or your access changed. Return to Service access and refresh.
        </p>
      )}
    </ModalFrame>
  )
}

function CheckRunner(r: Route) {
  const { close } = useApp()
  const [pages, move] = useState<number[]>([])
  const before = pages.at(-1)
  const page = useRemote(
    () => api.grants('runners', { project: r.project, connection: r.connection, before }),
    'runner-page:' + before,
    false,
  )
  const [wire, protocol] = useState<ConnectionWire>('mcp')
  const [grant, choose] = useState('')
  const [check, start] = useState<Check>()
  const [seen, confirm] = useState<{ issued: number; until: number }>()
  const [busy, pending] = useState(false)
  const [issue, problem] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const now = useNow()
  const ends = seen?.until ?? (check ? Math.min(check.request.at + challengeMs, check.grant.expires) : 0)
  const stale = !!check && now >= ends
  const reset = () => {
    start(undefined)
    confirm(undefined)
    problem('')
    choose('')
    move([])
    page.reload()
  }
  const prepare = async (g: Grant) => {
    pending(true)
    problem('')
    try {
      const snapshot = await current(r, g.id, wire)
      if (
        snapshot.grant.actor !== g.actor ||
        snapshot.grant.expires !== g.expires ||
        JSON.stringify(g.permissions) !== JSON.stringify(snapshot.grant.permissions)
      )
        throw Error()
      const request = await connectionRequest(snapshot.scope)
      start({ ...snapshot, request })
    } catch {
      problem(
        'Could not confirm this grant, project or release. Refresh Service access before trying again.',
      )
    } finally {
      pending(false)
    }
  }
  const verify = async (c: Check) => {
    pending(true)
    problem('')
    try {
      const source = input.current?.value.trim() || ''
      if (input.current) input.current.value = ''
      // Never forward a pasted value. Only the approved grant pointer goes
      // back to the manager endpoint, after a local signature check.
      const result = JSON.parse(source)
      if (!result || typeof result.receipt !== 'object' || Object.keys(result).length !== 1) throw Error()
      await verifyConnection(result.receipt, c.key, c.pin, c.request, c.scope)
      const fresh = await current(r, c.grant.id, c.scope.wire)
      if (fresh.pin !== c.pin || fresh.grant.expires !== c.grant.expires) throw Error()
      const inspected = await verifyConnection(result.receipt, fresh.key, c.pin, c.request, fresh.scope)
      if (inspected.until > fresh.grant.expires) throw Error()
      confirm(inspected)
    } catch {
      problem('Could not confirm the receipt. Check the grant, release and time, then use a fresh request.')
    } finally {
      pending(false)
    }
  }
  return (
    <div className="runner-check">
      {!check ? (
        <Load data={page}>
          {(result) => {
            const entries: Grant[] = result.items
            const selected = entries.find((g) => g.id === grant)
            return (
              <>
                <div className="runner-fields">
                  <Field label="Project grant">
                    <select
                      value={grant}
                      disabled={busy}
                      onChange={(e) => {
                        choose(e.target.value)
                        problem('')
                      }}
                    >
                      <option value="">{entries.length ? 'Select a grant' : 'No active grants'}</option>
                      {entries.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} · {short(g.id)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {r.connection === 'direct' && (
                    <Field label="Runner interface">
                      <select
                        value={wire}
                        disabled={busy}
                        onChange={(e) => {
                          protocol(e.target.value as ConnectionWire)
                          problem('')
                        }}
                      >
                        <option value="mcp">Direct MCP</option>
                        <option value="api">Command API</option>
                      </select>
                    </Field>
                  )}
                </div>
                {(result.next || pages.length > 0) && (
                  <div className="runner-tools">
                    <Button
                      small
                      disabled={!pages.length || busy}
                      onClick={() => {
                        choose('')
                        move(pages.slice(0, -1))
                      }}
                    >
                      Previous grants
                    </Button>
                    <Button
                      small
                      disabled={!result.next || busy}
                      onClick={() => {
                        choose('')
                        move([...pages, result.next])
                      }}
                    >
                      Next grants
                    </Button>
                  </div>
                )}
                {selected ? (
                  <Facts
                    items={[
                      ['Runner', <Identifier id={selected.actor} />],
                      ['Permissions', selected.permissions.join(', ')],
                      ['Grant expires', <When at={selected.expires} full />],
                    ]}
                  />
                ) : null}
                <p>
                  {entries.length
                    ? 'Confirm the runner’s identity, permissions and active release. This check leaves the queue unchanged.'
                    : 'Connect a runner with read access for this project first. Witness grants use the separate witness check.'}
                </p>
                {issue && (
                  <p className="warning" role="alert">
                    {issue}
                  </p>
                )}
                <div className="dialog-footer">
                  <Button variant="ghost" onClick={() => close()}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!selected || selected.expires <= now || busy}
                    onClick={() => selected && void prepare(selected)}
                  >
                    Create request
                  </Button>
                </div>
              </>
            )
          }}
        </Load>
      ) : (
        <>
          <div className="runner-heading">
            <b>{check.grant.name}</b>
            <span>{describe(check.scope)}</span>
          </div>
          {stale ? (
            <p className="warning" role="status">
              This {seen ? 'receipt' : 'request'} has expired. Start a new check.
            </p>
          ) : seen ? (
            <>
              <div className="runner-confirmed" role="status">
                <CheckCircle2 size={16} />
                Connection verified
              </div>
              <Facts
                items={[
                  ['Runner', <Identifier id={check.scope.actor} />],
                  ['Permissions', check.request.permissions.join(', ')],
                  ['Release', <Identifier id={check.scope.version} />],
                  ['Signing key', <Identifier id={check.pin} />],
                  ['Observed', <When at={seen.issued} full />],
                ]}
              />
              <p>
                The signed receipt matched this project and the current grant. It describes a single read.
                Each assignment still requires live authorization.
              </p>
            </>
          ) : (
            <>
              <div>
                <b>1. Send the request to the runner</b>
                <p>
                  Use the approved host and its own actor and key pins. The request expires in{' '}
                  {Math.min(5, Math.max(1, Math.ceil((ends - now) / 60000)))} min.
                </p>
                <div className="runner-tools">
                  <Button small icon={Download} onClick={() => downloadJson(check.request, 'request')}>
                    Save request.json
                  </Button>
                  <Copy value={JSON.stringify(check.request)} label="Copy request" />
                </div>
              </div>
              <div>
                <b>2. Run from the extracted kit</b>
                <div className="service-command">
                  <code>{command}</code>
                  <Copy value={command} compact label="Copy check command" />
                </div>
              </div>
              <Field
                label="3. Paste the signed response"
                hint="Use the JSON within two minutes. Keep tokens and credentials on the host."
              >
                <textarea
                  ref={input}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  rows={3}
                  maxLength={1600}
                  placeholder={'{"receipt":{…}}'}
                  onChange={() => problem('')}
                />
              </Field>
              {issue && (
                <p className="warning" role="alert">
                  {issue}
                </p>
              )}
            </>
          )}
          <div className="dialog-footer">
            <Button variant="ghost" disabled={busy} onClick={reset}>
              Start over
            </Button>
            {seen || stale ? (
              <Button variant="primary" onClick={() => close()}>
                Done
              </Button>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void verify(check)}>
                {busy ? 'Checking…' : 'Verify receipt'}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
