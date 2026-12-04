// Word timings for reciters that have none (everyayah.com, src/reciters.ts).
//
// With the recitation model loaded, each ayah's audio is aligned with Tilawa on this device: the ayah's mp3 is decoded
// at 16 kHz and fed to a startMemorization session for that one ayah; a word starts LAG ms before the first `locked`
// position that names it (the tracker confirms a word a little after it begins). Checked against Quran.com's own
// timings of Alafasy (Al-Mulk 1-30, the same recording on both sites): median error about 0.1 s, 83% of word starts
// within 0.3 s (a plain proportional estimate: about 1 s). Word 1 starts where the audio's speech starts.
// Without the model (or when alignment finds nothing), an estimate: the speech between the first and last loud frame
// shared out by each word's letter count. Either way the picker calls these "approximate timing".
// Aligned timings are kept in localStorage (qp.align) so an ayah is aligned once per reciter.
import type { AyahAudio } from './quran.ts'
import { loadAyahWords } from './quran.ts'
import type { Tilawa } from './engine.ts'

const LAG = 400 // ms: tracked position -> word start (calibrated on Al-Mulk 1-30, Alafasy)
const RATE = 16000
const FRAME = 160 // 10 ms
const KEY = 'qp.align'
const MAX_KEEP = 600

type Seg = AyahAudio['words']
let saved: Record<string, [number, number][]> | null = null
function cache() {
  if (!saved) { try { saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}').m) ?? {} } catch { saved = {} } }
  return saved!
}
function keep(url: string, w: Seg) {
  const m = cache()
  delete m[url]
  m[url] = w.map((s) => [s.from, s.to])
  const ks = Object.keys(m)
  for (let i = 0; i < ks.length - MAX_KEEP; i++) delete m[ks[i]]
  try { localStorage.setItem(KEY, JSON.stringify({ v: 1, m })) } catch { /* full */ }
}

async function decode(url: string): Promise<Float32Array> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`audio ${r.status}`)
  const buf = await r.arrayBuffer()
  const OAC: typeof OfflineAudioContext = (window as any).OfflineAudioContext ?? (window as any).webkitOfflineAudioContext
  const ctx = new OAC(1, RATE, RATE)
  const ab: AudioBuffer = await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p && (p as any).then) (p as Promise<AudioBuffer>).then(res, rej) })
  return ab.getChannelData(0).slice()
}

/** Speech start and end (ms) from a 10 ms energy envelope: frames within 30 dB of the loud ones. */
function speechSpan(x: Float32Array): [number, number, number[]] {
  const n = Math.floor(x.length / FRAME)
  const db: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    for (let j = i * FRAME; j < (i + 1) * FRAME; j++) s += x[j] * x[j]
    db[i] = 10 * Math.log10(s / FRAME + 1e-12)
  }
  const sorted = [...db].sort((a, b) => a - b)
  const thr = (sorted[Math.floor(n * 0.95)] ?? -20) - 30
  let a = db.findIndex((v) => v > thr), b = n - 1
  while (b > 0 && db[b] <= thr) b--
  if (a < 0) a = 0
  return [a * 10, (b + 1) * 10, db]
}

const DIAC = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640\s]/g
function estimate(texts: string[], start: number, end: number): Seg {
  const wts = texts.map((t) => t.replace(DIAC, '').length + 1)
  const total = wts.reduce((a, b) => a + b, 0) || 1
  const out: Seg = []
  let acc = 0
  for (let i = 0; i < texts.length; i++) {
    const from = start + ((end - start) * acc) / total
    acc += wts[i]
    out.push({ word: i, from: Math.round(from), to: Math.round(start + ((end - start) * acc) / total) })
  }
  return out
}

