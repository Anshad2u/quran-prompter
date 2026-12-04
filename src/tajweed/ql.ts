// Tajweed check: Quran Lab's TajweedFormer SDK (web, @quran-lab/tajweedformer 4.x), on the learner's device.
//
// What the SDK is: it hears and reports what it heard. It runs the model in Quran Lab's frame on this page, in the
// learner's browser; no audio goes to a server for recognition. A recording leaves the device only if the learner
// says yes on the SDK's own sharing sheet. Its anonymous daily counts and durations (never audio, text, names or
// device identifiers) are always on.
//
// What this app adds: the documented feedback engine (./engine.ts, proven by Quran Lab's engine vectors in
// tests/engine.test.ts) on the whole of each ayah after it ends, at the `strict` set, validated checks only.
//
// Combined use (owner's decision, 2026-12-04, Quran Lab's approval as stated by the owner): Tilawa follows the place
// and gives the word marks (coral); this module gives the tajweed feedback (purple) on the same recitation. The two
// are never merged: no Tilawa output goes into the engine, and no engine output changes a Tilawa mark, a Learn
// pass or a Daily grade. Tilawa's place is used only to know which ayah a stretch of audio was (following the place
// is not a judgement), so the engine gets the right expected units.
import { TajweedClient } from '@quran-lab/tajweedformer'
import type { EngineResult } from './engine.ts'

type Client = Awaited<ReturnType<typeof TajweedClient.create>>
type Model = Awaited<ReturnType<Client['model']>>

const KEY = import.meta.env.VITE_QURANLAB_KEY as string | undefined
const HEADS = ['log_probs', 'inter1_log_probs', 'timing_log_probs', 'attr_qalqalah', 'gem']
const SET = 'strict'
export const APP_VERSION = '1.9.0'

let client: Client | null = null
let model: Model | null = null
let creating: Promise<Client> | null = null
let opening: Promise<Model> | null = null
let ctxName: string | null = null

export const available = () => !!KEY
export const isReady = () => !!model
export const currentModel = () => model
export const currentClient = () => client

export interface LoadInfo { stage: 'download' | 'open'; done: number; total: number }

async function getClient() {
  if (client) return client
  if (!KEY) throw Object.assign(new Error('Tajweed check is not set up in this build.'), { code: 'invalid_key' })
  creating ??= TajweedClient.create({ key: KEY, appVersion: APP_VERSION }).then((c) => (client = c)).catch((e) => { creating = null; throw e })
  return creating
}

/** Downloads the model (once, about 55 MB) and opens it. Timings go to `stats`. */
export const mismatches: string[] = []
/** marks not shown because the reader stopped on that word inside the ayah (for tests) */
export const stoppedHidden: string[] = []
let lastTap: { log: string[] } | null = null
export const tapLog = () => lastTap?.log ?? []
export const stats = { createMs: 0, prefetchMs: 0, openMs: 0, bytes: 0, fromCache: false, engineMs: [] as number[], latencyMs: [] as number[], checked: 0, notChecked: 0 }
export function loadModel(onProgress?: (p: LoadInfo) => void): Promise<Model> {
  if (model) return Promise.resolve(model)
  opening ??= (async () => {
    const t0 = performance.now()
    const c = await getClient()
    stats.createMs = performance.now() - t0
    const t1 = performance.now()
    const pre = await c.prefetch({ onProgress: (p) => onProgress?.({ stage: 'download', done: p.bytesDone, total: p.bytesTotal }) })
    stats.prefetchMs = performance.now() - t1
    stats.bytes = pre.bytesTotal
    onProgress?.({ stage: 'open', done: pre.bytesTotal, total: pre.bytesTotal })
    const t2 = performance.now()
    const m = await c.model()
    stats.openMs = performance.now() - t2
    try { ctxName = (await c.diagnose()).context } catch { ctxName = null }
    model = m
    return m
  })().catch((e) => { opening = null; throw e })
  return opening
}

