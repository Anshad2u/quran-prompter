// Practice stats, kept only in this browser (localStorage). They count time and the place the reader
// reached, nothing else: never whether the recitation was right. No mistakes, scores or accuracy.

const KEY = 'qp.stats'
export const STREAK_MIN_SEC = 60 // a day counts towards the streak once there is a minute of practice

interface Day { r: number; l: number } // seconds with Recite listening / with Listen playing
interface Data {
  v: 1
  days: Record<string, Day> // local date YYYY-MM-DD
  ayahs: string[] // "67:3": ayahs the reader's place reached while reciting
  pages: number[] // mushaf pages the reader's place reached while reciting
  surahs: Record<string, string> // surah -> last local date it was practised (Recite or Listen)
  revise: number // Recite sessions started with Revise on
}

const empty = (): Data => ({ v: 1, days: {}, ayahs: [], pages: [], surahs: {}, revise: 0 })
function load(): Data {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (d && d.v === 1) return { ...empty(), ...d }
  } catch { /* unreadable: start again */ }
  return empty()
}
let data = load()
const ayahSet = new Set(data.ayahs)
const pageSet = new Set(data.pages)
let dirty = false
let saveTimer = 0

export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function today(): Day { const k = dayKey(); return (data.days[k] ??= { r: 0, l: 0 }) }

export function save() {
  clearTimeout(saveTimer)
  if (!dirty) return
  dirty = false
  data.ayahs = [...ayahSet]
  data.pages = [...pageSet]
  try { localStorage.setItem(KEY, JSON.stringify(data)) } catch { /* storage full or blocked */ }
}
function later() { dirty = true; clearTimeout(saveTimer); saveTimer = window.setTimeout(save, 4000) }

/** Add seconds of practice: 'recite' while the microphone is following, 'listen' while a reciter plays. */
export function addTime(kind: 'recite' | 'listen', sec: number) {
  if (!(sec > 0)) return
  const d = today()
  if (kind === 'recite') d.r += sec; else d.l += sec
  later()
}

/** The reader's place reached this ayah (on this page) while reciting. Position only. */
export function reached(surah: number, ayah: number, page: number) {
  const k = `${surah}:${ayah}`
  if (!ayahSet.has(k)) { ayahSet.add(k); later() }
  if (!pageSet.has(page)) { pageSet.add(page); later() }
  practised(surah)
}

/** A surah was practised today (recited or listened to). */
export function practised(surah: number) {
  const k = String(surah), t = dayKey()
  if (data.surahs[k] !== t) { data.surahs[k] = t; later() }
}

export function reviseSession() { data.revise++; later(); save() }

export function reset() {
  data = empty(); ayahSet.clear(); pageSet.clear()
  try { localStorage.removeItem(KEY) } catch { /* nothing to remove */ }
}

export interface Summary {
  todaySec: number
  weekSec: number // the last 7 days, today included
  week: { key: string; label: string; sec: number }[] // oldest first
  streak: number
  ayahs: number
  pages: number
  listenSec: number
  revise: number
  surahs: { surah: number; last: string }[] // most recent first
}

export function summary(): Summary {
  const tot = (k: string) => { const d = data.days[k]; return d ? d.r + d.l : 0 }
  const week: Summary['week'] = []
  const now = new Date()
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const key = dayKey(d)
    week.push({ key, label: i === 0 ? 'Today' : d.toLocaleDateString('en', { weekday: 'short' }), sec: tot(key) })
  }
  // consecutive days with practice, up to today (or yesterday, when today has none yet)
  let streak = 0
  for (let i = tot(dayKey(now)) >= STREAK_MIN_SEC ? 0 : 1; ; i++) {
    const k = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i))
    if (tot(k) >= STREAK_MIN_SEC) streak++
    else break
  }
  return {
    todaySec: tot(dayKey(now)),
    weekSec: week.reduce((s, d) => s + d.sec, 0),
    week,
    streak,
    ayahs: ayahSet.size,
    pages: pageSet.size,
    listenSec: Object.values(data.days).reduce((s, d) => s + d.l, 0),
    revise: data.revise,
    surahs: Object.entries(data.surahs).map(([s, last]) => ({ surah: Number(s), last })).sort((a, b) => b.last.localeCompare(a.last) || a.surah - b.surah),
  }
}
