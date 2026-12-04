// Tajweed feedback engine: the documented Quran Lab engine, https://sdk.quranlab.ai/docs/engine (read before any
// change). It runs once a take has ended, on the whole take's heads from Quran Lab's SDK (session.finish()), with
// the loaded model's calibration (model.calibration) and the ayah's expected units (model.reference). Nothing in
// here is a threshold of its own: every threshold, cut, weight and status is read from the calibration.
// Quran Lab's SDK only hears and reports what it heard; this module is this app's own work on that output, and it is
// proven by Quran Lab's engine vectors in tests/engine.test.ts.
//
// Pure TypeScript, no DOM, so the same file runs in the browser and in the Node test.

export interface Head { frames: number; classes: number; values: Float32Array | Float64Array }
export interface EngineHeads {
  log_probs: Head
  inter1_log_probs: Head
  timing_log_probs?: Head | null
  attr_qalqalah?: Head | null
  gem?: Head | null
}
export interface LengtheningEntry { unit: number; class: string; scoring: number[] }
export interface EngineInput {
  /** model.reference units, word bars (1) included */
  units: number[]
  /** each unit's word */
  words: number[]
  /** from the dataset join, by position in the units without the word bars (empty when the app has no table) */
  lengthening?: LengtheningEntry[]
  geminate?: number[]
}
export interface EngineOptions {
  /** the parsed calibration (model.calibration.json, or a changed copy in tests) */
  calibration: any
  context: string
  /** the site set: 'strict' unless the learner chose another */
  set?: string
  /** the word readout's set: 'strict' unless the learner chose another */
  wordSet?: string
  /** checks chosen beyond `validated` (site classes, 'madd', 'lazim', 'qalqalah', 'gemination', 'word') */
  optIn?: string[]
  /** compute the per-word readout (step 14); it costs one alternative per edit of every word */
  words?: boolean
}

export const BLANK = 0
export const WORD_BAR = 1
const isCons = (u: number) => u >= 2 && u <= 29
const isConsOrNasal = (u: number) => u >= 2 && u <= 30
const isVowel = (u: number) => u >= 31 && u <= 36
const isShortVowel = (u: number) => u >= 31 && u <= 33
const isLongVowel = (u: number) => u >= 34 && u <= 36
const QALQALAH = new Set([3, 6, 9, 17, 22])
const NEG = -Infinity

function lse(a: number, b: number) {
  if (a === NEG) return b
  if (b === NEG) return a
  return a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b))
}

/** A CTC head as rows of log-probabilities in double precision. */
class Lp {
  readonly T: number
  readonly C: number
  readonly v: Float64Array
  constructor(h: Head, foldWordBar = false) {
    this.T = h.frames; this.C = h.classes
    this.v = Float64Array.from(h.values)
    if (foldWordBar) {
      for (let t = 0; t < this.T; t++) {
        const o = t * this.C
        this.v[o + BLANK] = lse(this.v[o + BLANK], this.v[o + WORD_BAR])
        this.v[o + WORD_BAR] = NEG
      }
    }
  }
  e(t: number, k: number) { return this.v[t * this.C + k] }
}

/**
 * Forward and backward variables of the path P on one head, and the exact likelihood of an alternative that changes
 * only a window of P: the forward variables before the window, a short forward over the changed window on every
 * frame, and the backward variables after it (exact, no band).
 * Extended states of P: 2u = the blank before unit u, 2u+1 = unit u, 2U = the final blank.
 */
