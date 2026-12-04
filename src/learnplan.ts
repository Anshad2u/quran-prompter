// Learn mode's plan: a portion (one surah's ayah range, or a mushaf page) cut into sessions of at most a few
// mushaf lines, and each session into steps. Pure functions, no DOM, so they can be checked on their own.
//
// Steps: a short ayah is one step; very short ayahs next to each other are joined; a long ayah is split only after
// a word that carries a waqf (pause) mark, never anywhere else. Words are Quran.com's (text_uthmani), and the waqf
// marks are the small high signs printed after a word: ۖ ۗ ۘ ۙ ۚ ۛ ۜ (U+06D6..U+06DC).

export interface LWord {
  surah: number
  ayah: number
  word: number // 1-based within the ayah, as Tilawa counts (ayah-end markers not counted)
  text: string // Uthmani text, with any waqf mark that follows it
  page: number
  line: number
}
export interface LAyah { surah: number; ayah: number; words: LWord[] }
export interface Ref { ayah: number; word: number }
/** A run of words in one surah, from..to inclusive. Steps, chains and whole sessions are all targets. */
export interface Target { id: string; surah: number; from: Ref; to: Ref }
export interface LSession { id: string; surah: number; fromAyah: number; toAyah: number; ayahs: LAyah[]; steps: Target[]; lines: number }

export const MAX_LINES = 6 // a session is at most this many mushaf lines (one longer ayah is a session on its own)
const LONG = 10 // an ayah of more than this many words is split at its waqf marks
const MIN_PIECE = 3 // a piece shorter than this joins its neighbour
const SHORT = 4 // ayahs of at most this many words are joined with the next short one…
const JOIN_MAX = 8 // …while the joined step stays at most this many words

const WAQF = /[\u06D6-\u06DC]/
export const hasWaqf = (text: string) => WAQF.test(text)

export const cmp = (a: Ref, b: Ref) => a.ayah - b.ayah || a.word - b.word
export const targetId = (surah: number, from: Ref, to: Ref) => `${surah}:${from.ayah}:${from.word}-${to.ayah}:${to.word}`
export function target(surah: number, from: Ref, to: Ref): Target { return { id: targetId(surah, from, to), surah, from, to } }
export const inTarget = (t: Target, r: { surah: number; ayah: number; word: number }) =>
  r.surah === t.surah && cmp(r, t.from) >= 0 && cmp(r, t.to) <= 0

/** Pieces of one ayah, as [first, last] 1-based word numbers. */
export interface StepOpts { maxWords: number; joinMax: number }
export const DEFAULT_STEPS: StepOpts = { maxWords: LONG, joinMax: JOIN_MAX }
export function ayahPieces(a: LAyah, maxWords = LONG): [number, number][] {
  const n = a.words.length
  if (n <= maxWords) return [[1, n]]
  const cuts: number[] = [] // a piece ends after these words
  a.words.forEach((w, i) => { if (i < n - 1 && hasWaqf(w.text)) cuts.push(i + 1) })
  const pieces: [number, number][] = []
  let start = 1
  for (const c of cuts) { pieces.push([start, c]); start = c + 1 }
  pieces.push([start, n])
  // join pieces that are too short to stand alone with the piece before (or after, for the first)
  for (let i = 0; i < pieces.length && pieces.length > 1; ) {
    const [a0, b0] = pieces[i]
    if (b0 - a0 + 1 >= MIN_PIECE) { i++; continue }
    if (i > 0) { pieces[i - 1][1] = b0; pieces.splice(i, 1) }
    else { pieces[1][0] = a0; pieces.splice(0, 1) }
  }
  return pieces
}

export function planSteps(ayahs: LAyah[], o: StepOpts = DEFAULT_STEPS): Target[] {
  const short = Math.min(SHORT, Math.floor(o.joinMax / 2))
  const out: Target[] = []
  for (let i = 0; i < ayahs.length; i++) {
    const a = ayahs[i]
    const n = a.words.length
    // very short ayahs: join with the following short ones
    if (n <= short) {
      let j = i, total = n
      while (j + 1 < ayahs.length && ayahs[j + 1].surah === a.surah && ayahs[j + 1].words.length <= short && total + ayahs[j + 1].words.length <= o.joinMax) {
        j++; total += ayahs[j].words.length
      }
      out.push(target(a.surah, { ayah: a.ayah, word: 1 }, { ayah: ayahs[j].ayah, word: ayahs[j].words.length }))
      i = j
      continue
    }
    for (const [f, l] of ayahPieces(a, o.maxWords)) out.push(target(a.surah, { ayah: a.ayah, word: f }, { ayah: a.ayah, word: l }))
  }
  return out
}

const linesOf = (a: LAyah) => new Set(a.words.map((w) => `${w.page}:${w.line}`))

