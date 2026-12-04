// Daily mode's cards: short recall prompts built from what the reader learned (Learn portions) and where they slipped
// (the slip store, src/slips.ts), scheduled with FSRS (ts-fsrs, MIT, https://github.com/open-spaced-repetition/ts-fsrs).
// Kept only in this browser: localStorage `qp.daily` (schema in AGENTS.md). Nothing here listens or judges recitation:
// a card's grade comes from src/daily.ts (Tilawa's confirmed marks, the tracked place and timing) or the reader's tap.
//
// Card types (the answer is always a run of words in one surah, the words the reader says):
//   link  the reciter plays the last words of the ayah before; the reader continues into this ayah
//   cold  only the surah name and the ayah number show (surah starts, page starts, a learned portion's first ayah,
//         and a skipped ayah's own card)
//   gap   the reciter plays up to just before the slipped word; the reader says that word and about 3 more
//   twin  mutashabihat: two similar places, each tested (prompt + the words where they part), then the differing
//         words are highlighted
import { DefaultScheduler, Rating } from 'ts-fsrs'
import { loadAyahWords, type AWord } from './quran.ts'
import * as slips from './slips.ts'

export type CardType = 'link' | 'cold' | 'gap' | 'twin'
export type Grade = 1 | 2 | 3 | 4 // Again, Hard, Good, Easy (= ts-fsrs Rating)
export const GRADE_NAME: Record<Grade, string> = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' }
export interface Ref { ayah: number; word: number }
/** Words of one surah, from..to inclusive (1-based words within each ayah, ayah-end markers not counted). */
export interface Span { surah: number; from: Ref; to: Ref }
export interface TwinSide { prompt: Span | null; answer: Span }

export interface DCard {
  id: string // "link:67:2", "cold:67:1", "gap:67:2:5", "twin:2:5:3|31:5:3"
  type: CardType
  surah: number
  ayah: number // the ayah the card is about (link: the ayah continued into)
  word: number // gap: the slipped word; twin: the first differing word on side a; else 1
  answer: Span
  prompt: Span | null // what the reciter plays first; null for cold start
  twin?: { a: TwinSide; b: TwinSide }
  sources: string[] // "portion:67:1-3", "slip:<slip id>", "drift:<drift id>" (the last 20)
  created: number // ms epoch
  availableFrom: string // local day (YYYY-MM-DD) before which a new card is not shown (learned portions: gradual)
  fsrs: Record<string, unknown> // the ts-fsrs card, its Date fields stored as ms (DATE_KEYS)
  due: number // ms epoch: when Daily shows it again (FSRS's due, never earlier than the next local day)
  reps: number
  lapses: number // Again grades + repeat slips at the same spot
  leech: number | null // ms epoch when it was flagged "Relearn in Learn", or null
  log: { t: number; g: Grade; auto: Grade | null; lat: number | null; why: string }[] // the last 30 grades
}
export interface PageFlow { page: number; last: number; log: { t: number; g: Grade; auto: Grade | null }[] }
interface Day { n: number; r: number; sec: number } // new cards introduced, reviews done, seconds in Daily
interface Data {
  v: 1
  cards: Record<string, DCard>
  seen: { t: number; ids: string[] } // slips / drifts already turned into cards (by time, then id at the edge)
  portions: Record<string, number> // portion id -> its lastLearnedAt when its cards were made
  pages: Record<string, PageFlow>
  days: Record<string, Day>
}

const KEY = 'qp.daily'
const DATE_KEYS = ['dueAt', 'lastReviewAt']
export const LEECH_AT = 8
const LOG_MAX = 30
const LINK_PROMPT = 4 // words of the previous ayah the reciter plays on a link card
const LINK_ANSWER = 4 // words of the ayah the reader says on a link card
const GAP_PROMPT = 6 // at most this many words before the slipped word are played
const GAP_MORE = 3 // the slipped word and about 3 more
const COLD_MAX = 12 // a cold start asks for the whole ayah up to this many words, else its first waqf piece