class Ctc {
  readonly h: Lp
  readonly P: number[]
  readonly L: number
  readonly alpha: Float64Array
  readonly beta: Float64Array
  readonly ll: number
  constructor(h: Lp, P: number[]) {
    this.h = h; this.P = P
    const U = P.length, L = 2 * U + 1, T = h.T
    this.L = L
    const lab = (s: number) => (s & 1 ? P[(s - 1) >> 1] : BLANK)
    const a = new Float64Array(L * T).fill(NEG)
    const b = new Float64Array(L * T).fill(NEG)
    if (T > 0) {
      a[0] = h.e(0, BLANK)
      if (U > 0) a[1] = h.e(0, P[0])
      for (let t = 1; t < T; t++) {
        const o = t * L, p = (t - 1) * L
        for (let s = 0; s < L; s++) {
          let x = a[p + s]
          if (s >= 1) x = lse(x, a[p + s - 1])
          if (s >= 2 && (s & 1) && P[(s - 1) >> 1] !== P[(s - 3) >> 1]) x = lse(x, a[p + s - 2])
          a[o + s] = x === NEG ? NEG : x + h.e(t, lab(s))
        }
      }
      const o = (T - 1) * L
      b[o + L - 1] = h.e(T - 1, BLANK)
      if (U > 0) b[o + L - 2] = h.e(T - 1, P[U - 1])
      for (let t = T - 2; t >= 0; t--) {
        const q = t * L, n = (t + 1) * L
        for (let s = 0; s < L; s++) {
          let x = b[n + s]
          if (s + 1 < L) x = lse(x, b[n + s + 1])
          if (s + 2 < L && (s & 1) && P[(s + 1) >> 1] !== P[(s - 1) >> 1]) x = lse(x, b[n + s + 2])
          b[q + s] = x === NEG ? NEG : x + h.e(t, lab(s))
        }
      }
    }
    this.alpha = a; this.beta = b
    const T1 = T - 1
    this.ll = T > 0 ? lse(a[T1 * L + L - 1], U > 0 ? a[T1 * L + L - 2] : NEG) : NEG
  }

  /** LL of P with units [i, j) replaced by w. */
  alt(i: number, j: number, w: number[]): number {
    const { h, P, L, alpha: A, beta: B } = this
    const T = h.T, U = P.length, m = w.length
    if (T === 0) return NEG
    const xk = i > 0 ? P[i - 1] : -1 // last unit before the window
    const y1 = j < U ? P[j] : -1 // first unit after it
    const sBX = 2 * i // the blank before the window (P's states up to here are unchanged)
    const sXK = 2 * i - 1
    const sY1 = 2 * j + 1 // P's states from the blank before y1 on are unchanged going backward
    if (m === 0) {
      if (j >= U) { // nothing after: ends in the blank or in xk
        const o = (T - 1) * L
        return lse(A[o + sBX], i > 0 ? A[o + sXK] : NEG)
      }
      let tot = NEG
      for (let t = 0; t + 1 < T; t++) {
        let x = A[t * L + sBX]
        if (i > 0 && xk !== y1) x = lse(x, A[t * L + sXK])
        if (x !== NEG) tot = lse(tot, x + B[(t + 1) * L + sY1])
      }
      if (i === 0) tot = lse(tot, B[sY1]) // the take may begin on y1
      return tot
    }
    // region states r: 2k = w[k], 2k+1 = the blank after w[k]; the last one (2m-1) is the blank before y1
    const R = 2 * m
    let prev = new Float64Array(R).fill(NEG)
    let cur = new Float64Array(R).fill(NEG)
    const lab = (r: number) => (r & 1 ? BLANK : w[r >> 1])
    let tot = NEG
    for (let t = 0; t < T; t++) {
      for (let r = 0; r < R; r++) {
        let x: number
        if (t === 0) {
          x = r === 0 && i === 0 ? 0 : NEG
        } else {
          x = prev[r]
          if (r === 0) {
            const p = (t - 1) * L
            x = lse(x, A[p + sBX])
            if (i > 0 && w[0] !== xk) x = lse(x, A[p + sXK])
          } else {
            x = lse(x, prev[r - 1])
            if (!(r & 1) && r >= 2 && w[r >> 1] !== w[(r >> 1) - 1]) x = lse(x, prev[r - 2])
          }
        }
        cur[r] = x === NEG ? NEG : x + h.e(t, lab(r))
      }
      if (j < U && t + 1 < T) {
        let x = cur[R - 1]
        if (w[m - 1] !== y1) x = lse(x, cur[R - 2])
        if (x !== NEG) tot = lse(tot, x + B[(t + 1) * L + sY1])
      }
      const sw = prev; prev = cur; cur = sw
    }
    if (j >= U) return lse(prev[R - 1], prev[R - 2])
    return tot
  }
}

