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
export function ayahPieces(a: LAyah): [number, number][] {
  const n = a.words.length
  if (n <= LONG) return [[1, n]]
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

export function planSteps(ayahs: LAyah[]): Target[] {
  const out: Target[] = []
  for (let i = 0; i < ayahs.length; i++) {
    const a = ayahs[i]
    const n = a.words.length
    // very short ayahs: join with the following short ones
    if (n <= SHORT) {
      let j = i, total = n
      while (j + 1 < ayahs.length && ayahs[j + 1].surah === a.surah && ayahs[j + 1].words.length <= SHORT && total + ayahs[j + 1].words.length <= JOIN_MAX) {
        j++; total += ayahs[j].words.length
      }
      out.push(target(a.surah, { ayah: a.ayah, word: 1 }, { ayah: ayahs[j].ayah, word: ayahs[j].words.length }))
      i = j
      continue
    }
    for (const [f, l] of ayahPieces(a)) out.push(target(a.surah, { ayah: a.ayah, word: f }, { ayah: a.ayah, word: l }))
  }
  return out
}

const linesOf = (a: LAyah) => new Set(a.words.map((w) => `${w.page}:${w.line}`))

/** Cut a portion's ayahs into sessions: one surah each, at most MAX_LINES mushaf lines. */
export function planSessions(ayahs: LAyah[], maxLines = MAX_LINES): LSession[] {
  const out: LSession[] = []
  let curA: LAyah[] = []
  let lines = new Set<string>()
  const flush = () => {
    if (!curA.length) return
    const s = curA[0].surah, f = curA[0].ayah, t = curA[curA.length - 1].ayah
    out.push({ id: `${s}:${f}-${t}`, surah: s, fromAyah: f, toAyah: t, ayahs: curA, steps: planSteps(curA), lines: lines.size })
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

/** The tasks of one session, in order: each step; after a step that is not the first of its ayah, the chain from the
 * ayah's start through it (at an ayah's last step that chain is the whole ayah); at the end, the whole session. */
export type Task =
  | { kind: 'step'; t: Target; index: number }
  | { kind: 'chain'; t: Target; after: number }
  | { kind: 'session'; t: Target }
export function planTasks(s: LSession): Task[] {
  const tasks: Task[] = []
  s.steps.forEach((st, i) => {
    tasks.push({ kind: 'step', t: st, index: i })
    if (st.from.word > 1) tasks.push({ kind: 'chain', t: target(s.surah, { ayah: st.from.ayah, word: 1 }, st.to), after: i })
  })
  const last = s.ayahs[s.ayahs.length - 1]
  const whole = target(s.surah, { ayah: s.fromAyah, word: 1 }, { ayah: s.toAyah, word: last.words.length })
  // a session of one step: that step already was the whole session
  if (!(s.steps.length === 1 && s.steps[0].id === whole.id)) tasks.push({ kind: 'session', t: whole })
  return tasks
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