// ---------- settings (this device) ----------
export const settings = {
  get retention() { return clampNum(localStorage.getItem('qp.dRet'), 0.9, 0.7, 0.97) },
  get minutes() { return clampNum(localStorage.getItem('qp.dMin'), 15, 3, 120) },
  get reviews() { return clampNum(localStorage.getItem('qp.dMax'), 30, 5, 300) },
  get newPerDay() { return clampNum(localStorage.getItem('qp.dNew'), 10, 0, 100) },
  set(k: 'retention' | 'minutes' | 'reviews' | 'newPerDay', v: number) {
    localStorage.setItem({ retention: 'qp.dRet', minutes: 'qp.dMin', reviews: 'qp.dMax', newPerDay: 'qp.dNew' }[k], String(v))
    if (k === 'retention') sched = null
  },
}
function clampNum(v: string | null, d: number, lo: number, hi: number) {
  const n = v === null ? d : Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}

// ---------- storage ----------
const empty = (): Data => ({ v: 1, cards: {}, seen: { t: 0, ids: [] }, portions: {}, pages: {}, days: {} })
function load(): Data {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (d && d.v === 1) return { ...empty(), ...d }
  } catch { /* unreadable: start again */ }
  return empty()
}
let data = load()
function save() { try { localStorage.setItem(KEY, JSON.stringify(data)) } catch { /* storage full or blocked */ } }
export function reload() { data = load() }
export const raw = () => data

export function localDay(d = new Date()) { return slips.localDay(d) }
function dayAfter(day: string, n: number) {
  const [y, m, dd] = day.split('-').map(Number)
  return localDay(new Date(y, m - 1, dd + n))
}
function nextDayStart(now = new Date()) { return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() }
function today(): Day { return (data.days[localDay()] ??= { n: 0, r: 0, sec: 0 }) }

// ---------- FSRS ----------
type Sched = Awaited<ReturnType<typeof DefaultScheduler>>
let sched: Promise<Sched> | null = null
function scheduler() {
  // no learning steps: Daily is practised once a day, so an Again comes back the next day (see `due`)
  sched ??= DefaultScheduler({ desiredRetention: settings.retention, enableFuzz: false, enableShortTerm: true, learningSteps: [], relearningSteps: [] })
  return sched
}
function packFsrs(c: Record<string, unknown>) {
  const o: Record<string, unknown> = { ...c }
  for (const k of DATE_KEYS) if (o[k] instanceof Date) o[k] = (o[k] as Date).getTime()
  return o
}
function unpackFsrs(o: Record<string, unknown>) {
  const c: Record<string, unknown> = { ...o }
  for (const k of DATE_KEYS) if (typeof c[k] === 'number') c[k] = new Date(c[k] as number)
  return c
}
async function freshFsrs(now: Date) { return packFsrs((await scheduler()).newCard({ now }) as any) }

/** Apply a grade with FSRS at `when`; the card is shown again no earlier than the next local day. */
async function applyGrade(c: DCard, g: Grade, when: Date) {
  const s = await scheduler()
  const r = s.review({ card: unpackFsrs(c.fsrs) as any, grade: g as unknown as Rating, now: when } as any)
  c.fsrs = packFsrs(r.card as any)
  const fsrsDue = (r.card as any).dueAt instanceof Date ? (r.card as any).dueAt.getTime() : when.getTime() + 864e5
  c.due = Math.max(fsrsDue, nextDayStart(when))
  c.reps++
  if (g === 1) c.lapses++
  if (c.lapses >= LEECH_AT && !c.leech) c.leech = when.getTime()
}

// ---------- ayah text (Quran.com) ----------
const words = (s: number, a: number) => loadAyahWords(s, a)
async function ayahLen(s: number, a: number) { return (await words(s, a)).length }
/** Whether ayah a starts a mushaf page (its first word is on another page than the last word of ayah a-1). */
async function startsPage(s: number, a: number) {
  if (a <= 1) return true
  const [cur, prev] = await Promise.all([words(s, a), words(s, a - 1)])
  return !!cur[0] && !!prev.length && cur[0].page !== prev[prev.length - 1].page
}
const WAQF = /[\u06D6-\u06DC]/
/** Last word of a cold start's answer: the whole ayah when short, else its first piece ending at a waqf mark. */
function coldEnd(ws: AWord[]) {
  if (ws.length <= COLD_MAX) return ws.length
  for (let i = 2; i < ws.length - 2; i++) if (WAQF.test(ws[i].text)) return i + 1
  return Math.min(ws.length, 6)
}

