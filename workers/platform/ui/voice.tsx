import { useEffect, useRef, useState, type RefObject } from 'react'
import { Mic, Square } from 'lucide-react'
import { api, useApp } from './use'
import { Button, Field } from './parts'
import { ClientError, explain } from './client'
import { encodeAudio, rate, seconds } from '../shared/voice'

type Phase =
  'off' | 'ready' | 'request' | 'recording' | 'encoding' | 'review' | 'sending' | 'transcript' | 'failed'
type Clip = { url: string; blob: Blob; key: string; length: number }
type Props = { field: RefObject<HTMLTextAreaElement | null>; lock: (on: boolean) => void }

async function mono(blob: Blob) {
  const ctx = new OfflineAudioContext(1, rate * seconds, rate)
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
  if (decoded.length < rate) throw Error('Record at least one second and try again.')
  const samples = new Float32Array(Math.min(rate * seconds, decoded.length))
  for (let j = 0; j < decoded.numberOfChannels; j++) {
    const channel = decoded.getChannelData(j)
    for (let i = 0; i < samples.length; i++)
      samples[i] = samples[i]! + channel[i]! / decoded.numberOfChannels
  }
  const encoded = encodeAudio(samples)
  const result = new Blob([encoded], { type: 'audio/wav' })
  return {
    url: URL.createObjectURL(result),
    blob: result,
    key: crypto.randomUUID(),
    length: Math.ceil(samples.length / rate),
  }
}

