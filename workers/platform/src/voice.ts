import { header, rate, maxLength, seconds, transcriber, wav } from '../shared/voice'
import { Context } from './context'
import { check, Problem, type Principal, type Sql } from './model'
import type { Env } from './interfaces'
import { verb } from './http'

// No source bytes, content fingerprint or transcript goes in the ledger.
// An ambiguous response is never automatically retried or charged twice.
export function reserveVoice(
  db: Sql,
  actor: Principal,
  version: number,
  key: string,
  duration: number,
  now = Date.now(),
) {
  const c = new Context(db, actor, now, 'dictation')
  c.requireHuman()
  c.permit('work')
  check(actor.expires > now && actor.surface === 'ui', 401, 'reauthorize', 'Sign in again.')
  check(
    Number.isSafeInteger(duration) &&
      duration >= 1 &&
      duration <= seconds &&
      /^[a-zA-Z0-9_-]{20,96}$/.test(key),
    400,
    'invalid_recording',
    'Use a new recording.',
  )
  return db.transaction(() => {
    const policy = c.setting('policy')
    check(
      policy.version === version,
      409,
      'policy_changed',
      'The workspace policy changed. Review it before sending.',
    )
    check(c.policy.voiceMinutes, 403, 'voice_disabled', 'Dictation is off in workspace settings.')
    const old = c.one('SELECT 1 FROM voice_meter WHERE actor=? AND id=?', actor.actor, key)
    check(
      !old,
      409,
      'already_sent',
      'This recording was already sent. Check the draft before making another recording.',
    )
    const recent = c.must(
      'SELECT count(*) n FROM voice_meter WHERE actor=? AND created>?',
      actor.actor,
      now - 60000,
    ).n
    check(recent < 10, 429, 'voice_rate', 'Wait a minute before sending another recording.')
    const used = c.must('SELECT coalesce(sum(seconds),0) n FROM voice_meter WHERE day=?', c.day).n
    const remaining = c.policy.voiceMinutes * 60 - used - duration
    check(
      remaining >= 0,
      429,
      'voice_budget',
      'This recording exceeds the remaining workspace allowance. It resets at midnight UTC.',
    )
    c.query(
      'INSERT INTO voice_meter(actor,id,day,created,seconds) VALUES(?,?,?,?,?)',
      actor.actor,
      key,
      c.day,
      now,
      duration,
    )
    return { seconds: duration, remaining }
  })
}
export function voiceStatus(c: Context) {
  c.requireHuman()
  const usage = c.must(
    'SELECT count(*) entries,coalesce(sum(seconds),0) used FROM voice_meter WHERE day=?',
    c.day,
  )
  return {
    day: c.day,
    version: c.setting('policy').version,
    enabled: c.policy.voiceMinutes > 0,
    max: c.policy.voiceMinutes * 60,
    remaining: Math.max(0, c.policy.voiceMinutes * 60 - usage.used),
    ...usage,
  }
}
async function audio(r: Request) {
  check(r.headers.get('content-type') === 'audio/wav', 415, 'wav_required', 'Send mono PCM audio.')
  const valid = Number(r.headers.get('content-length') ?? 0) <= maxLength
  check(valid, 413, 'body_too_large', 'Record up to 30 seconds.')
  const reader = r.body?.getReader()
  check(reader, 400, 'missing_body', 'Record at least one second.')
  const data = new Uint8Array(maxLength)
  let n = 0
  while (true) {
    const next = await reader.read()
    if (next.done) break
    if (n + next.value.byteLength > maxLength) {
      await reader.cancel()
      throw new Problem(413, 'body_too_large', 'Record up to 30 seconds.')
    }
    data.set(next.value, n)
    n += next.value.byteLength
  }
  const size = n - header
  check(
    size >= rate * 2 && size % 2 === 0 && wav(size).every((b, i) => b === data[i]),
    400,
    'invalid_audio',
    'Record 1 to 30 seconds of mono 16 kHz audio.',
  )
  return { duration: Math.ceil(size / (rate * 2)), data: data.subarray(0, n) }
}
type ResponseData = { text?: unknown; transcription_info?: { duration_after_vad?: unknown } }
export interface SpeechService {
  run(
    name: string,
    input: { audio: string; task: 'transcribe'; vad_filter: boolean },
  ): Promise<ResponseData>
}
export async function transcribe(
  r: Request,
  env: Env,
  actor: Principal,
  space: ReturnType<Env['WORKSPACES']['getByName']>,
) {
  verb(r, 'POST')
  check(
    actor.browser && actor.kind === 'person' && actor.surface === 'ui',
    403,
    'human_required',
    'Open Poggle with Admetos to use dictation.',
  )
  check(
    r.headers.get('x-poggle-workspace') === actor.org && r.headers.get('x-poggle-consent') === 'transcribe',
    400,
    'consent_required',
    'Review this recording before sending.',
  )
  const key = r.headers.get('x-poggle-recording') || ''
  const version = Number(r.headers.get('x-poggle-policy') ?? -1)
  check(env.AI, 503, 'service_unavailable', 'Transcription is unavailable.')
  const { duration, data } = await audio(r)
  const receipt = await space.voice(actor, version, key, duration)
  if ('error' in receipt) throw new Problem(receipt.status, receipt.error.code, receipt.error.message)
  let result: ResponseData | undefined
  try {
    result = await env.AI.run(transcriber, {
      audio: Buffer.from(data).toString('base64'),
      task: 'transcribe',
      vad_filter: true,
    })
  } catch {
    throw new Problem(
      503,
      'transcription_failed',
      'Transcription could not be confirmed. The recording was counted against the daily allowance.',
    )
  }
  const text = typeof result?.text === 'string' ? result.text.trim() : ''
  check(
    text &&
      text.length <= 4000 &&
      !text.includes('\0') &&
      result?.transcription_info?.duration_after_vad !== 0,
    422,
    'voice_unclear',
    'No clear speech detected. Check the microphone and record again.',
  )
  return { text, ...receipt.data }
}
