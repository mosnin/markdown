// Server-only authentication for Poggle readbacks. The browser never sees
// the derived key. Key separation includes both tenant and purpose. A previous
// wrapping key may be retained briefly for rotation, as with verification keys.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { canonical, type Row } from './model'

export class ObservationKey {
  readonly #keys: Buffer[]
  constructor(org: string, roots?: string[]) {
    // Local engines without a host use an ephemeral key. The Cloudflare host
    // always supplies its protected configuration, even on a cold start.
    const inputs = roots ? roots.map((v) => Buffer.from(v, 'base64')) : [randomBytes(32)]
    if (!inputs.length || inputs.some((k) => k.byteLength !== 32)) throw Error('Missing service key.')
    this.#keys = inputs.map((root) =>
      Buffer.from(hkdfSync('sha256', root, Buffer.from(org), 'poggle/delivery/observation/v1', 32)),
    )
  }
  #mac(key: Buffer, project: string, record: Row) {
    const { seal, acknowledged, ...observation } = record
    return createHmac('sha256', key).update(canonical({ project, observation })).digest()
  }
  issue(project: string, observation: Row) {
    return this.#mac(this.#keys[0]!, project, observation).toString('hex')
  }
  verify(project: string, observation: Row) {
    if (typeof observation.seal !== 'string' || !/^[a-f0-9]{64}$/.test(observation.seal)) return false
    const bytes = Buffer.from(observation.seal, 'hex')
    return this.#keys.some((key) => timingSafeEqual(this.#mac(key, project, observation), bytes))
  }
}