// ---------- making cards ----------
const span = (surah: number, fa: number, fw: number, ta: number, tw: number): Span => ({ surah, from: { ayah: fa, word: fw }, to: { ayah: ta, word: tw } })
async function linkSpans(s: number, a: number): Promise<{ prompt: Span; answer: Span }> {
  const pn = await ayahLen(s, a - 1), n = await ayahLen(s, a)
  return { prompt: span(s, a - 1, Math.max(1, pn - LINK_PROMPT + 1), a - 1, pn), answer: span(s, a, 1, a, Math.min(n, LINK_ANSWER)) }
}
async function gapSpans(s: number, a: number, w: number): Promise<{ prompt: Span; answer: Span }> {
  const n = await ayahLen(s, a)
  let ta = a, tw = Math.min(n, w + GAP_MORE)
  // fewer than 2 words left in the ayah: run on into the next one
  if (n - w < 1) { const nn = await ayahLen(s, a + 1).catch(() => 0); if (nn) { ta = a + 1; tw = Math.min(nn, GAP_MORE - (n - w)) } }
  return { prompt: span(s, a, Math.max(1, w - GAP_PROMPT), a, w - 1), answer: span(s, a, w, ta, tw) }
}
function blank(id: string, type: CardType, surah: number, ayah: number, word: number, answer: Span, prompt: Span | null, fsrs: Record<string, unknown>, avail: string): DCard {
  return { id, type, surah, ayah, word, answer, prompt, sources: [], created: Date.now(), availableFrom: avail, fsrs, due: 0, reps: 0, lapses: 0, leech: null, log: [] }
}
function addSource(c: DCard, src: string) { if (!c.sources.includes(src)) { c.sources.push(src); if (c.sources.length > 20) c.sources = c.sources.slice(-20) } }

/** Create the card `id` if it does not exist yet; if it does and this is a slip, that is a lapse of the same card. */
async function upsert(make: () => Promise<DCard>, id: string, src: string, at: number, slip: boolean) {
  const have = data.cards[id]
  if (!have) {
    const c = await make()
    addSource(c, src)
    data.cards[id] = c
    return c
  }
  if (have.sources.includes(src)) return have
  addSource(have, src)
  if (slip) {
    // a repeat slip at the same spot: a lapse of this card (FSRS Again when it has been reviewed before the slip)
    const last = Number(have.fsrs.lastReviewAt ?? 0)
    if (have.reps > 0 && at > last) await applyGrade(have, 1, new Date(at))
    else { have.lapses++; if (have.lapses >= LEECH_AT && !have.leech) have.leech = at }
    if (have.availableFrom > localDay(new Date(at))) have.availableFrom = localDay(new Date(at))
    have.log.push({ t: at, g: 1, auto: null, lat: null, why: 'slip' })
    if (have.log.length > LOG_MAX) have.log = have.log.slice(-LOG_MAX)
  }
  return have
}

