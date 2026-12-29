import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, FileCheck2, FileUp, X } from 'lucide-react'
import type { DeliveryPlan, inspectDeliveries } from '../shared/delivery-review'
import { byteLimit } from '../shared/result-format'
import { parseMaterial } from '../shared/material'
import { Button, IconButton } from './parts'
import { number } from './types'

export interface ApprovedSelection {
  plan: DeliveryPlan
  fingerprint: string
  historical?: Awaited<ReturnType<typeof inspectDeliveries>>
}

async function readLocal(source: File, limit: number) {
  if (source.size < 1 || source.size > limit) throw { code: 'invalid_file_size' }
  try {
    return parseMaterial(new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer()))
  } catch {
    throw { code: 'invalid_file' }
  }
}
type LocalFile = { file?: File; choose: (file?: File) => void; busy: boolean; label: string }
function FilePick({ file, choose, busy, label }: LocalFile) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <div className="delivery-input">
      <input
        hidden
        type="file"
        aria-label={label + ' JSON'}
        accept=".json,application/json"
        ref={picker}
        disabled={busy}
        onChange={(e) => {
          const selected = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (selected) choose(selected)
        }}
      />
      <Button icon={FileUp} small disabled={busy} onClick={() => picker.current?.click()}>
        {label}
      </Button>
      {file && (
        <>
          <span>
            {file.name} · {number(file.size)} B
          </span>
          <IconButton label={'Remove ' + label} icon={X} onClick={() => choose()} disabled={busy} />
        </>
      )}
    </div>
  )
}

// No file-supplied endpoints or grants. Reading a file must never initiate a
// result request. A separate action compares only the authorized task IDs.
export function DeliveryFiles({
  project,
  org,
  pin,
  name,
  back,
  done,
  failure,
}: {
  project: string
  org: string
  pin: string
  name: string
  back: () => void
  done: (v: ApprovedSelection) => void
  failure: (e: unknown) => string
}) {
  const [selection, choose] = useState<File>()
  const [proof, attach] = useState<File>()
  const [value, set] = useState('')
  const [busy, wait] = useState(false)
  const [issue, warn] = useState('')
  const live = useRef(false)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const planPin = value.trim().toLowerCase()
  const valid = /^[a-f0-9]{64}$/.test(planPin)
  async function inspect() {
    if (busy || !valid || !selection) return
    wait(true)
    warn('')
    try {
      const { reviewDeliveryPlan, inspectDeliveries } = await import('../shared/delivery-review')
      const { plan, fingerprint } = await reviewDeliveryPlan(await readLocal(selection, 480000))
      if (plan.org !== org || plan.project !== project) throw { code: 'scope_changed' }
      if (planPin !== fingerprint) throw { code: 'delivery_plan_changed' }
      if (!live.current) return
      const historical = proof
        ? await inspectDeliveries(await readLocal(proof, byteLimit), plan, { org, project, pin, planPin })
        : undefined
      if (live.current) done({ plan, fingerprint, historical })
    } catch (error) {
      if (live.current) warn(failure(error))
    } finally {
      if (live.current) wait(false)
    }
  }
  return (
    <>
      <div className="modal-fields delivery-form">
        <div>
          <b>Saved selection · {name}</b>
          <p>
            Get the approved fingerprint from the reviewer through a separate channel. This check uses the
            signed-in workspace key and keeps both files on this device.
          </p>
        </div>
        <label className="delivery-fingerprint">
          <b>Selection fingerprint</b>
          <input
            type="text"
            aria-label="Selection fingerprint"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            disabled={busy}
            placeholder="64 hexadecimal characters"
            maxLength={80}
            aria-invalid={!!value && !valid}
            onChange={(e) => {
              set(e.target.value)
              warn('')
            }}
          />
          {!!value && !valid && <small className="warning">Enter the full 64-character fingerprint.</small>}
        </label>
        <div>
          <FilePick
            label="Choose selection"
            busy={busy}
            file={selection}
            choose={(s) => {
              choose(s)
              warn('')
            }}
          />
          <p className="muted">Required · JSON up to 480 KB</p>
        </div>
        <div>
          <FilePick
            label="Add evidence"
            busy={busy}
            file={proof}
            choose={(s) => {
              attach(s)
              warn('')
            }}
          />
          <p className="muted">
            Optional · Signed history up to 16 MiB. A separate live check confirms the current results.
          </p>
        </div>
        {busy && <p role="status">Checking files on this device…</p>}
        {issue && (
          <p role="alert" className="warning">
            {issue}
          </p>
        )}
      </div>
      <div className="dialog-footer">
        <Button small onClick={back} disabled={busy} icon={ArrowLeft}>
          Back
        </Button>
        <Button
          variant="primary"
          icon={FileCheck2}
          disabled={!valid || !selection || busy}
          onClick={inspect}
        >
          Check files
        </Button>
      </div>
    </>
  )
}
