// One deliberately narrow wire format. Duration and billing are derived from
// the exact samples sent, independently of any browser-reported metadata.
export const rate = 16000
export const seconds = 30
export const header = 44
export const maxLength = header + rate * seconds * 2
export const transcriber = '@cf/openai/whisper-large-v3-turbo'

export function wav(bytes: number) {
  const out = new Uint8Array(header)
  const view = new DataView(out.buffer)
  const put = (i: number, s: string) => out.set(new TextEncoder().encode(s), i)
  put(0, 'RIFF')
  view.setUint32(4, bytes + 36, true)
  put(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  put(36, 'data')
  view.setUint32(40, bytes, true)
  return out
}
export function encodeAudio(samples: Float32Array) {
  const length = Math.min(samples.length, rate * seconds)
  const out = new Uint8Array(header + 2 * length)
  out.set(wav(2 * length))
  const view = new DataView(out.buffer)
  for (let i = 0; i < length; i++) {
    const n = Math.max(-1, Math.min(1, samples[i]!))
    view.setInt16(header + 2 * i, Math.round(n * (n < 0 ? 32768 : 32767)), true)
  }
  return out
}
