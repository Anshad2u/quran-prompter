// "Find my place": Tilawa (https://tilawa.dev, MIT code, CC BY 4.0 models) listens to a recitation from
// anywhere in the Quran and reports where the reader is. This module is loaded only when the reader first
// chooses Find my place, so its model (about 25 to 68 MB) never downloads otherwise.
// It is a separate engine from Quran Lab: a Find-my-place take runs Tilawa only, and nothing from either
// engine is passed to the other. Only Tilawa's `position` events are read; its mistake notes are not used.
import { createTilawa, prepareMicrophone } from '@tilawa/core/web'

type Tilawa = Awaited<ReturnType<typeof createTilawa>>
type TSession = ReturnType<Tilawa['startFreeRecitation']>
type Mic = Awaited<ReturnType<Tilawa['listen']>>

export interface Place { surah: number; ayah: number; word: number } // all 1-based, as Tilawa gives them
export type FindState = 'acquiring' | 'locked' | 'ambiguous' | 'lost'

let tilawa: Tilawa | null = null
let loading: Promise<Tilawa> | null = null

export function loadFinder(onProgress: (stage: string, fraction: number) => void): Promise<Tilawa> {
  if (tilawa) return Promise.resolve(tilawa)
  loading ??= createTilawa({ onProgress: (p) => onProgress(p.stage, p.fraction) })
    .then((t) => (tilawa = t))
    .catch((e) => { loading = null; throw e })
  return loading
}

export const finderLoaded = () => tilawa !== null

/** Call synchronously inside the tap (iOS needs the gesture); returns null when there is no microphone API. */
export function prepareMic(): ReturnType<typeof prepareMicrophone> | null {
  try { return prepareMicrophone() } catch { return null }
}

export class FindTake {
  private session: TSession
  private mic: Mic | null = null
  private off: () => void
  private t: Tilawa
  constructor(t: Tilawa, onPlace: (p: Place, state: FindState) => void, onState: (s: FindState) => void) {
    this.t = t
    this.session = t.startFreeRecitation()
    this.off = this.session.subscribe((e) => {
      if (e.type !== 'position') return
      onState(e.state)
      const best = e.observed[0]
      if (best && e.state === 'locked') onPlace(best.word, e.state)
    })
  }
  async start(prepared: ReturnType<typeof prepareMicrophone> | null) {
    this.mic = await this.t.listen(this.session, prepared ? { prepared } : undefined)
  }
  async stop() {
    try { await this.mic?.stop() } catch { /* already stopped */ }
    this.off()
    this.session.dispose()
  }
}

export function finderError(e: any): string {
  const reason = e?.reason as string | undefined
  if (reason === 'denied') return 'Microphone access was refused. Allow it in your browser settings, then tap Recite.'
  if (reason === 'unavailable') return 'No microphone was found on this device.'
  if (reason === 'insecure-context') return 'The microphone needs a secure (https) page.'
  if (e?.name === 'TilawaLoadError' || e?.name === 'ModelIntegrityError') return 'The Find my place model could not be downloaded. Check your connection and try again.'
  return (e?.message as string) || 'Find my place stopped. Try again.'
}
