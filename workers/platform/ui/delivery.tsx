import { useState } from 'react'
import { Download, GitCompareArrows } from 'lucide-react'
import { api, useRead } from './use'
import { Block, Button, Copy, DataBlock, Field, Load, Status } from './parts'
import { type Row, number, money, short } from './types'
import { downloadJson } from './lists'
import { explain } from './client'

export function Delivery({ id }: { id: string }) {
  const [open, toggle] = useState(false)
  return (
    <Block title="Client evidence" description="Compare the web, API and MCP records for this submission.">
      <div className="compare-launch">
        <Button icon={GitCompareArrows} onClick={() => toggle(!open)}>
          {open ? 'Close comparison' : 'Compare clients'}
        </Button>
      </div>
      {open && <Readback id={id} />}
    </Block>
  )
}
function Readback({ id }: { id: string }) {
  const response = useRead('delivery', { id }, false)
  return <Load data={response}>{(r) => <Compare r={r} />}</Load>
}
function Compare({ r }: { r: Row }) {
  const [busy, wait] = useState(false),
    [result, set] = useState<Row | null>(null),
    [error, problem] = useState('')
  if (!r.complete) return <p className="requirement">{r.reason}</p>
  async function compare(f: FormData) {
    wait(true)
    set(null)
    problem('')
    try {
      const observations = [r.observation]
      for (const k of ['api', 'mcp']) {
        const text = String(f.get(k) || '').trim()
        if (!text) continue
        let row
        try {
          row = JSON.parse(text)
        } catch {
          throw Error('Check the ' + k.toUpperCase() + ' JSON.')
        }
        const observation = row?.observation || row
        if (observation?.surface !== k || observation?.recordId !== r.id)
          throw Error('Use the ' + k.toUpperCase() + ' readback for this submission.')
        observations.push(observation)
      }
      set(await api.read('reconcile', { id: r.id, observations }))
    } catch (e) {
      problem(e instanceof Error ? e.message : explain(e))
    } finally {
      wait(false)
    }
  }
  return (
    <form
      className="compare-clients"
      onSubmit={(e) => {
        e.preventDefault()
        compare(new FormData(e.currentTarget))
      }}
      onChange={() => {
        set(null)
        problem('')
      }}
    >
      <div className="delivery-meta">
        <Status state="accepted" label="Web record read" />
        <span>
          Session total · {number(r.usage.tokens)} tokens · {money(r.usage.cents)}
        </span>
      </div>
      <DataBlock value={r.observation} title="Web observation" />
      <div className="delivery-meta">
        <Copy value={JSON.stringify([r.expected])} label="Copy expected records" />
        <Button
          small
          icon={Download}
          onClick={() => downloadJson(r.observation, 'poggle-ui-' + short(r.id))}
        >
          Export observation
        </Button>
      </div>
      <p>
        Read this run through the API and MCP with project access. Paste each observation with its seal, or
        the complete delivery record. Leave missing readbacks empty.
      </p>
      <DataBlock
        title="Read commands"
        value={
          "node poggle.mjs read delivery <<'EOF'\n" +
          JSON.stringify({ id: r.id }) +
          '\nEOF\n\nMCP view\n' +
          JSON.stringify({ view: 'delivery', input: { id: r.id } })
        }
      />
      {['api', 'mcp'].map((k) => (
        <Field key={k} label={k.toUpperCase() + ' observation'} wide>
          <textarea
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            name={k}
            className="mono"
            maxLength={8000}
            placeholder="Paste JSON"
            rows={3}
          />
        </Field>
      ))}
      <div className="delivery-meta">
        <Button disabled={busy} type="submit" variant="primary">
          Check records
        </Button>
        {result && (
          <>
            <Status state={result.verdict} />
            <span>
              {result.coverage.graded} of {result.coverage.due} graded
            </span>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="banner warning">
          {error}
        </p>
      )}
      {result && (
        <div role="status" className="comparison-outcome">
          {result.verdict === 'pass' && <p>All three readbacks agree with this submission.</p>}
          {result.reasons.map((reason: string, i: number) => (
            <p key={i}>{reason.replace(r.id + ':', '').replace(':', ' · ')}</p>
          ))}
          {result.diagnostics.length > 0 && <DataBlock value={result.diagnostics} title="Diagnostics" />}
        </div>
      )}
      <small>
        Poggle verifies the workspace, project and client route for each readback. Usage comes from the
        session report. Confirm external charges with your provider.
      </small>
    </form>
  )
}