async function align(tw: Tilawa, info: AyahAudio, x: Float32Array, n: number, onset: number, end: number): Promise<Seg | null> {
  const [surah, ayah] = info.key.split(':').map(Number)
  const s = tw.startMemorization({ surah, fromAyah: ayah, toAyah: ayah })
  const locked: (number | undefined)[] = new Array(n + 1)
  const any: (number | undefined)[] = new Array(n + 1)
  const off = s.subscribe((e: any) => {
    if (e.type !== 'position') return
    const w = e.observed?.[0]?.word
    if (!w || w.surah !== surah || w.ayah !== ayah || w.word < 1 || w.word > n) return
    if (any[w.word] === undefined) any[w.word] = e.timeMs
    if (e.state === 'locked' && locked[w.word] === undefined) locked[w.word] = e.timeMs
  })
  try {
    // chunk by chunk, yielding between them: the model runs on the page's thread, and pushing a whole ayah at once
    // froze the page (the lit word, the turn pill) for seconds
    for (let i = 0; i < x.length; i += 1600) {
      await s.pushAudio(x.subarray(i, i + 1600), RATE)
      await new Promise((r) => setTimeout(r, 4))
    }
    await s.end()
  } finally { off(); s.dispose() }
  const t: (number | undefined)[] = []
  for (let w = 1; w <= n; w++) t.push(locked[w] ?? any[w])
  const known = t.map((v, i) => [i, v] as const).filter((p) => p[1] !== undefined) as [number, number][]
  if (known.length < Math.max(1, Math.ceil(n / 3))) return null
  // fill the words never named by interpolation (or extrapolation at the ends), keep them in order
  const full: number[] = []
  for (let i = 0; i < n; i++) {
    if (t[i] !== undefined) { full.push(t[i]!); continue }
    const prev = [...known].reverse().find((k) => k[0] < i), next = known.find((k) => k[0] > i)
    if (prev && next) full.push(prev[1] + ((next[1] - prev[1]) * (i - prev[0])) / (next[0] - prev[0]))
    else if (prev) full.push(prev[1] + ((end + LAG - prev[1]) * (i - prev[0])) / (n - prev[0]))
    else full.push(onset + LAG + ((next![1] - onset - LAG) * i) / next![0])
  }
  const starts = full.map((v) => v - LAG)
  if (onset <= full[0] && onset >= full[0] - 2500) starts[0] = onset
  for (let i = 0; i < n; i++) starts[i] = Math.max(i ? starts[i - 1] + 40 : 0, Math.round(starts[i]))
  return starts.map((v, i) => ({ word: i, from: v, to: i + 1 < n ? starts[i + 1] - 10 : Math.max(v + 200, end) }))
}

const jobs = new Map<string, Promise<AyahAudio>>()
let queue: Promise<unknown> = Promise.resolve()

/**
 * Fill `info.words` for an ayah without word timings. `model`: the loaded Tilawa (aligned, cached), or null (an
 * estimate, not cached; aligned later when called again with the model). Never throws: on failure the ayah plays
 * from its start with no mid-ayah positions.
 */
export function timed(info: AyahAudio, model: Tilawa | null): Promise<AyahAudio> {
  if (!info.approx || info.timing === 'tilawa') return Promise.resolve(info)
  const c = cache()[info.url]
  if (c) { info.words = c.map(([from, to], i) => ({ word: i, from, to })); info.timing = 'tilawa'; return Promise.resolve(info) }
  if (!model && info.timing === 'estimate') return Promise.resolve(info)
  const jk = `${info.url}|${model ? 'm' : ''}`
  let p = jobs.get(jk)
  if (p) return p
  const run = async () => {
    try {
      const [surah, ayah] = info.key.split(':').map(Number)
      const [x, ws] = await Promise.all([decode(info.url), loadAyahWords(surah, ayah)])
      const [onset, end] = speechSpan(x)
      const texts = ws.map((w) => w.text)
      let seg: Seg | null = null
      if (model) { try { seg = await align(model, info, x, texts.length, onset, end) } catch (e) { console.warn('align', info.key, e) } }
      if (seg) { info.words = seg; info.timing = 'tilawa'; keep(info.url, seg) }
      else if (info.timing !== 'tilawa' && !info.words.length) { info.words = estimate(texts, onset, end); info.timing = 'estimate' }
    } catch (e) { console.warn('timing', info.key, e) }
    return info
  }
  // one alignment at a time (they share the model); an estimate does not wait for them
  if (model) { p = queue.then(run, run); queue = p.catch(() => {}) }
  else p = run()
  jobs.set(jk, p)
  void p.finally(() => jobs.delete(jk))
  return p
}
