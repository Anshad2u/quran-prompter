// Quran text, translations, transliteration, reciters and their audio timing all come from the public
// Quran.com API (v4). Nothing here is written from memory: every word shown is what that API returns.
import { isEveryAyah, everyAyahUrl } from './reciters.ts'
const API = 'https://api.quran.com/api/v4'

export interface Chapter {
  id: number
  name: string // transliterated name, e.g. "Al-Fatihah"
  nameArabic: string
  translated: string
  verses: number
  bismillahPre: boolean
  pages: [number, number] // first and last mushaf page
}

export interface Reciter {
  id: number
  name: string
}

/** One ayah's audio: its file and, when Quran.com has them, word timings (ms from the start of the file). */
export interface AyahAudio {
  key: string
  url: string
  words: { word: number; from: number; to: number }[] // word = 0-based position among the ayah's words
  /** everyayah.com reciters: no timings from the source; src/timing.ts fills `words` ('tilawa' aligned or 'estimate'). */
  approx?: boolean
  timing?: 'tilawa' | 'estimate'
}

export const TRANSLATIONS = [
  { id: 20, name: 'Saheeh International' },
  { id: 85, name: 'Abdel Haleem' },
]

async function get(url: string, what: string) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`Could not load ${what} (${r.status})`)
  return r.json()
}

export async function loadChapters(): Promise<Chapter[]> {
  const d = await get(`${API}/chapters?language=en`, 'the list of surahs')
  return d.chapters.map((c: any) => ({
    id: c.id,
    name: c.name_simple,
    nameArabic: c.name_arabic,
    translated: c.translated_name?.name ?? '',
    verses: c.verses_count,
    bismillahPre: !!c.bismillah_pre,
    pages: [c.pages?.[0] ?? 1, c.pages?.[1] ?? c.pages?.[0] ?? 1],
  }))
}

