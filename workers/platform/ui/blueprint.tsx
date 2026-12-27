import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { catalog } from '../shared/catalog'
import { useApp } from './use'
import { Button, PageTitle, Empty } from './parts'
import { Reader } from './map-reader'
import { safePosition, type Inventory } from './map-model'

export default function Blueprint() {
  const { go, route } = useApp()
  const [data, receive] = useState<Inventory>()
  const [failed, fail] = useState(false)
  const [attempt, again] = useState(0)
  useEffect(() => {
    const ctr = new AbortController()
    fail(false)
    async function load() {
      const r = await fetch('/product-map/blueprint.json', {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: ctr.signal,
      })
      if (!r.ok) throw Error()
      const d = (await r.json()) as Inventory
      if (
        d.format !== 'poggle.blueprint/1' ||
        d.revision !== catalog.revision ||
        d.paths.length === 0 ||
        Object.keys(d.records).length !== catalog.records.length
      )
        throw Error()
      if (!ctr.signal.aborted) receive(d)
    }
    load().catch(() => {
      if (!ctr.signal.aborted) fail(true)
    })
    return () => ctr.abort()
  }, [attempt])
  return (
    <div className="map-reading">
      <PageTitle title="Product map">
        <Button icon={ArrowLeft} onClick={() => go('map')}>
          Capability list
        </Button>
      </PageTitle>
      {failed ? (
        <Empty
          title="This inventory could not be loaded"
          description="Check your connection. Reload Poggle if the revision has changed."
        >
          <Button onClick={() => again((n) => n + 1)}>Try again</Button>
        </Empty>
      ) : data ? (
        <Reader
          data={data}
          position={safePosition(route.params)}
          go={({ tab, root }) => go('map', 'paths', { tab, root })}
          openCapability={(id) => go('map', id)}
        />
      ) : (
        <p role="status">Opening product map…</p>
      )}
    </div>
  )
}
