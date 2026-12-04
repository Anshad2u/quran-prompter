// Quran text, translations, transliteration, reciters and their audio timing all come from the public
// Quran.com API (v4). Nothing here is written from memory: every word shown is what that API returns.
const API = 'https://api.quran.com/api/v4'

export interface Chapter {
  id: number
  name: string // transliterated name, e.g. "Al-Fatihah"
  nameArabic: string
  translated: string
  verses: number
}

export interface Word {
  text: string // Uthmani script
  translit: string | null
}

export interface Ayah {
  number: number
  key: string // "1:1"
  words: Word[] // recited words only: the ayah-end marker is left out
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
  }))
}

function plain(html: string): string {
  // the API marks footnotes with <sup foot_note=..>n</sup>; drop them, then any other tag
  const doc = new DOMParser().parseFromString(html.replace(/<sup[^>]*>.*?<\/sup>/g, ''), 'text/html')
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** All ayahs of a surah from `from` to its end, with their words. */
export async function loadAyahs(surah: number, from: number, total: number): Promise<Ayah[]> {
  const out: Ayah[] = []
  const perPage = 50
  let page = Math.floor((from - 1) / perPage) + 1
  const lastPage = Math.ceil(total / perPage)
  for (; page <= lastPage; page++) {
    const d = await get(
      `${API}/verses/by_chapter/${surah}?words=true&word_fields=text_uthmani&per_page=${perPage}&page=${page}&language=en`,
      'the ayahs',
    )
    for (const v of d.verses) {
      if (v.verse_number < from) continue
      out.push({
        number: v.verse_number,
        key: v.verse_key,
        words: (v.words as any[])
          .filter((w) => w.char_type_name === 'word')
          .map((w) => ({ text: w.text_uthmani ?? w.text, translit: w.transliteration?.text ?? null })),
      })
    }
  }
  return out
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

/** One English translation of ayahs `from`..`to` of a surah, keyed by verse key, as plain text. */
export async function loadTranslations(surah: number, from: number, to: number, translation: number): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const perPage = 50
  for (let page = Math.floor((from - 1) / perPage) + 1; page <= Math.ceil(to / perPage); page++) {
    const d = await get(`${API}/verses/by_chapter/${surah}?translations=${translation}&per_page=${perPage}&page=${page}`, 'the translation')
    for (const v of d.verses) {
      const t = (v.translations as any[] | undefined)?.[0]?.text
      if (t && v.verse_number >= from && v.verse_number <= to) out.set(v.verse_key, plain(t))
    }
  }
  return out
}