async function cardLink(s: number, a: number, src: string, at: number, slip: boolean, avail: string, fromWord?: Ref) {
  if (a <= 1) return cardCold(s, 1, src, at, slip, avail)
  const id = `link:${s}:${a}`
  const c = await upsert(async () => {
    const { prompt, answer } = await linkSpans(s, a)
    return blank(id, 'link', s, a, 1, answer, prompt, await freshFsrs(new Date(at)), avail)
  }, id, src, at, slip)
  // a missed ayah end: the answer starts at the missed word in the ayah before, and the prompt is the words before it
  if (fromWord && (fromWord.ayah < c.answer.from.ayah || (fromWord.ayah === c.answer.from.ayah && fromWord.word < c.answer.from.word))) {
    c.answer.from = { ...fromWord }
    c.prompt = fromWord.word > 1 ? span(s, fromWord.ayah, Math.max(1, fromWord.word - LINK_PROMPT), fromWord.ayah, fromWord.word - 1) : (await linkSpans(s, fromWord.ayah).catch(() => null))?.prompt ?? null
  }
  return c
}
async function cardCold(s: number, a: number, src: string, at: number, slip: boolean, avail: string) {
  const id = `cold:${s}:${a}`
  return upsert(async () => {
    const ws = await words(s, a)
    return blank(id, 'cold', s, a, 1, span(s, a, 1, a, coldEnd(ws)), null, await freshFsrs(new Date(at)), avail)
  }, id, src, at, slip)
}
async function cardGap(s: number, a: number, w: number, src: string, at: number, slip: boolean, avail: string) {
  if (w <= 1) return cardLink(s, a, src, at, slip, avail)
  const id = `gap:${s}:${a}:${w}`
  return upsert(async () => {
    const { prompt, answer } = await gapSpans(s, a, w)
    return blank(id, 'gap', s, a, w, answer, prompt, await freshFsrs(new Date(at)), avail)
  }, id, src, at, slip)
}

/** A slip, mapped to its card(s). */
async function fromSlip(r: slips.SlipRecord) {
  const src = `slip:${r.id}`, at = r.t, day = localDay(new Date(r.t))
  const { surah: s, ayah: a, word: w } = r
  const n = await ayahLen(s, a)
  if (r.kind === 'skipped' && w <= 1) {
    // a skipped ayah: the way into it (link, or cold start at a surah start) and the ayah on its own (cold start)
    await cardLink(s, a, src, at, true, day)
    if (a > 1) await cardCold(s, a, src, at, true, day)
    return
  }
  if (w <= 1) {
    // a forgotten ayah start: a cold start at a surah or page start, otherwise the link from the ayah before
    if (a === 1 || (await startsPage(s, a))) await cardCold(s, a, src, at, true, day)
    else await cardLink(s, a, src, at, true, day)
    return
  }
  if (n >= 4 && w >= n - 1 && r.kind !== 'extra') {
    // a missed ayah end: the link into the next ayah, answered from the missed word (a gap at the surah's last ayah)
    const next = await ayahLen(s, a + 1).catch(() => 0)
    if (next) { await cardLink(s, a + 1, src, at, true, day, { ayah: a, word: w }); return }
  }
  await cardGap(s, a, w, src, at, true, day)
}

// ---------- twins (mutashabihat) ----------
const norm = (t: string) => t.normalize('NFKD')
  .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
  .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647').replace(/\s+/g, '')
/** Longest common subsequence of two word lists: index pairs. */
export function lcs(a: string[], b: string[]): [number, number][] {
  const m = a.length, n = b.length
  const L = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: [number, number][] = []
  for (let i = 0, j = 0; i < m && j < n; ) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++ } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++
  }
  return out
}
function longestRun(a: string[], b: string[]) {
  let best = 0
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    let k = 0
    while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++
    best = Math.max(best, k)
  }
  return best
}
/** Two ayahs are "similar" for a twin card when they share a run of at least 3 words, or most of their words. */
export async function similar(x: { surah: number; ayah: number }, y: { surah: number; ayah: number }) {
  const [a, b] = await Promise.all([words(x.surah, x.ayah), words(y.surah, y.ayah)])
  const na = a.map((w) => norm(w.text)), nb = b.map((w) => norm(w.text))
  const run = longestRun(na, nb)
  const common = lcs(na, nb).length
  return { ok: run >= 3 || (common >= 2 && common / Math.max(na.length, nb.length) >= 0.6), run, common, na, nb }
}
/** The words of ayah x that are not in the other ayah (1-based), for highlighting after a twin card. */
export async function differing(x: { surah: number; ayah: number }, y: { surah: number; ayah: number }) {
  const [a, b] = await Promise.all([words(x.surah, x.ayah), words(y.surah, y.ayah)])
  const na = a.map((w) => norm(w.text)), nb = b.map((w) => norm(w.text))
  const pairs = lcs(na, nb)
  const inA = new Set(pairs.map((p) => p[0])), inB = new Set(pairs.map((p) => p[1]))
  return { a: na.map((_, i) => i + 1).filter((i) => !inA.has(i - 1)), b: nb.map((_, i) => i + 1).filter((i) => !inB.has(i - 1)) }
}

