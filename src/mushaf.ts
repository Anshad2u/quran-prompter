// Drawing one printed-mushaf page (Madani, QCF V2, 15 lines) from Quran.com's page data.
// Following Quran Foundation's documented approach: group words by line_number, draw each word's code_v2
// glyph with that page's own QCF V2 font, draw ayah-end markers with the Uthmanic Hafs font, and fill the
// lines that have no words with the surah name (surah-names font) and the bismillah.
// https://api-docs.quran.foundation/docs/tutorials/fonts/font-rendering
import type { Chapter, PageData, PWord } from './quran.ts'

const CDN = 'https://verses.quran.foundation/fonts/quran'

// the page is laid out at one fixed size and scaled as a whole, so it never reflows
export const PAGE_W = 460
export const PAD_X = 26
export const INNER_W = PAGE_W - 2 * PAD_X
export const ROW_H = 42
export const PAD_TOP = 22
export const PAD_BOTTOM = 30
export const PAGE_H = PAD_TOP + 15 * ROW_H + PAD_BOTTOM
export const FONT_PX = 25

const fontJobs = new Map<number, Promise<boolean>>()
/** Load page n's QCF V2 font once; resolves false when it could not be loaded in time. */
export function loadPageFont(n: number, timeoutMs = 12000): Promise<boolean> {
  let job = fontJobs.get(n)
  if (!job) {
    const face = new FontFace(`p${n}-v2`, `url('${CDN}/hafs/v2/woff2/p${n}.woff2') format('woff2')`, { display: 'block' })
    job = Promise.race([
      face.load().then(() => { document.fonts.add(face); return true }),
      new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs)),
    ]).catch(() => false)
    job.then((ok) => { if (!ok) fontJobs.delete(n) })
    fontJobs.set(n, job)
  }
  return job
}

/** The two single-file fonts: Uthmanic Hafs (ayah-end markers, fallback text) and the surah names. */
export function loadCommonFonts(): Promise<unknown> {
  const add = (family: string, url: string) => {
    const f = new FontFace(family, `url('${url}') format('woff2')`, { display: 'block' })
    return f.load().then(() => { document.fonts.add(f) }).catch(() => {})
  }
  return Promise.all([
    add('UthmanicHafs', `${CDN}/hafs/uthmanic_hafs/UthmanicHafs1Ver18.woff2`),
    add('SurahNames', `${CDN}/surah-names/v1/sura_names.woff2`),
  ])
}

// QCF codes may arrive as HTML character references; decode them without ever parsing markup
const decoder = document.createElement('textarea')
function glyphs(code: string): string {
  if (!code.includes('&')) return code
  decoder.innerHTML = code
  return decoder.value
}

export interface BuiltWord { w: PWord; el: HTMLElement }
export interface BuiltPage {
  num: number
  el: HTMLElement
  words: BuiltWord[] // recited words and ayah-end markers, in reading order
  fontOk: boolean
}

type Row =
  | { type: 'words'; line: number; words: PWord[] }
  | { type: 'name'; line: number; chapter: number }
  | { type: 'bismillah'; line: number; chapter: number }

function rowsOf(p: PageData, chapters: Map<number, Chapter>): Row[] {
  const byLine = new Map<number, PWord[]>()
  for (const w of p.words) {
    if (!byLine.has(w.line)) byLine.set(w.line, [])
    byLine.get(w.line)!.push(w)
  }
  const lineCount = p.num <= 2 ? 8 : 15
  const rows: Row[] = []
  for (let line = 1; line <= lineCount; line++) {
    const ws = byLine.get(line)
    if (ws) { rows.push({ type: 'words', line, words: ws }); continue }
    let next = line + 1
    while (next <= lineCount && !byLine.has(next)) next++
    if (next > lineCount) {
      // the bottom of the page: the name of the surah that starts on the next page
      const last = [...rows].reverse().find((r) => r.type === 'words') as Extract<Row, { type: 'words' }> | undefined
      const ch = last ? last.words[last.words.length - 1].surah + 1 : 1
      rows.push({ type: 'name', line, chapter: Math.min(114, ch) })
      continue
    }
    const ch = byLine.get(next)![0].surah
    const bism = next === line + 1 && !!chapters.get(ch)?.bismillahPre
    rows.push({ type: bism ? 'bismillah' : 'name', line, chapter: ch })
  }
  return rows
}