const stop = (stream?: MediaStream) => stream?.getTracks().forEach((track) => track.stop())
export function Dictation({ field, lock }: Props) {
  const { ws } = useApp()
  const panel = useRef<HTMLDivElement>(null)
  const [phase, set] = useState<Phase>('off')
  const [elapsed, tick] = useState(0),
    [clip, recorded] = useState<Clip>()
  const [text, edit] = useState(''),
    [error, fail] = useState('')
  const scope = useRef(0),
    stream = useRef<MediaStream | undefined>(undefined)
  const recorder = useRef<MediaRecorder | undefined>(undefined)
  const held = useRef<Clip | undefined>(undefined),
    upload = useRef<AbortController | undefined>(undefined)
  const release = () => {
    if (held.current) URL.revokeObjectURL(held.current.url)
    held.current = undefined
  }
  const cancel = () => {
    scope.current++
    upload.current?.abort()
    upload.current = undefined
    if (recorder.current?.state === 'recording') recorder.current.stop()
    stop(stream.current)
    release()
    lock(false)
  }
  useEffect(() => {
    lock(false)
    const interrupt = () => {
      if (document.hidden && recorder.current?.state === 'recording') recorder.current.stop()
    }
    document.addEventListener('visibilitychange', interrupt)
    return () => {
      document.removeEventListener('visibilitychange', interrupt)
      cancel()
    }
  }, [])
  useEffect(() => {
    if (phase !== 'recording') return
    const start = performance.now()
    const timer = setInterval(() => tick(Math.floor((performance.now() - start) / 1000)), 250)
    const hardStop = setTimeout(() => {
      if (recorder.current?.state === 'recording') recorder.current.stop()
    }, seconds * 1000)
    return () => {
      clearInterval(timer)
      clearTimeout(hardStop)
    }
  }, [phase])
  useEffect(() => {
    if (phase !== 'off') panel.current?.scrollIntoView({ block: 'nearest' })
  }, [phase])
  const clear = () => {
    cancel()
    set('off')
    edit('')
    fail('')
    tick(0)
    recorded(undefined)
  }
  const start = async () => {
    const id = ++scope.current
    lock(true)
    fail('')
    tick(0)
    set('request')
    try {
      const source = await navigator.mediaDevices.getUserMedia({ video: false, audio: { channelCount: 1 } })
      if (scope.current !== id || document.hidden) {
        stop(source)
        if (scope.current === id) clear()
        return
      }
      stream.current = source
      const r = new MediaRecorder(source)
      recorder.current = r
      const chunks: Blob[] = []
      r.ondataavailable = (e) => {
        if (e.data.size && scope.current === id) chunks.push(e.data)
      }
      r.onstop = async () => {
        stop(source)
        if (scope.current !== id) return
        set('encoding')
        try {
          const result = await mono(new Blob(chunks, { type: r.mimeType }))
          if (scope.current !== id) {
            URL.revokeObjectURL(result.url)
            return
          }
          held.current = result
          recorded(result)
          set('review')
        } catch (e) {
          if (scope.current === id) {
            set('failed')
            fail(explain(e))
          }
        }
      }
      r.onerror = () => {
        if (scope.current !== id) return
        scope.current++
        stop(source)
        set('failed')
        fail('Could not finish this recording. Check the microphone and try again.')
      }
      r.start()
      set('recording')
    } catch {
      if (scope.current !== id) return
      stop(stream.current)
      set('failed')
      fail('Microphone unavailable. Check the browser permission or type the note.')
    }
  }
  const send = async () => {
    if (!clip || phase !== 'review' || upload.current) return
    const id = scope.current
    const control = new AbortController()
    upload.current = control
    try {
      set('sending')
      const result = await api.dictate(
        clip.blob,
        clip.key,
        ws.policyVersion,
        AbortSignal.any([control.signal, AbortSignal.timeout(45000)]),
      )
      if (scope.current === id) {
        edit(result)
        set('transcript')
      }
    } catch (e) {
      if (scope.current === id) {
        fail(
          e instanceof ClientError
            ? explain(e)
            : 'Delivery could not be confirmed. This recording may have counted against the daily limit.',
        )
        set('failed')
      }
    } finally {
      if (upload.current === control) upload.current = undefined
    }
  }
  const insert = () => {
    const element = field.current
    if (!element || !text.trim()) return
    const end = element.selectionEnd
    const before = element.value.slice(0, end),
      after = element.value.slice(end)
    const value =
      (before && !/\s$/.test(before) ? ' ' : '') + text.trim() + (after && !/^\s/.test(after) ? ' ' : '')
    if (element.value.length + value.length > element.maxLength) {
      fail('Shorten the transcript to fit this note.')
      return
    }
    element.setRangeText(value, end, end, 'end')
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.focus()
    clear()
  }
  if (
    typeof MediaRecorder === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia ||
    typeof OfflineAudioContext === 'undefined'
  )
    return null
  return (
    <div className="full voice" ref={panel}>
      {phase === 'off' ? (
        <Button
          small
          icon={Mic}
          onClick={() => {
            lock(true)
            set('ready')
          }}
        >
          Dictate
        </Button>
      ) : (
        <div className="voice-panel">
          {phase === 'ready' && (
            <p>
              Record up to 30 seconds on this device. After listening, you can send the clip to Cloudflare
              Workers AI. Avoid private information and other voices.
            </p>
          )}
          {phase === 'request' && <p role="status">Waiting for microphone permission…</p>}
          {phase === 'encoding' && <p role="status">Preparing audio on this device…</p>}
          {phase === 'recording' && (
            <div className="flex">
              <Mic size={15} />
              <span>Recording · {Math.min(30, elapsed)} / 30s</span>
            </div>
          )}
          {clip && <audio aria-label="Review recording" src={clip.url} controls preload="metadata" />}
          {phase === 'review' && (
            <p>
              Sending to Cloudflare uses {clip?.length} seconds of workspace time, rounded up. Poggle does
              not store recordings.
            </p>
          )}
          {phase === 'sending' && <p role="status">Transcribing…</p>}
          {phase === 'transcript' && (
            <Field
              wide
              label="Review transcript"
              hint="Edit any mistakes. Insert adds this text after the cursor without saving."
            >
              <textarea
                aria-label="Review transcript"
                rows={3}
                value={text}
                maxLength={4000}
                onChange={(e) => edit(e.target.value)}
              />
            </Field>
          )}
          {error && (
            <p className="danger-text" role="alert">
              {error}
            </p>
          )}
          <div className="flex wrap">
            {phase === 'ready' && (
              <Button small icon={Mic} onClick={start}>
                Start recording
              </Button>
            )}
            {phase === 'recording' && (
              <Button
                small
                icon={Square}
                onClick={() => {
                  if (recorder.current?.state === 'recording') recorder.current.stop()
                }}
              >
                Stop recording
              </Button>
            )}
            {phase === 'review' && (
              <Button small variant="primary" onClick={send}>
                Send to transcribe
              </Button>
            )}
            {phase === 'transcript' && (
              <Button small variant="primary" disabled={!text.trim()} onClick={insert}>
                Insert text
              </Button>
            )}
            <Button small onClick={clear}>
              {phase === 'ready' || phase === 'request' ? 'Cancel dictation' : 'Discard recording'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