async function spanText(sp: Span) {
  const out: string[] = []
  for (let a = sp.from.ayah; a <= sp.to.ayah; a++) for (const w of await words(sp.surah, a)) {
    if ((a > sp.from.ayah || w.word >= sp.from.word) && (a < sp.to.ayah || w.word <= sp.to.word)) out.push(norm(w.text))
  }
  return out.join(' ')
}
async function fromDrift(d: slips.DriftRecord) {
  const x = d.from, y = d.to
  if (x.surah === y.surah && x.ayah === y.ayah) return
  const sim = await similar(x, y)
  if (!sim.ok) return // not a similar passage: an intentional move, not a drift
  // where the two ayahs part: the first word after x's place that the other ayah does not share in order
  const pairs = lcs(sim.na, sim.nb)
  const ax = Math.min(sim.na.length, Math.max(1, x.word))
  const pairAt = pairs.filter((p) => p[0] < ax).pop()
  const by = pairAt ? pairAt[1] + 1 : Math.max(1, y.word - 1) // the matching word on the other side
  const side = async (s: number, a: number, w: number, n: number): Promise<TwinSide> => {
    const from = Math.min(n, w + 1 > n ? w : w + 1)
    const g = await gapSpans(s, a, from).catch(() => null)
    if (from <= 1 || !g) { const l = a > 1 ? await linkSpans(s, a) : null; return { prompt: l?.prompt ?? null, answer: span(s, a, 1, a, Math.min(n, LINK_ANSWER)) } }
    return g
  }
  let A = await side(x.surah, x.ayah, ax, sim.na.length)
  let B = await side(y.surah, y.ayah, by, sim.nb.length)
  // the same words in both places (e.g. 2:5 and 31:5): only what comes before tells them apart, so each side is
  // cued with the end of the ayah before it and answered from the ayah's start
  const text = async (sd: TwinSide) => (await Promise.all([sd.prompt, sd.answer].filter(Boolean).map((sp) => spanText(sp!)))).join(' ')
  if ((await text(A)) === (await text(B)) && x.ayah > 1 && y.ayah > 1) {
    const la = await linkSpans(x.surah, x.ayah), lb = await linkSpans(y.surah, y.ayah)
    A = { prompt: la.prompt, answer: span(x.surah, x.ayah, 1, x.ayah, Math.min(sim.na.length, LINK_ANSWER + 2)) }
    B = { prompt: lb.prompt, answer: span(y.surah, y.ayah, 1, y.ayah, Math.min(sim.nb.length, LINK_ANSWER + 2)) }
  }
  const ka = `${x.surah}:${x.ayah}:${A.answer.from.word}`, kb = `${y.surah}:${y.ayah}:${B.answer.from.word}`
  const id = `twin:${[ka, kb].sort().join('|')}`
  const day = localDay(new Date(d.t))
  await upsert(async () => {
    const c = blank(id, 'twin', x.surah, x.ayah, A.answer.from.word, A.answer, A.prompt, await freshFsrs(new Date(d.t)), day)
    c.twin = { a: A, b: B }
    return c
  }, id, `drift:${d.id}`, d.t, true)
}

// ---------- learned portions ----------
async function fromPortion(p: slips.Portion) {
  const src = `portion:${p.id}`
  const learnedDay = localDay(new Date(p.learnedAt))
  const first = dayAfter(learnedDay, 1)
  // the portion's first ayah as a cold start; the old v1.6 review (if any) carries over: it becomes the card's history
  const cold = await cardCold(p.surah, p.fromAyah, src, p.learnedAt, false, first)
  if (cold.reps === 0 && p.reviews.length) {
    for (const r of [...p.reviews].sort((a, b) => a.t - b.t)) {
      await applyGrade(cold, r.clean ? 3 : 1, new Date(r.t))
      cold.log.push({ t: r.t, g: r.clean ? 3 : 1, auto: null, lat: null, why: 'migrated from Learn review' })
    }
  } else if (cold.reps === 0 && p.due && p.due > cold.availableFrom) cold.availableFrom = p.due
  // a link card for each ayah transition inside it, introduced gradually: two new ones a day from the day after
  for (let a = p.fromAyah + 1, k = 0; a <= p.toAyah; a++, k++) {
    await cardLink(p.surah, a, src, p.learnedAt, false, dayAfter(first, Math.floor(k / 2)))
  }
  // learned again after it was flagged: the flag on its cards is lifted
  for (const c of Object.values(data.cards)) {
    if (c.leech && c.surah === p.surah && c.ayah >= p.fromAyah && c.ayah <= p.toAyah && p.lastLearnedAt > c.leech) { c.leech = null; c.lapses = 0 }
  }
}