/** Cut a portion's ayahs into sessions: one surah each, at most MAX_LINES mushaf lines. */
export function planSessions(ayahs: LAyah[], maxLines = MAX_LINES, o: StepOpts = DEFAULT_STEPS): LSession[] {
  const out: LSession[] = []
  let curA: LAyah[] = []
  let lines = new Set<string>()
  const flush = () => {
    if (!curA.length) return
    const s = curA[0].surah, f = curA[0].ayah, t = curA[curA.length - 1].ayah
    out.push({ id: `${s}:${f}-${t}`, surah: s, fromAyah: f, toAyah: t, ayahs: curA, steps: planSteps(curA, o), lines: lines.size })
    curA = []; lines = new Set()
  }
  for (const a of ayahs) {
    if (!a.words.length) continue
    const al = linesOf(a)
    const merged = new Set([...lines, ...al])
    if (curA.length && (a.surah !== curA[0].surah || merged.size > maxLines)) { flush(); for (const l of al) lines.add(l) }
    else for (const l of al) lines.add(l)
    curA.push(a)
  }
  flush()
  return out
}

/** Units of a session: one ayah, or a few very short ayahs joined into one step. [first, last] step index. */
export interface Unit { from: Ref; to: Ref; steps: [number, number] }
export function planUnits(s: LSession): Unit[] {
  const out: Unit[] = []
  s.steps.forEach((st, i) => {
    if (st.from.word === 1 || !out.length) out.push({ from: st.from, to: st.to, steps: [i, i] })
    else { const u = out[out.length - 1]; u.to = st.to; u.steps[1] = i }
  })
  return out
}

/**
 * The tasks of one session, in order (the progressive-part method). For each unit (ayah) n:
 * - its steps through the levels; after a step that does not start its ayah, a chain from the ayah's start through
 *   it, hidden (at the ayah's last step that chain is the whole ayah);
 * - then the pair (n-1 + n), hidden, practising the join;
 * - then from the second pair on, the cumulative run from the first unit through n, hidden.
 * Al-Mulk 1-3: 1 -> 2 -> 12 -> 3 -> 23 -> 123. The last cumulative run is the whole session (with two units, the pair).
 */
export type Task =
  | { kind: 'step'; t: Target; index: number }
  | { kind: 'chain'; t: Target; after: number }
  | { kind: 'pair'; t: Target; unit: number }
  | { kind: 'cum'; t: Target; unit: number }
  | { kind: 'recall'; t: Target; portion: string }
export function planTasks(s: LSession): Task[] {
  const tasks: Task[] = []
  const units = planUnits(s)
  units.forEach((u, k) => {
    for (let i = u.steps[0]; i <= u.steps[1]; i++) {
      const st = s.steps[i]
      tasks.push({ kind: 'step', t: st, index: i })
      if (st.from.word > 1) tasks.push({ kind: 'chain', t: target(s.surah, { ayah: st.from.ayah, word: 1 }, st.to), after: i })
    }
    if (k >= 1) tasks.push({ kind: 'pair', t: target(s.surah, units[k - 1].from, u.to), unit: k })
    if (k >= 2) tasks.push({ kind: 'cum', t: target(s.surah, units[0].from, u.to), unit: k })
  })
  return tasks
}
/** The unit a word belongs to (index), or -1. */
export function unitOf(units: Unit[], r: Ref) { return units.findIndex((u) => cmp(r, u.from) >= 0 && cmp(r, u.to) <= 0) }
/** Short names for a task list, for tests and the screen: "1", "2", "12", "3", "23", "123" (by unit). */
export function taskLabel(s: LSession, t: Task) {
  const units = planUnits(s)
  const ix = (r: Ref) => unitOf(units, r) + 1
  if (t.kind === 'step') return `step ${ix(t.t.from)}${t.t.from.word > 1 || t.t.to.word < (s.ayahs.find((a) => a.ayah === t.t.to.ayah)?.words.length ?? 0) ? `:${t.t.from.word}-${t.t.to.word}` : ''}`
  if (t.kind === 'chain') return `chain ${ix(t.t.from)}:1-${t.t.to.word}`
  let out = ''
  for (let k = ix(t.t.from); k <= ix(t.t.to); k++) out += String(k)
  return `${t.kind} ${out}`
}

/** First-letter hint of a word: its first letter with its marks (two letters when it opens with an alif + lam). */
export function firstLetter(text: string): [string, string] {
  const clean = text.replace(/\s+[\u06D6-\u06DC]$/, '')
  const seg = typeof Intl !== 'undefined' && (Intl as any).Segmenter
    ? [...new (Intl as any).Segmenter('ar', { granularity: 'grapheme' }).segment(clean)].map((x: any) => x.segment as string)
    : [...clean]
  let k = 1
  if (seg.length > 2 && /^[\u0671\u0627\u0623\u0625\u0622]/.test(seg[0])) k = 2
  return [seg.slice(0, k).join(''), seg.slice(k).join('') + text.slice(clean.length)]
}
