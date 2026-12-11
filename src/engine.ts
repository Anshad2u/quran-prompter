// The recitation engine: Tilawa (https://tilawa.dev, code MIT, models CC BY 4.0), on this device.
// This module is loaded at start-up (it is small), but the model itself (about 25 MB on phones, 68 MB
// elsewhere, picked by the SDK's own tier: "auto") downloads only on the first Recite, then comes from the
// browser's Cache API.
//
// One take = one Tilawa session:
// - Pick a passage: tilawa.startMemorization({ surah, fromAyah, toAyah }) for the reader's place to the end of the surah.
// - Find my place:  tilawa.startFreeRecitation().
// Both send `position` events (where the reader is) and `checker` events (possible mistakes). The app shows only
// what the SDK's own states say may be shown: `confirmed`, and a `suspected` omission flagged `due` (a word still
// owed), which it takes down again when the same id ends `resolved` or `uncertain`.
import { createTilawa, prepareMicrophone } from '@tilawa/core/web'
import type { CheckerEvent, MemorizationPassage, PositionEvent, WordRef } from '@tilawa/core'
import type { OpenMic } from './mic.ts'

export type Tilawa = Awaited<ReturnType<typeof createTilawa>>
type TSession = ReturnType<Tilawa['startFreeRecitation']>
type Mic = Awaited<ReturnType<Tilawa['listen']>>
export type Prepared = ReturnType<typeof prepareMicrophone>
export type { CheckerEvent, MemorizationPassage, PositionEvent, WordRef }
export type TakeState = 'acquiring' | 'locked' | 'ambiguous' | 'lost'

let tilawa: Tilawa | null = null
let loading: Promise<Tilawa> | null = null

export function loadEngine(onProgress: (stage: string, fraction: number, fromCache: boolean) => void): Promise<Tilawa> {
  if (tilawa) return Promise.resolve(tilawa)
  // telemetry: false: Tilawa 2.3 sends anonymous usage counts to tilawa.dev unless an app turns it off; this app keeps
  // its promise that Tilawa makes no network request beyond the model download (public/privacy.html)
  loading ??= createTilawa({ telemetry: false, onProgress: (p) => onProgress(p.stage, p.fraction, p.fromCache) })
    .then((t) => (tilawa = t))
    .catch((e) => { loading = null; throw e })
  return loading
}

export const engineLoaded = () => tilawa !== null
/** The engine when it is already loaded (no download is started). */
export const loadedEngine = () => tilawa

/** Call synchronously inside the tap (iOS needs the gesture); null when there is no microphone API. */
export function prepareMic(): Prepared | null {
  try { return prepareMicrophone() } catch { return null }
}

export interface TakeHandlers {
  /** The reader's word (1-based, as Tilawa gives it) while the tracker is locked. */
  place(w: WordRef, e: PositionEvent): void
  state(s: TakeState): void
  checker(e: CheckerEvent): void
  /** Words shown earlier that should go dark again (the reader started elsewhere in a declared passage). */
  withdrawn(ws: WordRef[]): void
}

export class Take {
  readonly passage: MemorizationPassage | null
  private session: TSession
  private mic: Mic | null = null
  private off: () => void
  private t: Tilawa
  private stopped: Promise<void> | null = null
  constructor(t: Tilawa, passage: MemorizationPassage | null, h: TakeHandlers) {
    this.t = t
    this.passage = passage
    this.session = passage ? t.startMemorization(passage) : t.startFreeRecitation()
    this.off = this.session.subscribe((e) => {
      if (e.type === 'checker') { h.checker(e); return }
      if (e.type !== 'position') return
      h.state(e.state)
      if (e.withdrawn?.length) h.withdrawn(e.withdrawn)
      const best = e.observed[0]
      if (best && e.state === 'locked') h.place(best.word, e)
    })
  }
  async start(prepared: Prepared | null) {
    this.mic = await this.t.listen(this.session, prepared ? { prepared } : undefined)
  }
  private pushed: OpenMic | null = null
  /** The app's own open microphone (src/mic.ts) feeds this session (used while the Tajweed check is on, so the same
   * samples also reach Quran Lab's SDK through `tee`). The microphone is the caller's: stop() only detaches it. */
  startPushed(mic: OpenMic, tee?: (pcm: Float32Array, rate: number) => void) {
    this.pushed = mic
    mic.target = (pcm, rate) => { void this.session.pushAudio(pcm, rate).catch(() => {}); tee?.(pcm, rate) }
  }
  /** Stops the microphone and ends the session; the last open mistakes are decided (and delivered) before it resolves. */
  stop(): Promise<void> {
    this.stopped ??= (async () => {
      try {
        if (this.pushed) { this.pushed.target = null; await this.session.end() }
        else if (this.mic) await this.mic.stop()
        else await this.session.end()
      } catch { /* already ended */ }
      this.off()
      this.session.dispose()
    })()
    return this.stopped
  }
}

export function engineError(e: any): string {
  const reason = e?.reason as string | undefined
  if (reason === 'denied') return 'Microphone access was refused. Allow it in your browser settings, then tap Recite.'
  if (reason === 'unavailable') return 'No microphone was found on this device.'
  if (reason === 'insecure-context') return 'The microphone needs a secure (https) page.'
  if (e?.name === 'TilawaLoadError' || e?.name === 'ModelIntegrityError') return 'The recitation model could not be downloaded. Check your connection and tap Recite again.'
  if (e?.name === 'ModelBudgetError') return 'There is not enough storage on this device for the recitation model.'
  return (e?.message as string) || 'Listening stopped. Tap Recite to try again.'
}
