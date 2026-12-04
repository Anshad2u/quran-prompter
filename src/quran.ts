// Quran text and word-by-word transliteration come from the public Quran.com API (v4).
// Nothing here is written from memory: every word shown is what that API returns.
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

export async function loadChapters(): Promise<Chapter[]> {
  const r = await fetch(`${API}/chapters?language=en`)
  if (!r.ok) throw new Error(`Could not load the list of surahs (${r.status})`)
  const d = await r.json()
  return d.chapters.map((c: any) => ({
    id: c.id,
    name: c.name_simple,
    nameArabic: c.name_arabic,
    translated: c.translated_name?.name ?? '',
    verses: c.verses_count,
  }))
}

/** All ayahs of a surah from `from` to its end, with their words. */
export async function loadAyahs(surah: number, from: number, total: number): Promise<Ayah[]> {
  const out: Ayah[] = []
  const perPage = 50
  // pages cover ayah 1..total; start at the page that holds `from`
  let page = Math.floor((from - 1) / perPage) + 1
  const lastPage = Math.ceil(total / perPage)
  for (; page <= lastPage; page++) {
    const url = `${API}/verses/by_chapter/${surah}?words=true&word_fields=text_uthmani&per_page=${perPage}&page=${page}&language=en`
    const r = await fetch(url)
    if (!r.ok) throw new Error(`Could not load the ayahs (${r.status})`)
    const d = await r.json()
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