function plain(html: string): string {
  // the API marks footnotes with <sup foot_note=..>n</sup>; drop them, then any other tag
  const doc = new DOMParser().parseFromString(html.replace(/<sup[^>]*>.*?<\/sup>/g, ''), 'text/html')
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export async function loadReciters(): Promise<Reciter[]> {
  const d = await get(`${API}/resources/recitations?language=en`, 'the reciters')
  return (d.recitations as any[]).map((r) => ({ id: r.id, name: r.style ? `${r.reciter_name} (${r.style})` : r.reciter_name }))
}

/** Per-ayah audio of a whole surah for one reciter, with word timings where Quran.com has them. */
let chaptersP: Promise<Chapter[]> | null = null
const chaptersOnce = () => { chaptersP ??= loadChapters(); chaptersP.catch(() => { chaptersP = null }); return chaptersP }

export async function loadSurahAudio(reciter: number | string, surah: number): Promise<Map<string, AyahAudio>> {
  const out = new Map<string, AyahAudio>()
  const key = String(reciter)
  if (isEveryAyah(key)) {
    // everyayah.com: one mp3 per ayah, no word timings (src/timing.ts aligns or estimates them)
    const ch = (await chaptersOnce()).find((c) => c.id === surah)
    if (!ch) throw new Error('Could not load the recitation (no such surah)')
    for (let a = 1; a <= ch.verses; a++) out.set(`${surah}:${a}`, { key: `${surah}:${a}`, url: everyAyahUrl(key.slice(3), surah, a), words: [], approx: true })
    return out
  }
  for (let page = 1; ; page++) {
    const d = await get(`${API}/recitations/${reciter}/by_chapter/${surah}?fields=segments&per_page=50&page=${page}`, 'the recitation')
    for (const f of d.audio_files as any[]) {
      const u: string = f.url
      const url = u.startsWith('//') ? `https:${u}` : /^https?:/.test(u) ? u : `https://verses.quran.com/${u}`
      const words = ((f.segments ?? []) as any[])
        .filter((s) => Array.isArray(s) && s.length >= 4 && s[3] > s[2])
        .map((s) => ({ word: Number(s[1]) - 1, from: Number(s[2]), to: Number(s[3]) }))
      out.set(f.verse_key, { key: f.verse_key, url, words })
    }
    if (!d.pagination?.next_page) break
  }
  return out
}

// ---------- the printed Madani mushaf (QCF V2: 604 pages, 15 lines) ----------
// Layout and glyph codes come from Quran.com's API (mushaf=1, word fields code_v2, line_number, page_number);
// each page is drawn with its own QCF V2 font from Quran Foundation's font CDN, as their docs describe:
// https://api-docs.quran.foundation/docs/tutorials/fonts/font-rendering

export interface PWord {
  key: string // "67:1"
  surah: number
  ayah: number
  type: 'word' | 'end' | string
  code: string // QCF V2 glyph code for this page's font
  text: string // QPC Hafs Unicode text (fallback; the ayah-end marker's number)
  uthmani: string
  translit: string | null
  line: number
  page: number
}
export interface PageData { num: number; words: PWord[] }

// Quran.com's `verses/by_page/{n}?mushaf=1` picks its verses by older page boundaries, while each word's own
// `page_number` / `line_number` (the QCF V2 layout) can put a verse on the page before or after (70:40 comes back in
// by_page/570 but its words are on page 569, line 15). So page n is built from the words of by_page n-1, n and n+1
// whose own page_number is n, in verse and word order; a word whose page_number is not n is never drawn on n.
const rawCache = new Map<number, Promise<any[]>>()
function rawPage(num: number): Promise<any[]> {
  let p = rawCache.get(num)
  if (!p) {
    p = get(
      `${API}/verses/by_page/${num}?mushaf=1&words=true&word_fields=code_v2,text_qpc_hafs,text_uthmani,line_number,page_number&per_page=50&language=en`,
      `page ${num}`,
    ).then((d) => d.verses as any[])
    p.catch(() => rawCache.delete(num))
    rawCache.set(num, p)
  }
  return p
}

const pageCache = new Map<number, Promise<PageData>>()

export function loadPage(num: number): Promise<PageData> {
  let p = pageCache.get(num)
  if (!p) {
    const near = [num - 1, num, num + 1].filter((n) => n >= 1 && n <= 604)
    p = Promise.all(near.map(rawPage)).then((lists) => {
      const seen = new Set<string>()
      const picked: { s: number; a: number; pos: number; pw: PWord }[] = []
      for (const verses of lists) {
        for (const v of verses) {
          const [s, a] = String(v.verse_key).split(':').map(Number)
          for (const w of v.words as any[]) {
            if (Number(w.page_number) !== num) continue
            const id = `${v.verse_key}:${w.position}`
            if (seen.has(id)) continue
            seen.add(id)
            picked.push({
              s, a, pos: Number(w.position),
              pw: {
                key: v.verse_key, surah: s, ayah: a, type: w.char_type_name,
                code: w.code_v2 ?? '', text: w.text_qpc_hafs ?? w.text_uthmani ?? '', uthmani: w.text_uthmani ?? '',
                translit: w.transliteration?.text ?? null, line: Number(w.line_number), page: num,
              },
            })
          }
        }
      }
      picked.sort((x, y) => x.s - y.s || x.a - y.a || x.pos - y.pos)
      return { num, words: picked.map((x) => x.pw) }
    })
    p.catch(() => pageCache.delete(num))
    pageCache.set(num, p)
  }
  return p
}

/** The mushaf page (QCF V2) an ayah starts on. */
export async function pageOfAyah(surah: number, ayah: number): Promise<number> {
  const d = await get(`${API}/verses/by_key/${surah}:${ayah}?words=true&word_fields=code_v2,page_number`, 'the page of that ayah')
  const w = (d.verse?.words as any[] | undefined)?.[0]
  const n = Number(w?.page_number)
  if (!n) throw new Error('Could not find the page of that ayah')
  return n
}

const tlRaw = new Map<string, Promise<Map<string, string>>>()
function tlByPage(page: number, translation: number): Promise<Map<string, string>> {
  const k = `${page}:${translation}`
  let p = tlRaw.get(k)
  if (!p) {
    p = get(`${API}/verses/by_page/${page}?mushaf=1&translations=${translation}&per_page=50`, 'the translation').then((d) => {
      const out = new Map<string, string>()
      for (const v of d.verses as any[]) {
        const t = (v.translations as any[] | undefined)?.[0]?.text
        if (t) out.set(v.verse_key, plain(t))
      }
      return out
    })
    p.catch(() => tlRaw.delete(k))
    tlRaw.set(k, p)
  }
  return p
}
/**
 * One English translation of every ayah drawn on mushaf page `page` (by the words' own page_number), keyed by verse
 * key, as plain text. by_page uses older boundaries, so the neighbouring by_page lists are merged in too.
 */
export async function loadPageTranslations(page: number, translation: number): Promise<Map<string, string>> {
  const near = [page, page - 1, page + 1].filter((n) => n >= 1 && n <= 604)
  const maps = await Promise.all(near.map((n) => tlByPage(n, translation)))
  const out = new Map<string, string>()
  for (const m of maps) for (const [k, v] of m) if (!out.has(k)) out.set(k, v)
  return out
}

/** One ayah's words (Uthmani text, ayah-end marker left out) with the mushaf page each word is on (QCF V2). */
export interface AWord { word: number; text: string; page: number; line: number }
const ayahCache = new Map<string, Promise<AWord[]>>()
export function loadAyahWords(surah: number, ayah: number): Promise<AWord[]> {
  const k = `${surah}:${ayah}`
  let p = ayahCache.get(k)
  if (!p) {
    p = get(`${API}/verses/by_key/${k}?words=true&word_fields=text_uthmani,code_v2,page_number,line_number`, `ayah ${k}`).then((d) => {
      const ws = ((d.verse?.words ?? []) as any[]).filter((w) => w.char_type_name === 'word')
      return ws.map((w, i) => ({ word: i + 1, text: String(w.text_uthmani ?? w.text ?? ''), page: Number(w.page_number), line: Number(w.line_number) }))
    })
    p.catch(() => ayahCache.delete(k))
    ayahCache.set(k, p)
  }
  return p
}