export function friendlyError(e: any): string {
  const code = e?.code as string | undefined
  if (code === 'needs_connection') return 'Tajweed check needs the internet the first time. Connect to the internet and try again.'
  if (code === 'download_failed') return 'The tajweed model could not be downloaded. Try again later.'
  if (code === 'storage_full') return 'There is not enough storage on this device for the tajweed model.'
  if (code === 'runtime_unsupported') return 'This browser cannot run the tajweed check.'
  if (code === 'server_rejected' || code === 'invalid_key' || code === 'sdk_too_old') return 'Tajweed check is not available right now. Try again later.'
  return (e?.message as string) || 'Tajweed check could not start. Try again later.'
}

// ---------- the engine, in a worker ----------
let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, (v: { ok: boolean; r?: EngineResult; error?: string; ms: number }) => void>()
function engineWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e) => { const f = waiting.get(e.data.id); waiting.delete(e.data.id); f?.(e.data) }
  return worker
}

// ---------- what the screen shows ----------
export interface TajweedMark {
  surah: number; ayah: number
  /** 1-based word of the ayah, as Quran.com counts them */
  word: number
  /** a site class, or 'word' for the per-word readout */
  cls: string
  heard: string
  expected: string
  /** other flagged sites on the same word (not shown separately) */
  more?: number
  /** the shown site's fused value (internal, to pick the strongest site of a word) */
  fused?: number
}
export interface AyahCheck { surah: number; ayah: number; marks: TajweedMark[]; ms: number }

export const CLASS_TEXT: Record<string, string> = {
  vowel_sub: 'a different vowel', vowel_del: 'a vowel left out', vowel_ins: 'an added vowel',
  short_to_long: 'a short vowel heard long', long_to_short: 'a long vowel heard short',
  cons_sub: 'a different letter', cons_del: 'a letter left out', word: 'a different sound in this word',
}
const HARAKA: Record<string, string> = { a: '\u064E', i: '\u0650', u: '\u064F', aa: '\u064E\u0627', ii: '\u0650\u064A', uu: '\u064F\u0648' }
function spell(m: Model, ids: number[]) {
  let s = ''
  for (const id of ids) {
    const n = m.tokens.name(id) ?? '?'
    s += HARAKA[n] ?? (/^[\u0600-\u06FF]+$/.test(n) ? n : id === 30 ? '\u0646' : n)
  }
  return s
}

// ---------- one stretch of recitation, cut into ayahs ----------
type Ref = { surah: number; ayah: number; word: number }
export interface TapOptions {
  /** words in an ayah (Quran.com's count) */
  wordCount(surah: number, ayah: number): number | undefined
  /** where the take begins, when the app knows it (a passage or a Learn target) */
  startsAt?: Ref | null
  onAyah?(c: AyahCheck): void
}
const SPEECH_DB = -45 // a 20 ms frame above this level counts as speech, until the take's own level is known:
// then the threshold is 10 dB under the median level of its sounding frames, between -45 and -30 dBFS
const speechThr = (median: number | null) => (median === null ? SPEECH_DB : Math.min(-30, Math.max(-45, median - 10)))
function medianOf(xs: number[]) { if (xs.length < 25) return null; const s = xs.slice().sort((a, b) => a - b); return s[s.length >> 1] }
const PAUSE_MS = 300 // quiet at least this long is a pause
const SETTLE_MS = 600 // and once the pause after it has lasted this long (late events of the ayah are in)
const GIVE_UP_MS = 8000 // no pause this long after the last word: the ayah ran on into the next
const LEAD_MS = 150, TAIL_MS = 250 // quiet kept before and after the ayah's audio
interface Ev { t: number; w: Ref; basmala: boolean; fromStart: boolean }
interface Pause { a: number; b: number } // ms on the tap's audio clock

/**
 * Gets the same microphone samples Tilawa gets, and Tilawa's followed place with its session clock. The samples are
 * kept with their own clock; pauses are found in them. Once Tilawa's place shows that an ayah was recited from its
 * first word to its last, the audio of exactly that ayah (from the pause before it to the pause after it) goes into
 * one SDK take and, after it ends, through the engine. An ayah joined to the next without a pause, recited only in
 * part, or begun with the basmala is not checked (the engine reads one ayah from its start to its stop).
 * Tilawa's events are used only for where the reader is, never as a judgement.
 */
