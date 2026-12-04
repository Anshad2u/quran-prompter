// Turn cues, sounds and the learning settings shared by Learn, Daily, Listen and Recite.
//
// Turn pill: one small state strip that says whose turn it is.
//   listen  headphones, soft blue glow, "Listen", the microphone is muted (the reciter plays)
//   turn    microphone with a gentle green pulse, "Your turn" (a soft two-note chime when it starts)
//   wait    grey, "Wait" (getting ready, checking a take)
//   pass / slip  a brief soft tone and a tint, then back to the state that follows
// Sounds are made with Web Audio (sine tones with a soft envelope), no files. "Sounds" (qp.sounds) turns the chime and
// the pass/slip tones on or off; "Beep on a mistake" (qp.beep) is its own switch. The chime finishes before the
// microphone opens, so the reader's take never hears it.

export type Pace = 'gentle' | 'standard' | 'fast'
export type Strictness = 'relaxed' | 'normal' | 'strict'
export interface PaceSpec {
  listens: number // reciter plays a step this many times
  single: number // clean takes in a row to pass a level of one ayah (or step)
  pair: number // … of a pair (previous ayah + this one)
  cum: number // … of the cumulative run from the first ayah
  hints: boolean // the first-letters level
  maxWords: number // a longer ayah is split at its waqf marks (Infinity: whole ayahs)
  joinMax: number // very short ayahs are joined while the step stays at most this many words
}
export const PACES: Record<Pace, PaceSpec> = {
  gentle: { listens: 5, single: 3, pair: 3, cum: 2, hints: true, maxWords: 6, joinMax: 6 },
  standard: { listens: 3, single: 2, pair: 2, cum: 1, hints: true, maxWords: 10, joinMax: 8 },
  fast: { listens: 1, single: 1, pair: 1, cum: 1, hints: false, maxWords: Infinity, joinMax: 8 },
}
export const PACE_NAME: Record<Pace, string> = { gentle: 'Gentle', standard: 'Standard', fast: 'Fast' }

const get = (k: string, d: string) => localStorage.getItem(k) ?? d
export const settings = {
  get pace(): Pace { const v = get('qp.pace', 'standard'); return v === 'gentle' || v === 'fast' ? v : 'standard' },
  set pace(v: Pace) { localStorage.setItem('qp.pace', v) },
  get strict(): Strictness { const v = get('qp.strict', 'normal'); return v === 'relaxed' || v === 'strict' ? v : 'normal' },
  set strict(v: Strictness) { localStorage.setItem('qp.strict', v) },
  get sounds() { return get('qp.sounds', '1') === '1' },
  set sounds(v: boolean) { localStorage.setItem('qp.sounds', v ? '1' : '0') },
  get beep() { return get('qp.beep', '1') === '1' },
  set beep(v: boolean) { localStorage.setItem('qp.beep', v ? '1' : '0') },
}

// ---------- sounds ----------
let ctx: AudioContext | null = null
const played: { kind: string; t: number }[] = [] // for tests
;(window as any).__cues = { played }
function ac() {
  const AC: typeof AudioContext = (window as any).AudioContext ?? (window as any).webkitAudioContext
  if (!AC) return null
  if (!ctx) ctx = new AC()
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  return ctx
}
/** Call inside a tap so later sounds may play (iOS). */
export function unlockSound() { ac() }
function tone(freqs: number[], gap: number, dur: number, vol: number) {
  const c = ac()
  if (!c) return
  const t0 = c.currentTime + 0.02
  freqs.forEach((f, i) => {
    const o = c.createOscillator(), g = c.createGain()
    o.type = 'sine'; o.frequency.value = f
    const s = t0 + i * gap
    g.gain.setValueAtTime(0, s)
    g.gain.linearRampToValueAtTime(vol, s + 0.015)
    g.gain.exponentialRampToValueAtTime(0.0001, s + dur)
    o.connect(g).connect(c.destination)
    o.start(s); o.stop(s + dur + 0.05)
  })
}
export type SoundKind = 'turn' | 'pass' | 'slip' | 'beep'
/** Plays a cue sound if its switch is on; resolves when it has finished (so the microphone opens after it). */
export function sound(kind: SoundKind): Promise<void> {
  const on = kind === 'beep' ? settings.beep : settings.sounds
  if (!on) return Promise.resolve()
  played.push({ kind, t: performance.now() })
  if (kind === 'turn') { tone([660, 880], 0.12, 0.35, 0.12); return wait(420) }
  if (kind === 'pass') { tone([784, 1047], 0.09, 0.3, 0.09); return wait(300) }
  if (kind === 'slip') { tone([392, 330], 0.14, 0.32, 0.08); return wait(320) }
  tone([520], 0, 0.18, 0.07) // beep: one short soft tone on a confirmed mistake
  return Promise.resolve()
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// ---------- the turn pill ----------
export type TurnState = 'off' | 'listen' | 'turn' | 'wait' | 'pass' | 'slip'
const ICONS: Record<string, string> = {
  listen: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg>',
  turn: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  wait: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg>',
  pass: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  slip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M7 12h10"/></svg>',
}
const LABEL: Record<TurnState, string> = { off: '', listen: 'Listen', turn: 'Your turn', wait: 'Wait', pass: 'Well done', slip: 'Try again' }
const SUB: Record<TurnState, string> = { off: '', listen: 'mic muted', turn: 'recite now', wait: '', pass: '', slip: '' }

export class TurnPill {
  readonly el: HTMLElement
  state: TurnState = 'off'
  private timer = 0
  constructor(extra = '') {
    this.el = document.createElement('div')
    this.el.className = `turn ${extra}`
    this.el.setAttribute('role', 'status')
    this.el.setAttribute('aria-live', 'polite')
    this.el.dataset.state = 'off'
    this.el.innerHTML = '<span class="turn-ic"></span><b class="turn-l"></b><small class="turn-s"></small>'
  }
  /** Show a state. 'turn' plays the chime (and resolves after it), 'pass'/'slip' their tone. */
  set(s: TurnState, label?: string, quiet = false): Promise<void> {
    clearTimeout(this.timer)
    this.state = s
    this.el.dataset.state = s
    this.el.querySelector('.turn-ic')!.innerHTML = ICONS[s] ?? ''
    this.el.querySelector('.turn-l')!.textContent = label ?? LABEL[s]
    this.el.querySelector('.turn-s')!.textContent = SUB[s]
    if (!quiet && (s === 'turn' || s === 'pass' || s === 'slip')) return sound(s)
    return Promise.resolve()
  }
}
