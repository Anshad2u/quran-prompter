// One local record of every word slip, and of the portions learned in Learn mode, kept only in this browser
// (localStorage key `qp.slips`). A later "Daily" review mode reads it. Schema (documented in AGENTS.md):
//
//   { v: 1, slips: SlipRecord[], portions: Record<portionId, Portion> }
//
// A slip is written only from a mistake Tilawa itself confirmed (its `checker` state `confirmed`); nothing here
// judges recitation. Stats never read the slips: they are for review scheduling, not for scoring the reader.

export type SlipMode = 'learn' | 'recite' | 'revise' | 'daily'
/** `hesitation` is part of the schema for later; Tilawa 2.1.0 does not report hesitations, so nothing writes it yet. */
export type SlipKindRec = 'missed' | 'different' | 'extra' | 'skipped' | 'hesitation'

export interface SlipRecord {
  id: string // unique: `${take}:${tilawa checker id}`
  t: number // ms since epoch, when it was recorded
  mode: SlipMode
  surah: number
  ayah: number
  word: number // 1-based word index within the ayah, as Tilawa counts (ayah-end markers not counted)
  kind: SlipKindRec
  portion: string | null // "67:1-3" (surah:fromAyah-toAyah); Recite/Revise: the take's passage; Find my place: null
  step: string | null // Learn: the step or chain target, "67:2:1-67:2:8" (surah:ayah:word-ayah:word); else null
  take: string // one id per take (Learn) or per Recite/Revise take
  expected?: string // Tilawa's `expected` text, when it gave one
}

/** A portion (a Learn session: one surah, an ayah range) the reader finished learning, with a minimal review plan. */
export interface Portion {
  id: string // "67:1-3"
  surah: number
  fromAyah: number
  toAyah: number
  learnedAt: number // ms since epoch, first time it was learned
  lastLearnedAt: number // ms since epoch, latest time Learn finished it
  stage: number // index into REVIEW_DAYS of the next interval
  due: string // local date YYYY-MM-DD of the next review
  reviews: { t: number; clean: boolean }[] // clean = no confirmed slip in the review
  recalledAt?: number // ms epoch: Learn's next-day recall of this portion was done (v1.8)
}

// The old minimal review (1, 3, 7, 14, 30 days) of v1.6. Since v1.7 Daily mode (FSRS, src/cards.ts) schedules reviews;
// `stage`, `due` and `reviews` of a portion are kept as they were and read once, to migrate them into Daily's cards.
export const REVIEW_DAYS = [1, 3, 7, 14, 30]

/** The reader drifted from one place into a similar passage elsewhere (mutashabihat). Read by Daily for Twin cards. */
export interface DriftRecord {
  id: string
  t: number
  mode: SlipMode
  /** Where the reader was (the last word tracked at the intended place). */
  from: { surah: number; ayah: number; word: number }
  /** Where the tracker found them next. */
  to: { surah: number; ayah: number; word: number }
  /** 'relocated': Tilawa's own PositionEvent.relocated (a slot-differing parallel span read as the other copy);
   *  'jump': the locked place jumped elsewhere and the two ayahs share a run of at least 3 words (checked on Quran.com text). */
  source: 'relocated' | 'jump'
}

const KEY = 'qp.slips'
const MAX_SLIPS = 20000

interface Data { v: 1; slips: SlipRecord[]; portions: Record<string, Portion>; drifts?: DriftRecord[] }
const empty = (): Data => ({ v: 1, slips: [], portions: {}, drifts: [] })

function load(): Data {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (d && d.v === 1) return { ...empty(), ...d }
  } catch { /* unreadable: start again */ }
  return empty()
}
let data = load()
function save() {
  if (data.slips.length > MAX_SLIPS) data.slips = data.slips.slice(-MAX_SLIPS)
  try { localStorage.setItem(KEY, JSON.stringify(data)) } catch { /* storage full or blocked */ }
}

export function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function addDays(n: number, from = new Date()) {
  return localDay(new Date(from.getFullYear(), from.getMonth(), from.getDate() + n))
}

export function addSlips(recs: SlipRecord[]) {
  if (!recs.length) return
  const have = new Set(data.slips.map((s) => s.id))
  for (const r of recs) if (!have.has(r.id)) data.slips.push(r)
  save()
}
/** "I said it right": the slips of that take are taken back out. */
export function removeTake(take: string) {
  const n = data.slips.length
  data.slips = data.slips.filter((s) => s.take !== take)
  if (data.slips.length !== n) save()
}
export const allSlips = (): readonly SlipRecord[] => data.slips
export function addDrift(d: DriftRecord) {
  const list = (data.drifts ??= [])
  if (list.some((x) => x.id === d.id)) return
  list.push(d)
  if (list.length > 2000) data.drifts = list.slice(-2000)
  save()
}
export const allDrifts = (): readonly DriftRecord[] => data.drifts ?? []

export function learned(id: string, surah: number, fromAyah: number, toAyah: number) {
  const now = Date.now()
  const p = data.portions[id]
  if (p) { p.lastLearnedAt = now; p.stage = 0; p.due = addDays(REVIEW_DAYS[0]) }
  else data.portions[id] = { id, surah, fromAyah, toAyah, learnedAt: now, lastLearnedAt: now, stage: 0, due: addDays(REVIEW_DAYS[0]), reviews: [] }
  save()
}
/** Learn's next-day recall: the portion was recited once from memory before anything new. */
export function recalled(id: string) {
  const p = data.portions[id]
  if (!p) return
  p.recalledAt = Date.now()
  save()
}
/** A portion learned before today and not yet recalled (the latest, within a week), for Learn's next-day recall. */
export function toRecall(): Portion | null {
  const d = new Date(); d.setHours(0, 0, 0, 0)
  const today = d.getTime()
  const list = Object.values(data.portions).filter((p) => p.lastLearnedAt < today && p.lastLearnedAt > today - 7 * 864e5 && (p.recalledAt ?? 0) < p.lastLearnedAt)
  list.sort((a, b) => b.lastLearnedAt - a.lastLearnedAt)
  return list[0] ?? null
}
export function reviewed(id: string, clean: boolean) {
  const p = data.portions[id]
  if (!p) return
  p.reviews.push({ t: Date.now(), clean })
  if (clean) { p.stage = Math.min(REVIEW_DAYS.length - 1, p.stage + 1); p.due = addDays(REVIEW_DAYS[p.stage]) }
  else { p.stage = 0; p.due = addDays(REVIEW_DAYS[0]) }
  save()
}
export const portions = (): Portion[] => Object.values(data.portions)
export function dueToday(): Portion[] {
  const t = localDay()
  return portions().filter((p) => p.due <= t).sort((a, b) => a.due.localeCompare(b.due) || a.surah - b.surah || a.fromAyah - b.fromAyah)
}
/** For tests and a later Daily mode: everything, as stored. */
export const raw = () => data
export function reloadFromStorage() { data = load() }