export class TajweedTap {
  private o: TapOptions
  private rate = 0
  private chunks: Float32Array[] = []
  private chunkAt: number[] = [] // sample index of each chunk's first sample
  private total = 0 // samples received
  private quietSince = -1 // ms where the current quiet run began, -1 while speech
  private spoke = false
  private pauses: Pause[] = [{ a: 0, b: 0 }]
  private frameAcc = 0
  private frameSum = 0
  private levels: number[] = []
  private thr = SPEECH_DB
  private offsetMs = 0
  private evs: Ev[] = []
  private done = new Set<string>()
  private lastEnd: { surah: number; ayah: number; pause: Pause } | null = null
  private timer = 0
  private pending: Promise<void>[] = []
  private ended = false
  readonly checks: AyahCheck[] = []
  unchecked = 0
  /** why each ayah was cut or left unchecked (numbers only: ms on the audio clock), for tests and support */
  readonly log: string[] = []
  constructor(o: TapOptions) {
    this.o = o
    lastTap = this
    this.timer = window.setInterval(() => this.process(false), 500)
  }
  private ms(samples: number) { return this.rate ? (samples / this.rate) * 1000 : 0 }
  private now() { return this.ms(this.total) }
  push(pcm: Float32Array, rate: number) {
    if (this.ended || !model) return
    if (!this.rate) this.rate = rate
    this.chunks.push(pcm.slice(0)); this.chunkAt.push(this.total)
    const fl = Math.round(rate * 0.02)
    for (let i = 0; i < pcm.length; i++) {
      this.frameSum += pcm[i] * pcm[i]
      if (++this.frameAcc < fl) continue
      const db = 10 * Math.log10(this.frameSum / fl + 1e-12)
      const t = this.ms(this.total + i)
      this.frameAcc = 0; this.frameSum = 0
      if (db > -70) { this.levels.push(db); if (this.levels.length > 1500) this.levels.splice(0, 500); if (this.levels.length % 50 === 0) this.thr = speechThr(medianOf(this.levels)) }
      if (db > this.thr) {
        if (this.quietSince >= 0 && t - this.quietSince >= PAUSE_MS) this.pauses.push({ a: this.quietSince, b: t })
        else if (this.quietSince >= 0 && !this.spoke) this.pauses[0].b = t
        this.quietSince = -1; this.spoke = true
      } else if (this.quietSince < 0) this.quietSince = t
      if (!this.spoke) this.pauses[0].b = t
    }
    this.total += pcm.length
  }
  /** A new Tilawa session starts receiving the samples from now on (its clock starts at 0 here). */
  sessionStarted() { this.offsetMs = this.now() }
  /** Tilawa's locked place, with its session-clock time. */
  place(w: Ref, timeMs: number, spanStart?: Ref | null, basmala = false) {
    if (this.ended) return
    const fromStart = !!spanStart && spanStart.surah === w.surah && spanStart.ayah === w.ayah && spanStart.word === 1
    this.evs.push({ t: this.offsetMs + timeMs, w: { ...w }, basmala, fromStart })
  }
  /** Pauses so far, the open quiet run included when it is long enough. */
  private allPauses(): Pause[] {
    const ps = this.pauses.slice()
    const n = this.now()
    if (this.quietSince >= 0 && n - this.quietSince >= PAUSE_MS) ps.push({ a: this.quietSince, b: n })
    return ps
  }
  private process(final: boolean) {
    if (!this.evs.length || !this.rate) return
    const keys: string[] = []
    const by = new Map<string, Ev[]>()
    for (const e of this.evs) {
      const k = `${e.w.surah}:${e.w.ayah}`
      if (!by.has(k)) { by.set(k, []); keys.push(k) }
      by.get(k)!.push(e)
    }
    const ps = this.allPauses()
    for (const k of keys) {
      if (this.done.has(k)) continue
      const es = by.get(k)!
      const { surah, ayah } = es[0].w
      const n = this.o.wordCount(surah, ayah)
      const lastEv = n ? es.find((e) => e.w.word >= n) : undefined
      if (!lastEv) { if (final) { this.done.add(k); this.skip(surah, ayah, false) } continue }
      // the pause after the ayah: the one the last word's event falls in, else the first one after it (Tilawa often
      // names the last word while it is still being said, so this waits for the pause itself)
      const end = ps.find((p) => p.b > lastEv.t - 50 && p.a >= Math.min(...es.map((e) => e.t)) - 400) ?? null
      if (!final && !end && this.now() - lastEv.t < GIVE_UP_MS) continue
      if (!final && end && this.now() - end.a < SETTLE_MS && this.now() - lastEv.t < SETTLE_MS) continue
      this.done.add(k)
      // the pause before it: where the previous ayah ended, else the last pause before this ayah's first event
      const firstT = Math.min(...es.map((e) => e.t))
      const prevOk = !!this.lastEnd && this.lastEnd.surah === surah && this.lastEnd.ayah === ayah - 1
      const before = prevOk ? this.lastEnd!.pause : [...ps].reverse().find((p) => p.b <= firstT - 100) ?? null
      if (end) this.lastEnd = { surah, ayah, pause: end }
      const st = this.o.startsAt
      const startOk = prevOk || es.some((e) => e.fromStart) || (!!st && st.surah === surah && st.ayah === ayah && st.word === 1 && !this.checks.length && this.unchecked === 0)
      const basmala = es.some((e) => e.basmala)
      const a = before ? Math.max(0, before.b - LEAD_MS) : 0
      const b = end ? Math.min(this.now(), end.a + TAIL_MS) : final ? this.now() : -1
      // joined: another ayah's place inside this one's audio
      const joined = this.evs.some((e) => (e.w.surah !== surah || e.w.ayah !== ayah) && e.t > a + 400 && e.t < (end ? end.a : b) - 50 && (e.w.ayah > ayah || e.w.surah !== surah))
      const why = !startOk ? 'start not known' : basmala ? 'basmala' : joined ? 'joined' : b < 0 || (!end && !final) ? 'no pause after' : ''
      this.log.push(`${k} words ${Math.min(...es.map((e) => e.w.word))}-${n} ev ${Math.round(firstT)}..${Math.round(lastEv.t)} audio ${Math.round(a)}..${Math.round(b)} ${why || 'cut'} (pauses ${ps.length}, prevOk ${prevOk})`)
      if (why) { this.skip(surah, ayah, true); continue }
      this.cut(surah, ayah, n!, a, b)
    }
    // drop audio no longer needed (before the pause that ended the last cut ayah)
    if (this.lastEnd) this.trim(this.lastEnd.pause.a - 2000)
  }
  private skip(surah: number, ayah: number, reached: boolean) {
    if (reached) { this.unchecked++; stats.notChecked++ }
    void surah; void ayah
  }
  private trim(ms: number) {
    const s = (ms / 1000) * this.rate
    while (this.chunks.length > 1 && this.chunkAt[1] <= s) { this.chunks.shift(); this.chunkAt.shift() }
  }
  private slice(aMs: number, bMs: number): Float32Array {
    const a = Math.floor((aMs / 1000) * this.rate), b = Math.floor((bMs / 1000) * this.rate)
    const out = new Float32Array(Math.max(0, b - a))
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i], c0 = this.chunkAt[i]
      const lo = Math.max(a, c0), hi = Math.min(b, c0 + c.length)
      if (hi > lo) out.set(c.subarray(lo - c0, hi - c0), lo - a)
    }
    return out
  }
  private cut(surah: number, ayah: number, words: number, aMs: number, bMs: number) {
    const pcm = this.slice(aMs, bMs)
    const tEnd = performance.now()
    const job = (async () => {
      const m = model
      if (!m || pcm.length < this.rate * 0.5) { this.unchecked++; return }
      const session = m.session({ sampleRate: this.rate, heads: HEADS, ...(ctxName ? { context: ctxName } : {}) })
      const step = Math.round(this.rate * 0.32)
      for (let i = 0; i < pcm.length; i += step) session.push(pcm.subarray(i, Math.min(pcm.length, i + step)))
      let heads: any
      try { heads = await session.finish() } catch { this.unchecked++; return }
      const c = await check(heads, surah, ayah, words, pausesOf(pcm, this.rate))
      if (!c) { stats.notChecked++; this.unchecked++; try { session.reportRecited(surah, ayah, ayah) } catch { /* */ } return }
      stats.latencyMs.push(performance.now() - tEnd)
      stats.checked++
      ;(c as any).audioMs = Math.round(bMs - aMs)
      this.checks.push(c)
      const outcome = c.marks.length ? { correct: false as const, mistakes: c.marks.length, rules: [...new Set(c.marks.map((x) => x.cls))] } : { correct: true as const }
      try { session.reportRecited(surah, ayah, ayah, { outcome }) } catch { /* reported */ }
      this.o.onAyah?.(c)
    })()
    this.pending.push(job)
  }
  /** The take ended (Tilawa's last events are in): every ayah left is decided, and every check finishes. */
  async end(): Promise<AyahCheck[]> {
    if (!this.ended) {
      clearInterval(this.timer)
      this.process(true)
      this.ended = true
    }
    // a check started inside process() may add more pending jobs; wait for all of them
    for (let i = 0; i < this.pending.length; i++) await this.pending[i]
    this.chunks = []; this.chunkAt = []
    return this.checks
  }
  cancel() {
    this.ended = true
    clearInterval(this.timer)
    this.chunks = []; this.chunkAt = []
  }
}