export type SiteClass = 'vowel_sub' | 'vowel_del' | 'vowel_ins' | 'short_to_long' | 'long_to_short' | 'cons_sub' | 'cons_del'
interface Alt { at: number; to: number; window: number[]; cls: SiteClass; label: string }

function longOf(v: number) { return v + 3 }
function classOfSub(from: number, to: number): SiteClass {
  if (isVowel(from)) {
    if (isShortVowel(from) && to === longOf(from)) return 'short_to_long'
    if (isLongVowel(from) && to === from - 3) return 'long_to_short'
    return 'vowel_sub'
  }
  return 'cons_sub'
}

/** Step 5's alternatives of a window (path units [i, j)), in order. `noEmpty`: leave out one that empties it. */
function alternatives(P: number[], i: number, j: number, noEmpty: boolean, name: (id: number) => string): Alt[] {
  const win = P.slice(i, j)
  const out: Alt[] = []
  for (let k = 0; k < win.length; k++) {
    const u = win[k]
    const group = isVowel(u) ? [31, 32, 33, 34, 35, 36] : Array.from({ length: 29 }, (_, n) => n + 2)
    for (const g of group) {
      if (g === u) continue
      const nw = win.slice(); nw[k] = g
      out.push({ at: i, to: j, window: nw, cls: classOfSub(u, g), label: `sub${k}:${name(g)}` })
    }
    if (!(noEmpty && win.length === 1)) {
      const nw = win.slice(); nw.splice(k, 1)
      out.push({ at: i, to: j, window: nw, cls: isVowel(u) ? 'vowel_del' : 'cons_del', label: `del${k}` })
    }
    if (isConsOrNasal(u) && !(k + 1 < win.length && isVowel(win[k + 1]))) {
      for (let v = 31; v <= 36; v++) {
        const nw = win.slice(); nw.splice(k + 1, 0, v)
        out.push({ at: i, to: j, window: nw, cls: 'vowel_ins', label: `ins${k}:${name(v)}` })
      }
    }
  }
  return out
}

function canShow(status: string | undefined, name: string, optIn: Set<string>) {
  if (status === 'validated') return true
  if (status === 'experimental' || status === 'unverified') return optIn.has(name)
  return false
}

function median(xs: number[]) {
  const s = xs.slice().sort((a, b) => a - b)
  const n = s.length
  return n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2
}

export interface SiteOut {
  i: number
  window: number[]
  word: number
  classes: Record<string, { alternative: number[]; label: string; llr_log_probs: number; llr_inter1: number; fused: number }>
  flagged: Record<string, { classes: string[]; site_class: string | null }>
}
export interface MaddOut { i: number; class: string; scoring: number[]; aared_at_stop: boolean; ratio: number | null; count: Record<string, number | null>; flagged: Record<string, boolean>; ruleClass: string }
export interface EngineResult {
  path: number[]
  path_word: number[]
  sites: SiteOut[]
  words: { word: number; fused: number; label: string; class: string; flagged: Record<string, boolean> }[] | null
  spans: [number, number, number][] | null
  madd: { short_vowel_median_frames: number | null; items: MaddOut[] } | null
  qalqalah: { i: number; p_burst: number | null; flagged: Record<string, boolean> }[] | null
  gemination: { i: number; p_held: number; flagged: Record<string, boolean> }[] | null
  /** per set: each flagged site as [i, class] */
  must_flag: Record<string, [number, string][]>
  /** what may show, decided */
  shown: { sites: Record<string, boolean>; madd: boolean; lazim: boolean; qalqalah: boolean; gemination: boolean; word: boolean }
}