/** The words of the bismillah as the mushaf prints them (ayah 1:1 on page 1, without its end marker). */
export function bismillahFrom(page1: PageData): PWord[] {
  return page1.words.filter((w) => w.key === '1:1' && w.type === 'word')
}

export function buildPage(
  p: PageData,
  chapters: Map<number, Chapter>,
  bismillah: PWord[] | null,
  fontOk: boolean,
  bismillahFontOk: boolean,
): BuiltPage {
  const el = document.createElement('div')
  el.className = 'mpage' + (p.num <= 2 ? ' opening' : '') + (fontOk ? '' : ' fallback')
  el.dataset.page = String(p.num)
  el.style.setProperty('--pf', `'p${p.num}-v2'`)
  const rowsEl = document.createElement('div')
  rowsEl.className = 'rows'
  const words: BuiltWord[] = []
  for (const r of rowsOf(p, chapters)) {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.line = String(r.line)
    if (r.type === 'words') {
      // lines are justified edge to edge like the printed page; the opening pages and the last line of a
      // surah are centred, as printed
      const last = r.words[r.words.length - 1]
      if (p.num <= 2 || (last.type === 'end' && last.ayah === chapters.get(last.surah)?.verses)) row.classList.add('short')
      for (const w of r.words) {
        const s = document.createElement('span')
        if (w.type === 'end') {
          s.className = 'end'
          s.textContent = w.text
        } else {
          s.className = 'w'
          if (fontOk) s.textContent = glyphs(w.code)
          else s.textContent = w.text
        }
        row.append(s)
        words.push({ w, el: s })
      }
    } else if (r.type === 'name') {
      row.classList.add('head')
      const box = document.createElement('div')
      box.className = 'sname'
      const t = document.createElement('span')
      t.dir = 'ltr'
      t.textContent = `${String(r.chapter).padStart(3, '0')} surah`
      t.setAttribute('aria-label', `Surah ${chapters.get(r.chapter)?.name ?? r.chapter}`)
      box.append(t)
      row.append(box)
    } else {
      row.classList.add('bism', 'short')
      if (bismillah && bismillahFontOk) {
        row.style.setProperty('--pf', "'p1-v2'")
        for (const w of bismillah) {
          const s = document.createElement('span')
          s.className = 'bw'
          s.textContent = glyphs(w.code)
          row.append(s)
        }
      } else {
        const s = document.createElement('span')
        s.className = 'bw text'
        s.textContent = bismillah ? bismillah.map((w) => w.text).join(' ') : 'بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ'
        row.append(s)
      }
    }
    rowsEl.append(row)
  }
  const foot = document.createElement('div')
  foot.className = 'pnum'
  foot.dir = 'ltr'
  foot.textContent = String(p.num)
  el.append(rowsEl, foot)
  return { num: p.num, el, words, fontOk }
}

/**
 * The fallback (plain text, when a page font could not load) can be wider than a printed line:
 * shrink such a line to fit. Needs the page in the document. The QCF lines are drawn to the printed width
 * and are never measured.
 */
export function justify(page: HTMLElement) {
  if (!page.classList.contains('fallback')) return
  for (const row of page.querySelectorAll<HTMLElement>('.row')) {
    if (row.classList.contains('head') || row.classList.contains('bism')) continue
    row.style.fontSize = ''
    let w = 0
    for (const c of row.children) w += (c as HTMLElement).offsetWidth
    if (w > INNER_W) row.style.fontSize = `${Math.floor((21 * INNER_W) / w * 10) / 10}px`
  }
}