/** Pauses in a stretch of samples, in ms from its start, at the stretch's own speech level (see speechThr). */
export function pausesOf(pcm: Float32Array, rate: number, minMs = 250): Pause[] {
  const fl = Math.round(rate * 0.02), dbs: number[] = []
  for (let f = 0; f * fl + fl <= pcm.length; f++) {
    let sum = 0
    for (let i = f * fl; i < f * fl + fl; i++) sum += pcm[i] * pcm[i]
    dbs.push(10 * Math.log10(sum / fl + 1e-12))
  }
  const thr = speechThr(medianOf(dbs.filter((d) => d > -70)))
  const out: Pause[] = []
  let q = -1
  dbs.forEach((db, f) => {
    const t = f * 20
    if (db > thr) { if (q >= 0 && t - q >= minMs) out.push({ a: q, b: t }); q = -1 } else if (q < 0) q = t
  })
  return out
}

/** The engine on one whole ayah. Null when the model has no calibration or no reference (then nothing is judged). */
async function check(heads: any, surah: number, ayah: number, words: number, pauses: Pause[] = []): Promise<AyahCheck | null> {
  const m = model
  if (!m || !m.calibration || !m.reference) return null
  const ref = await m.reference.units(surah, ayah)
  // the marks are placed on Quran.com's words: an ayah whose word count differs is left unchecked
  if (ref.wordCount !== words) { mismatches.push(`${surah}:${ayah} ${ref.wordCount}/${words}`); return null }
  const h: Record<string, any> = {}
  for (const n of HEADS) {
    const x = heads.get(n)
    if (x) h[n] = { frames: x.frames, classes: x.classes, values: x.values }
  }
  if (!h.log_probs || !h.inter1_log_probs) return null
  const context = ctxName ?? m.defaultContext
  const names: (string | null)[] = []
  for (let k = 0; k < m.tokens.count; k++) names.push(m.tokens.name(k))
  const id = ++seq
  const w = engineWorker()
  const res = await new Promise<{ ok: boolean; r?: EngineResult; error?: string; ms: number }>((resolve) => {
    waiting.set(id, resolve)
    w.postMessage({ id, heads: h, names, input: { units: ref.units, words: ref.words }, opts: { calibration: m.calibration!.json, context, set: SET, wordSet: SET, optIn: [], words: true } })
  })
  if (!res.ok || !res.r) return null
  stats.engineMs.push(res.ms)
  const r = res.r
  const marks: TajweedMark[] = []
  const byWord = new Set<number>()
  // A word the reader stopped on inside the ayah (a pause right after it, as at a waqf sign) is read with its stop,
  // so its ending changes (a correct reading, not a mistake): no mark is shown on it, as for the last word of an ayah
  // joined to the next (engine.md, Limits). This only hides marks; it never adds one.
  const stopped = new Set<number>()
  if (r.spans && pauses.length) {
    const wordEnd = new Map<number, number>()
    r.path_word.forEach((w, k) => { wordEnd.set(w, r.spans![k][2] * 20) })
    const lastWord = r.path_word[r.path_word.length - 1]
    for (const [w, endMs] of wordEnd) {
      if (w === lastWord) continue
      if (pauses.some((p) => p.a >= endMs - 250 && p.a <= endMs + 400)) stopped.add(w)
    }
  }
  for (const w of stopped) byWord.add(w) // so the per-word readout skips it too
  // the site check first: the flagged class with its alternative against what the ayah has
  for (const s of r.sites) {
    const sc = s.flagged[SET]?.site_class
    if (!sc) continue
    if (stopped.has(s.word)) { stoppedHidden.push(`${surah}:${ayah}:${s.word + 1} ${sc}`); continue }
    const alt = s.classes[sc]
    // one mark per word: the site whose flagged class has the largest fused value (a missing word otherwise shows as
    // a run of letter and vowel sites on the same word); the others are counted in `more`
    const prev = marks.find((x) => x.word === s.word + 1)
    const fused = alt.fused ?? 0
    if (prev) { prev.more = (prev.more ?? 0) + 1; if (fused > (prev.fused ?? 0)) Object.assign(prev, { cls: sc, heard: spell(m, alt.alternative), expected: spell(m, s.window), fused }); continue }
    marks.push({ surah, ayah, word: s.word + 1, cls: sc, heard: spell(m, alt.alternative), expected: spell(m, s.window), fused, more: 0 })
    byWord.add(s.word)
  }
  // a spelling with no letter in it (a bare vowel sign, or nothing) is not shown as "heard"
  for (const x of marks) if (!/[\u0621-\u064A]/.test(x.heard)) x.heard = ''
  // the per-word readout, where the site check did not already mark that word
  if (r.words && r.shown.word) {
    let at = 0
    for (const wd of r.words) {
      const start = at
      while (at < r.path.length && r.path_word[at] === wd.word) at++
      if (!wd.flagged[SET] || byWord.has(wd.word)) continue
      marks.push({ surah, ayah, word: wd.word + 1, cls: 'word', heard: '', expected: spell(m, r.path.slice(start, at)) })
    }
  }
  return { surah, ayah, marks, ms: res.ms }
}