const TOKEN_NAMES = ['<b>', '|', 'ء', 'ب', 'ت', 'ث', 'ج', 'ح', 'خ', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ع', 'غ', 'ف', 'ق', 'ك', 'ل', 'م', 'ن', 'ه', 'و', 'ي', 'ŋ', 'a', 'i', 'u', 'aa', 'ii', 'uu', '?']

/** Runs the whole engine on one take. */
export function runEngine(heads: EngineHeads, input: EngineInput, o: EngineOptions, tokenName?: (id: number) => string | null): EngineResult {
  const cal = o.calibration
  const ctx = cal.contexts[o.context]
  if (!ctx) throw new Error(`No calibration context ${o.context}`)
  const optIn = new Set(o.optIn ?? [])
  const name = (id: number) => tokenName?.(id) ?? TOKEN_NAMES[id] ?? String(id)
  const classes: string[] = cal.classes
  // step 1: the path
  const P: number[] = [], PW: number[] = []
  input.units.forEach((u, k) => { if (u !== WORD_BAR) { P.push(u); PW.push(input.words[k]) } })
  // steps 2, 3
  const A = new Ctc(new Lp(heads.log_probs), P)
  const B = new Ctc(new Lp(heads.inter1_log_probs, true), P)
  const fa = ctx.fusion.a as Record<string, number>
  const [lo, hi] = (ctx.fusion.clip as [number, number]) ?? [-30, 30]
  const evalAlt = (al: Alt) => {
    const la = A.alt(al.at, al.to, al.window) - A.ll
    const lb = B.alt(al.at, al.to, al.window) - B.ll
    const a = fa[al.cls] ?? fa.default
    let f = a * la + (1 - a) * lb
    if (!Number.isFinite(f)) f = Number.isNaN(f) ? -30 : f
    if (Number.isNaN(f)) f = -30
    f = Math.min(hi, Math.max(lo, f))
    const c = (x: number) => (Number.isNaN(x) ? -30 : Math.min(30, Math.max(-30, x)))
    return { la: c(la), lb: c(lb), f }
  }
  const sets: string[] = Object.keys(cal.presets ?? { strict: 1 })
  const siteShow: Record<string, boolean> = {}
  for (const c of classes) siteShow[c] = canShow(ctx.sites?.[c]?.status, c, optIn)
  // steps 4 to 9: the sites
  const sites: SiteOut[] = []
  const must: Record<string, [number, string][]> = {}
  for (const s of sets) must[s] = []
  for (let i = 0; i < P.length; i++) {
    if (!isCons(P[i])) continue
    const j = i + 1 < P.length && isVowel(P[i + 1]) ? i + 2 : i + 1
    const best: SiteOut['classes'] = {}
    for (const al of alternatives(P, i, j, false, name)) {
      const r = evalAlt(al)
      const cur = best[al.cls]
      if (!cur || r.f > cur.fused) best[al.cls] = { alternative: al.window, label: al.label, llr_log_probs: r.la, llr_inter1: r.lb, fused: r.f }
    }
    const flagged: SiteOut['flagged'] = {}
    for (const s of sets) {
      const fl: string[] = []
      for (const c of classes) {
        const b = best[c]
        const th = ctx.sites?.[c]?.thresholds?.[s]
        if (b && siteShow[c] && typeof th === 'number' && b.fused > th) fl.push(c)
      }
      let sc: string | null = null
      for (const c of fl) if (sc === null || best[c].fused > best[sc].fused) sc = c
      flagged[s] = { classes: fl, site_class: sc }
      if (sc) must[s].push([i, sc])
    }
    sites.push({ i, window: P.slice(i, j), word: PW[i], classes: best, flagged })
  }
  // step 14: the per-word readout
  let wordsOut: EngineResult['words'] = null
  const wb = ctx.word
  const wordShow = !!wb && canShow(wb.status, 'word', optIn)
  if (wb && o.words !== false) {
    wordsOut = []
    let i = 0
    while (i < P.length) {
      let j = i
      while (j < P.length && PW[j] === PW[i]) j++
      let bestW: { f: number; label: string; cls: string } | null = null
      for (const al of alternatives(P, i, j, true, name)) {
        const r = evalAlt(al)
        if (!bestW || r.f > bestW.f) bestW = { f: r.f, label: al.label, cls: al.cls }
      }
      const fl: Record<string, boolean> = {}
      for (const s of Object.keys(wb.presets ?? {})) {
        const tau = Math.max(wb.presets[s].tau, wb.floor ?? -Infinity)
        fl[s] = !!bestW && bestW.f >= tau
      }
      wordsOut.push({ word: PW[i], fused: bestW?.f ?? -30, label: bestW?.label ?? '', class: bestW?.cls ?? '', flagged: fl })
      i = j
    }
  }
  // step 10: spans on timing_log_probs
  let spans: EngineResult['spans'] = null
  const tim = heads.timing_log_probs
  if (tim && tim.frames > 0 && P.length) spans = viterbiSpans(new Lp(tim), P, PW)
  // step 11: lengthening
  const lsets = ['strict', 'balanced']
  let madd: EngineResult['madd'] = null
  const md = ctx.madd
  const maddShow = !!md && canShow(md.status, 'madd', optIn)
  const lazimShow = maddShow && !!md && (md.cuts?.lazim?.status === undefined || canShow(md.cuts.lazim.status, 'lazim', optIn) || md.cuts.lazim.status === 'validated')
  if (md && spans) {
    const len = (k: number) => spans![k][2] - spans![k][1]
    const shorts: number[] = []
    for (let k = 0; k < P.length; k++) if (isShortVowel(P[k])) shorts.push(len(k))
    const enough = shorts.length >= (md.min_short_vowels ?? 0)
    const med = enough && shorts.length ? median(shorts) : null
    const entries = new Map<number, LengtheningEntry>()
    for (const e of input.lengthening ?? []) entries.set(e.unit, e)
    // the stop: a long vowel in the last word followed by exactly one more unit, a consonant
    const lastWord = PW[P.length - 1]
    const k0 = P.length - 2
    let stop: number | null = null
    if (k0 >= 0 && PW[k0] === lastWord && isLongVowel(P[k0]) && isCons(P[k0 + 1])) {
      const e = entries.get(k0)
      if (!e || e.class === 'fixed2') stop = k0
    }
    const items: MaddOut[] = []
    const ks = [...new Set([...entries.keys(), ...(stop !== null ? [stop] : [])])].sort((a, b) => a - b)
    for (const k of ks) {
      const e = entries.get(k)
      const aared = k === stop
      const cls = aared ? 'free' : e!.class
      const scoring = aared ? [2, 4, 6] : e!.scoring
      const ratio = med !== null && med > 0 ? len(k) / med : null
      const count: Record<string, number | null> = {}
      const flagged: Record<string, boolean> = {}
      for (const s of lsets) {
        if (ratio === null) { count[s] = null; flagged[s] = false; continue }
        const cuts = md.preset_cuts?.[s]?.[cls] ?? md.cuts?.[cls] ?? md.preset_cuts?.[s]?.free ?? md.cuts?.free
        const c24 = cuts['2|4']
        let c46 = cuts['4|6']
        if (!(c46 > c24)) c46 = c24
        const n = ratio < c24 ? 2 : ratio < c46 ? 4 : 6
        count[s] = n
        const show = cls === 'lazim' ? lazimShow : maddShow
        flagged[s] = show && !scoring.includes(n)
      }
      items.push({ i: k, class: cls, scoring, aared_at_stop: aared, ratio, count, flagged, ruleClass: cls })
    }
    madd = { short_vowel_median_frames: med, items }
  }
  // step 12: qalqalah
  let qal: EngineResult['qalqalah'] = null
  const qc = ctx.qalqalah
  const qShow = !!qc && canShow(qc.status, 'qalqalah', optIn)
  const aq = heads.attr_qalqalah
  if (qc && spans && aq) {
    qal = []
    for (let k = 0; k < P.length; k++) {
      if (!QALQALAH.has(P[k]) || (k + 1 < P.length && isVowel(P[k + 1]))) continue
      const e = spans[k][2]
      const f0 = e + 2
      const flagged: Record<string, boolean> = {}
      if (f0 >= aq.frames) { for (const s of lsets) flagged[s] = false; qal.push({ i: k, p_burst: null, flagged }); continue }
      const f1 = Math.min(e + 13, aq.frames - 1)
      let sum = 0
      for (let f = f0; f <= f1; f++) sum += aq.values[f * aq.classes + 1] + aq.values[f * aq.classes + 2]
      const p = sum / (f1 - f0 + 1)
      for (const s of lsets) flagged[s] = qShow && p < (qc.preset_tau?.[s] ?? qc.tau)
      qal.push({ i: k, p_burst: p, flagged })
    }
  }
  // step 13: gemination
  let gem: EngineResult['gemination'] = null
  const gc = ctx.gemination
  const gShow = !!gc && canShow(gc.status, 'gemination', optIn)
  const gh = heads.gem
  if (gc && spans && gh) {
    gem = []
    for (const k of input.geminate ?? []) {
      const a = spans[k][1]
      const b = Math.max(spans[k][2], a + 1)
      let sum = 0, n = 0
      for (let f = a; f < b && f < gh.frames; f++) { sum += gh.values[f * gh.classes + 1]; n++ }
      const p = n ? sum / n : 0
      const flagged: Record<string, boolean> = {}
      for (const s of lsets) flagged[s] = gShow && p < (gc.preset_tau?.[s] ?? gc.tau)
      gem.push({ i: k, p_held: p, flagged })
    }
  }
  return {
    path: P, path_word: PW, sites, words: wordsOut, spans, madd, qalqalah: qal, gemination: gem, must_flag: must,
    shown: { sites: siteShow, madd: maddShow, lazim: lazimShow, qalqalah: qShow, gemination: gShow, word: wordShow },
  }
}

/** Step 10: the best path of the units on timing_log_probs; states blank, word 1's units, blank, word 2's units, ..., blank. */
function viterbiSpans(h: Lp, P: number[], PW: number[]): [number, number, number][] {
  const st: number[] = [] // label of each state
  const unitOf: number[] = [] // path index of each state, -1 for a blank
  st.push(BLANK); unitOf.push(-1)
  for (let k = 0; k < P.length; k++) {
    if (k > 0 && PW[k] !== PW[k - 1]) { st.push(BLANK); unitOf.push(-1) }
    st.push(P[k]); unitOf.push(k)
  }
  st.push(BLANK); unitOf.push(-1)
  const S = st.length, T = h.T
  let d = new Float64Array(S).fill(NEG)
  const bp = new Int32Array(S * T).fill(-1)
  d[0] = h.e(0, st[0]); d[1] = h.e(0, st[1])
  for (let t = 1; t < T; t++) {
    const nd = new Float64Array(S).fill(NEG)
    for (let s = 0; s < S; s++) {
      let best = d[s], from = s // stay first
      if (s >= 1 && d[s - 1] > best) { best = d[s - 1]; from = s - 1 } // then move
      if (s >= 2 && unitOf[s] >= 0 && unitOf[s - 1] < 0 && d[s - 2] > best) { best = d[s - 2]; from = s - 2 } // then jump
      if (best === NEG) continue
      nd[s] = best + h.e(t, st[s])
      bp[t * S + s] = from
    }
    d = nd
  }
  // of the two ends the last blank wins a tie
  let s = d[S - 1] >= d[S - 2] ? S - 1 : S - 2
  const path = new Int32Array(T)
  for (let t = T - 1; t >= 0; t--) { path[t] = s; if (t > 0) s = bp[t * S + s] }
  const spans: [number, number, number][] = P.map((_, k) => [k, -1, -1])
  for (let t = 0; t < T; t++) {
    const k = unitOf[path[t]]
    if (k < 0) continue
    if (spans[k][1] < 0) spans[k][1] = t
    spans[k][2] = t + 1
  }
  return spans
}
