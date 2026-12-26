import type { Prefs } from './types'
import type { Cue } from '../shared/cues'
declare const __CUES__: Record<string, string>
declare const __MEDIA__: boolean
export const media = __MEDIA__
export type { Cue } from '../shared/cues'
export const soundAvailable = Object.keys(__CUES__).length > 0
const cache = new Map<string, HTMLAudioElement>()
let current: HTMLAudioElement | undefined
let last = 0
export function sound(cue: Cue, p: Pick<Prefs, 'sounds' | 'volume'>, force = false) {
  const now = Date.now()
  if (!p.sounds || !p.volume || !__CUES__[cue] || (!force && now - last < 80)) return
  last = now
  let audio = cache.get(cue)
  if (!audio) {
    audio = new Audio(__CUES__[cue])
    cache.set(cue, audio)
  }
  if (current && !current.paused) current.pause()
  current = audio
  audio.currentTime = 0
  audio.volume = Math.min(1, p.volume / 100)
  void audio.play().catch(() => {})
}