/** Dev only: the engine's live check on the model's own sample clips, against the published vectors. */
export async function liveCheck(): Promise<string> {
  const m = await loadModel()
  const out: string[] = []
  const diag = await client!.diagnose()
  out.push(`model ${m.version} build ${m.build}; context ${diag.context}; calibration ${m.calibration?.sha256 ?? 'none'}; sdk ${diag.sdk.version} (latest ${diag.sdk.latest}); key ${diag.key.accepted}; config ${diag.config}`)
  const clip = m.sampleClips[0]
  if (clip) {
    const s = await m.listen({ from: clip, pace: 'fast' })
    let text = ''
    for await (const ch of s.chunks) { text = ch.decoded.text; if (ch.decoded.isFinal) break }
    out.push(`sample ${clip.name}: "${text}"`)
  }
  return out.join('\n')
}

/** Dev only: engine.md's live check. Every sample clip on the CPU engine, in each context the vectors file has,
 * with the five heads; the engine with model.calibration and model.reference; compared with that context's cases. */
export async function liveVectors(base: string): Promise<{ lines: string[]; failures: number; compared: number }> {
  const m = await loadModel()
  const lines: string[] = []
  const sha = m.calibration?.sha256
  if (!sha || !m.reference) return { lines: ['No calibration or reference on this model: nothing is judged.'], failures: 0, compared: 0 }
  const r = await fetch(`${base}tests/fixtures/${sha}.json`)
  if (!r.ok) return { lines: [`No engine vectors for calibration ${sha} yet.`], failures: 0, compared: 0 }
  const file = await r.json()
  const { runEngine } = await import('./engine.ts')
  const tol = file.tolerance
  let failures = 0, compared = 0
  const clips = new Map(m.sampleClips.map((c) => [c.name, c]))
  const headsCache = new Map<string, any>()
  for (const c of file.cases) {
    const clip = clips.get(c.clip)
    if (!clip) { lines.push(`${c.id}: clip not in model.sampleClips`); continue }
    const key = `${c.context}/${c.clip}`
    let h = headsCache.get(key)
    if (!h) {
      const s = await m.listen({ from: clip, heads: HEADS, backend: 'cpu', pace: 'fast', context: c.context })
      for await (const ch of s.chunks) { if (ch.decoded.isFinal) break }
      const hd = await s.finish()
      h = {}
      for (const n of HEADS) { const x = hd.get(n); if (x) h[n] = { frames: x.frames, classes: x.classes, values: x.values } }
      headsCache.set(key, h)
    }
    const cal = JSON.parse(m.calibration!.text)
    for (const [k, v] of Object.entries(c.calibration_changes ?? {})) { const ks = k.split('.'); let o: any = cal; for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]]; o[ks[ks.length - 1]] = v }
    // the units from model.reference, the mutation applied; a probe brings its own input
    const ref = await m.reference.units(c.ayah[0], c.ayah[1])
    let input: any = { units: [...ref.units], words: [...ref.words], lengthening: c.input.lengthening, geminate: c.input.geminate }
    if (c.kind === 'probe') input = c.input
    else if (c.mutation) { let k = -1; for (let i = 0; i < input.units.length; i++) { if (input.units[i] !== 1) k++; if (k === c.mutation.unit) { input.units[i] = c.mutation.to; break } } }
    if (JSON.stringify(input.units) !== JSON.stringify(c.input.units)) { lines.push(`${c.id}: units differ from the case's input`); failures++; continue }
    const out = runEngine(h, input, { calibration: cal, context: c.context, optIn: c.opt_in, words: !!c.words })
    compared++
    let bad = 0
    for (let k = 0; k < c.sites.length; k++) for (const [cl, ev] of Object.entries<any>(c.sites[k].classes)) {
      const g = out.sites[k]?.classes[cl]
      if (!g || Math.abs(g.fused - ev.fused) > tol.llr) bad++
    }
    for (const [s, mf] of Object.entries<any>(c.must_flag)) if (JSON.stringify(out.must_flag[s]) !== JSON.stringify(mf)) bad++
    if (c.spans && JSON.stringify(out.spans) !== JSON.stringify(c.spans)) bad++
    if (bad) { failures++; lines.push(`${c.id}: ${bad} mismatches`) }
  }
  lines.push(`live check: ${compared} cases compared, ${failures} with mismatches`)
  return { lines, failures, compared }
}

/** Dev only: one whole-ayah recording (16 kHz mono samples) through the SDK (no microphone) and the engine. */
export async function checkSamples(samples: Float32Array, surah: number, ayah: number, words: number): Promise<AyahCheck | null> {
  const m = await loadModel()
  const t0 = performance.now()
  const s = await m.listen({ from: samples, heads: HEADS, pace: 'fast', ...(ctxName ? { context: ctxName } : {}) })
  for await (const ch of s.chunks) { if (ch.decoded.isFinal) break }
  const heads = await s.finish()
  const t1 = performance.now()
  const c = await check(heads, surah, ayah, words, pausesOf(samples, 16000))
  if (c) (c as any).sdkMs = t1 - t0
  return c
}
