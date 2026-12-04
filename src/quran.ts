// Quran text, translations, transliteration, reciters and their audio timing all come from the public
// Quran.com API (v4). Nothing here is written from memory: every word shown is what that API returns.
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
export async function loadSurahAudio(reciter: number, surah: number): Promise<Map<string, AyahAudio>> {
  const out = new Map<string, AyahAudio>()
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

const pageCache = new Map<number, Promise<PageData>>()

export function loadPage(num: number): Promise<PageData> {
  let p = pageCache.get(num)
  if (!p) {
    p = get(
      `${API}/verses/by_page/${num}?mushaf=1&words=true&word_fields=code_v2,text_qpc_hafs,text_uthmani,line_number,page_number&per_page=50&language=en`,
      `page ${num}`,
    ).then((d) => {
      const words: PWord[] = []
      for (const v of d.verses as any[]) {
        const [s, a] = String(v.verse_key).split(':').map(Number)
        for (const w of v.words as any[]) {
          words.push({
            key: v.verse_key, surah: s, ayah: a, type: w.char_type_name,
            code: w.code_v2 ?? '', text: w.text_qpc_hafs ?? w.text_uthmani ?? '', uthmani: w.text_uthmani ?? '',
            translit: w.transliteration?.text ?? null, line: Number(w.line_number), page: Number(w.page_number ?? num),
          })
        }
      }
      return { num, words }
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
  return Number(w?.page_number ?? d.verse?.page_number ?? 1)
}

const tlCache = new Map<string, Promise<Map<string, string>>>()
/** One English translation of every ayah on a mushaf page, keyed by verse key, as plain text. */
export function loadPageTranslations(page: number, translation: number): Promise<Map<string, string>> {
  const k = `${page}:${translation}`
  let p = tlCache.get(k)
  if (!p) {
    p = get(`${API}/verses/by_page/${page}?mushaf=1&translations=${translation}&per_page=50`, 'the translation').then((d) => {
      const out = new Map<string, string>()
      for (const v of d.verses as any[]) {
        const t = (v.translations as any[] | undefined)?.[0]?.text
        if (t) out.set(v.verse_key, plain(t))
      }
      return out
    })
    p.catch(() => tlCache.delete(k))
    tlCache.set(k, p)
  }
  return p
}