// ---------- sync: slip store -> cards ----------
let syncing: Promise<void> | null = null
/** Turn new learned portions, slips and drifts into cards (idempotent: the same spot never makes a second card). */
export function sync(): Promise<void> {
  syncing ??= (async () => {
    slips.reloadFromStorage()
    for (const p of slips.portions()) {
      if (data.portions[p.id] === p.lastLearnedAt) continue
      try { await fromPortion(p); data.portions[p.id] = p.lastLearnedAt } catch (e) { console.warn('Daily: portion', p.id, e) }
    }
    const fresh = (x: { t: number; id: string }) => x.t > data.seen.t || (x.t === data.seen.t && !data.seen.ids.includes(x.id))
    type Item = { t: number; id: string; run: () => Promise<void> }
    const items: Item[] = [
      ...slips.allSlips().filter(fresh).map((r) => ({ t: r.t, id: r.id, run: () => fromSlip(r) })),
      ...slips.allDrifts().filter(fresh).map((d) => ({ t: d.t, id: d.id, run: () => fromDrift(d) })),
    ].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id))
    for (const it of items) {
      try { await it.run() } catch (e) { console.warn('Daily: could not make a card for', it.id, e); break }
      if (it.t > data.seen.t) data.seen = { t: it.t, ids: [it.id] }
      else data.seen.ids.push(it.id)
    }
    // a slip taken back ("I said it right" in Learn) before its card was ever reviewed: the card goes too
    const live = new Set(slips.allSlips().map((r) => `slip:${r.id}`))
    for (const c of Object.values(data.cards)) {
      if (c.reps === 0 && c.sources.length && c.sources.every((s) => s.startsWith('slip:') && !live.has(s))) delete data.cards[c.id]
    }
    save()
  })().finally(() => { syncing = null })
  return syncing
}

// ---------- today's queue ----------
const isNew = (c: DCard) => c.reps === 0
export function cards(): DCard[] { return Object.values(data.cards) }
export function leeches(): DCard[] { return cards().filter((c) => c.leech).sort((a, b) => a.surah - b.surah || a.ayah - b.ayah) }

/** The cards today's Daily session shows, in order: due reviews and new cards (within the limits), interleaved by surah. */
export function queue(now = Date.now()): DCard[] {
  const t = localDay(new Date(now))
  const d = data.days[t] ?? { n: 0, r: 0, sec: 0 }
  const active = cards().filter((c) => !c.leech)
  const reviews = active.filter((c) => !isNew(c) && c.due <= now).sort((a, b) => a.due - b.due)
  const newOk = Math.max(0, settings.newPerDay - d.n)
  // new cards: slips first (most recent spot first), then learned portions in reading order
  const fresh = active.filter((c) => isNew(c) && c.availableFrom <= t)
    .sort((a, b) => Number(b.sources.some((s) => !s.startsWith('portion:'))) - Number(a.sources.some((s) => !s.startsWith('portion:'))) || a.surah - b.surah || a.ayah - b.ayah || a.word - b.word)
    .slice(0, newOk)
  const room = Math.max(0, settings.reviews - d.r)
  return interleave([...reviews, ...fresh]).slice(0, room)
}
/** Round-robin across surahs, keeping each surah's own order. */
function interleave(list: DCard[]): DCard[] {
  const by = new Map<number, DCard[]>()
  for (const c of list) { const l = by.get(c.surah) ?? []; l.push(c); by.set(c.surah, l) }
  const lanes = [...by.values()]
  const out: DCard[] = []
  for (let i = 0; out.length < list.length; i++) for (const l of lanes) if (l[i]) out.push(l[i])
  return out
}
export const dueCount = () => queue().length
/** Cards that will be due by the end of tomorrow (reviews, plus new cards available by then, within the new limit). */
export function dueTomorrow(): number {
  const end = nextDayStart(new Date(nextDayStart()))
  const tm = localDay(new Date(nextDayStart()))
  const active = cards().filter((c) => !c.leech)
  const rev = active.filter((c) => !isNew(c) && c.due < end).length
  const nw = Math.min(settings.newPerDay, active.filter((c) => isNew(c) && c.availableFrom <= tm).length)
  return Math.min(settings.reviews, rev + nw)
}

