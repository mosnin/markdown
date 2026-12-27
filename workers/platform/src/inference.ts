// Keep provider interfaces independent from the HTTP routes and jobs.
export type ResponseData = { text?: unknown; transcription_info?: { duration_after_vad?: unknown } }
export interface SpeechService {
  run(
    name: string,
    input: { audio: string; task: 'transcribe'; vad_filter: boolean },
  ): Promise<ResponseData>
}
export interface EmbeddingService {
  run(model: string, input: { text: string[] }): Promise<unknown>
}

export interface ReadingService {
  run(
    model: typeof import('../shared/reading').readerModel,
    input: ReturnType<typeof import('../shared/reading').readerRequest>,
  ): Promise<unknown>
}