/** Record a grade (the voice grade, or the reader's override). Returns the card as it is now. */
export async function grade(id: string, g: Grade, auto: Grade | null, lat: number | null, why: string, now = new Date()) {
  const c = data.cards[id]
  if (!c) return null
  const wasNew = isNew(c)
  await applyGrade(c, g, now)
  c.log.push({ t: now.getTime(), g, auto, lat, why })
  if (c.log.length > LOG_MAX) c.log = c.log.slice(-LOG_MAX)
  const d = today()
  d.r++
  if (wasNew) d.n++
  save()
  return c
}
export function addSeconds(sec: number) { if (sec > 0) { today().sec += sec; save() } }
export const secondsToday = () => (data.days[localDay()]?.sec ?? 0)
export const reviewsToday = () => (data.days[localDay()]?.r ?? 0)

/** Lift a "Relearn in Learn" flag by hand (for example after relearning outside the app). */
export function unflag(id: string) { const c = data.cards[id]; if (c) { c.leech = null; c.lapses = 0; save() } }

// ---------- page flow: one learned page a day, in rotation ----------
/** The learned ayahs of each mushaf page (a page is "learned" where its ayahs are in a learned portion). */
export async function learnedPages(): Promise<{ page: number; surah: number; fromAyah: number; toAyah: number }[]> {
  const out = new Map<number, { page: number; surah: number; fromAyah: number; toAyah: number }>()
  for (const p of slips.portions()) {
    for (let a = p.fromAyah; a <= p.toAyah; a++) {
      const ws = await words(p.surah, a).catch(() => [] as AWord[])
      if (!ws.length) continue
      const pg = ws[0].page
      const have = out.get(pg)
      if (!have) out.set(pg, { page: pg, surah: p.surah, fromAyah: a, toAyah: a })
      else if (have.surah === p.surah && a === have.toAyah + 1) have.toAyah = a
    }
  }
  return [...out.values()].sort((a, b) => a.page - b.page)
}
/** The page to recite today: the learned page done longest ago (never done first). */
export async function nextPage() {
  const pages = await learnedPages()
  if (!pages.length) return null
  return pages.sort((a, b) => (data.pages[a.page]?.last ?? 0) - (data.pages[b.page]?.last ?? 0) || a.page - b.page)[0]
}
export function pageDone(page: number, g: Grade, auto: Grade | null) {
  const p = (data.pages[page] ??= { page, last: 0, log: [] })
  p.last = Date.now()
  p.log.push({ t: p.last, g, auto })
  if (p.log.length > LOG_MAX) p.log = p.log.slice(-LOG_MAX)
  save()
}
export const pageFlows = () => Object.values(data.pages)

// ---------- stats (a learning aid: what is due and how memory is holding, never a score of the person) ----------
export function summary() {
  const all = cards()
  const week = Date.now() - 7 * 864e5
  let r7 = 0
  for (const c of all) for (const l of c.log) if (l.t >= week && l.why !== 'slip' && !l.why.startsWith('migrated')) r7++
  return {
    cards: all.length,
    newCards: all.filter(isNew).length,
    due: dueCount(),
    tomorrow: dueTomorrow(),
    leeches: all.filter((c) => c.leech).length,
    reviewsWeek: r7,
    pages: Object.keys(data.pages).length,
  }
}
