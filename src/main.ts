import './style.css'
import { TajweedClient } from '@quran-lab/tajweedformer'
import {
  loadChapters, loadReciters, loadSurahAudio, loadPage, pageOfAyah, loadPageTranslations, TRANSLATIONS,
  type Chapter, type AyahAudio, type PWord,
} from './quran.ts'
import {
  buildPage, justify, loadPageFont, loadCommonFonts, bismillahFrom, PAGE_W, PAGE_H, type BuiltPage,
} from './mushaf.ts'
import { Follower, type Unit } from './follow.ts'
import * as stats from './stats.ts'

// The SDK hears the recitation and reports what it heard. Quran Prompter only uses that to follow
// the reader's place on the mushaf page: it shows no mistakes, scores or verdicts. Memorization mode reveals
// words by that same place only. The reciter playback ("Listen") lights words by Quran.com's own audio
// timings and never runs while the microphone is listening.

type Client = Awaited<ReturnType<typeof TajweedClient.create>>
type Model = Awaited<ReturnType<Client['model']>>
type Session = Awaited<ReturnType<Model['listen']>>

const APP_VERSION = '1.4.0'
const KEY = import.meta.env.VITE_QURANLAB_KEY as string | undefined
const params = new URLSearchParams(location.search)
const SAMPLE_MODE = import.meta.env.DEV && params.has('quranlab-sample')
// development only: ?quranlab-sample=follow feeds the model's first sample clip through the follow screen instead of the microphone
const SAMPLE_FOLLOW = SAMPLE_MODE && params.get('quranlab-sample') === 'follow'
const SILENCE_MS = 2500 // a take ends after this much quiet following speech; the app then listens again
const LAST_PAGE = 604
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

// ---------- saved settings and place (this device only) ----------
const store = {
  num(k: string, d: number) { const v = localStorage.getItem(k); return v === null ? d : Number(v) },
  bool(k: string, d: boolean) { const v = localStorage.getItem(k); return v === null ? d : v === '1' },
  set(k: string, v: number | boolean | string) { localStorage.setItem(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)) },
}
const prefs = {
  translit: store.bool('qp.translit', false),
  translation: store.bool('qp.tl', false),
  translationId: store.num('qp.tlId', 20),
  memorize: store.bool('qp.memo', false),
  reciter: store.num('qp.reciter', 7),
  // 'page': the 15-line mushaf page; 'flow': ayah by ayah in large text with inline translation
  view: (localStorage.getItem('qp.view') === 'flow' ? 'flow' : 'page') as 'page' | 'flow',
  size: store.num('qp.size', innerWidth < 520 ? 40 : 52), // flowing view text size, px
  // 'pick': the reader picks a passage and Quran Lab follows it; 'find': Tilawa finds the place from anywhere
  source: (localStorage.getItem('qp.src') === 'find' ? 'find' : 'pick') as 'pick' | 'find',
}
type Last = { surah: number; ayah: number; page?: number }
function readLast(): Last | null {
  try { const v = JSON.parse(localStorage.getItem('qp.last') ?? 'null'); return v && v.surah ? v : null } catch { return null }
}
function saveLast(l: Last) { localStorage.setItem('qp.last', JSON.stringify(l)) }

// small line icons drawn for this app (24px grid, stroke = currentColor)
const ico = (d: string, s = 26) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON = {
  mic: ico('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  stop: ico('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>'),
  listen: ico('<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>'),
  pause: ico('<path d="M9 6v12M15 6v12"/>'),
  gear: ico('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  back: ico('<path d="M15 6l-6 6 6 6"/>'),
  left: ico('<path d="M15 5l-7 7 7 7"/>', 22),
  right: ico('<path d="M9 5l7 7-7 7"/>', 22),
  chart: ico('<path d="M4 20h16"/><rect x="5.5" y="12" width="3" height="6" rx="1"/><rect x="10.5" y="7" width="3" height="11" rx="1"/><rect x="15.5" y="3.5" width="3" height="14.5" rx="1"/>', 24),
  revise: ico('<path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z"/><path d="M4 20 20 4"/>'),
  chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
}
const NOTE = "Automatic following can be wrong and doesn't replace a qualified teacher."

$('#app').innerHTML = `
<header id="top" class="chrome top">
  <div class="bar">
    <img class="logo" src="${import.meta.env.BASE_URL}icon-192.png" alt="" width="30" height="30">
    <button id="where" class="where" aria-haspopup="dialog" aria-controls="pickSheet" disabled>
      <span class="where-main"><b id="whereName">Loading…</b>${ICON.chevron}</span>
      <span id="whereSub" class="where-sub">Quran Prompter</span>
    </button>
    <button id="statsBtn" class="iconbtn" aria-haspopup="dialog" aria-controls="statsSheet" aria-label="Practice stats" title="Practice stats">${ICON.chart}</button>
    <button id="moreBtn" class="iconbtn" aria-haspopup="dialog" aria-controls="settingsSheet" aria-label="Settings" title="Settings">${ICON.gear.replace('width="26" height="26"', 'width="24" height="24"')}</button>
  </div>
  <div id="status" class="status" role="status" aria-live="polite"></div>
  <div id="progress" class="progress" hidden><div></div></div>
</header>

<div id="live" class="live" aria-hidden="true"><i></i><span></span></div>

<main id="stage" class="stage">
  <button id="pgPrev" class="edge chrome prev" aria-label="Previous page" title="Previous page (→)">${ICON.right}</button>
  <div id="frameWrap" class="frame-wrap"><div id="frame" class="frame" dir="rtl" lang="ar"><p class="loading" dir="ltr">Loading the mushaf…</p></div></div>
  <button id="pgNext" class="edge chrome next" aria-label="Next page" title="Next page (←)">${ICON.left}</button>
</main>

<section id="flowWrap" class="flow-wrap" hidden>
  <button id="flowPrev" class="pill flow-prev" dir="ltr">Previous page</button>
  <div id="flow" class="flow" dir="rtl" lang="ar"></div>
  <div id="flowEnd" class="flow-end" aria-hidden="true"></div>
</section>

<section id="aux" class="aux" aria-live="polite" hidden>
  <div class="aux-key" id="auxKey"></div>
  <p id="auxTr" class="aux-tr" dir="ltr" lang="en"></p>
  <p id="auxTl" class="aux-tl" dir="ltr" lang="en"></p>
</section>
<p id="srAyah" class="sr-only" lang="ar" dir="rtl" aria-live="off"></p>

<div id="firstNote" class="first-note" hidden><span>${NOTE}</span><button id="firstNoteX" class="iconbtn small" aria-label="Dismiss">✕</button></div>
<div class="page-foot"></div>

<nav id="dock" class="chrome dock" aria-label="Prompter controls">
  <div class="controls">
    <button id="play" class="ctl" disabled aria-label="Listen to a reciter" aria-keyshortcuts="L">${ICON.listen}<span>Listen</span></button>
    <button id="start" class="ctl main" disabled aria-label="Recite" aria-keyshortcuts="Space">${ICON.mic}<span>Recite</span></button>
    <button id="revise" class="ctl" aria-pressed="false" aria-keyshortcuts="R" aria-label="Revise: hide the words until you reach them">${ICON.revise}<span>Revise</span></button>
  </div>
</nav>

<div id="scrim" class="scrim" hidden></div>

<section id="pickSheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="pickTitle" hidden>
  <div class="grab" aria-hidden="true"></div>
  <div class="sheet-head">
    <button id="pickBack" class="iconbtn small" aria-label="All surahs" hidden>${ICON.back}</button>
    <h2 id="pickTitle">Choose a surah</h2>
    <button class="done" data-close>Done</button>
  </div>
  <div id="pickSurahs" class="sheet-body">
    <input id="surahSearch" class="search" type="search" placeholder="Search by name or number" autocomplete="off" aria-label="Search surahs">
    <ul id="surahList" class="list" role="list"></ul>
  </div>
  <div id="pickAyahs" class="sheet-body" hidden>
    <p class="hint">Start from ayah</p>
    <div id="ayahGrid" class="grid"></div>
  </div>
</section>

<section id="settingsSheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="setTitle" hidden>
  <div class="grab" aria-hidden="true"></div>
  <div class="sheet-head">
    <span></span>
    <h2 id="setTitle">Settings</h2>
    <button class="done" data-close>Done</button>
  </div>
  <div class="sheet-body settings">
    <div class="seg-group" role="radiogroup" aria-labelledby="viewTitle">
      <h3 id="viewTitle">View</h3>
      <div class="segs">
        <label class="segopt"><input type="radio" name="view" value="page" id="viewPage"><span>Page<small>15-line mushaf</small></span></label>
        <label class="segopt"><input type="radio" name="view" value="flow" id="viewFlow"><span>Flowing<small>large text, ayah by ayah</small></span></label>
      </div>
    </div>
    <label class="field" id="sizeRow"><span>Text size <output id="sizeOut"></output></span><input id="size" type="range" min="28" max="120" step="2"></label>
    <div class="choice" role="radiogroup" aria-labelledby="howTitle">
      <h3 id="howTitle">When I tap Recite</h3>
      <label class="opt"><input type="radio" name="src" value="pick" id="srcPick"><span><b>Follow the passage I picked</b><small>Choose a surah and ayah (top of the screen), then recite.</small></span></label>
      <label class="opt"><input type="radio" name="src" value="find" id="srcFind"><span><b>Find my place</b><small>Start anywhere in the Quran; the page finds you. Downloads once.</small></span></label>
    </div>
    <div class="toggles">
      <label class="toggle"><span>English translation<small id="tlWhere">the current ayah, under the page</small></span><input id="tl" type="checkbox" role="switch"></label>
      <label class="toggle"><span>Transliteration<small id="translitWhere">the current ayah, under the page</small></span><input id="translit" type="checkbox" role="switch"></label>
      <label class="toggle" id="fsRow"><span>Full screen</span><input id="fs" type="checkbox" role="switch"></label>
    </div>
    <label class="field"><span>Translation</span><select id="tlId">${TRANSLATIONS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select></label>
    <label class="field"><span>Reciter for Listen</span><select id="reciter"><option value="7">Loading…</option></select></label>
    <div class="about">
      <h3>How it works</h3>
      <p>Tap <b>Recite</b> and read aloud: the word you are on lights up and the page turns (or scrolls) by itself. <b>Listen</b> plays a reciter. <b>Revise</b> hides the words until your place reaches them, for memorizing: turn it on, then tap Recite. Turn pages by swiping, with the arrow keys, or the arrows beside the page. Tap a word to start from it.</p>
      <p class="warn">${NOTE}</p>
      <h3>Add to your home screen</h3>
      <p id="installHint">iPhone or iPad: tap Share, then Add to Home Screen. Android: open the browser menu and choose Install app.</p>
      <button id="installBtn" class="pill" hidden>Install app</button>
      <h3>Credits</h3>
      <p>Text, page layout, translation, reciters and audio timing from Quran.com. Quran fonts provided by <a href="https://quran.foundation/" target="_blank" rel="noopener">Quran Foundation</a> (King Fahd Complex QCF V2). Following a picked passage listens with Quran Lab's TajweedFormer, on this device. Find my place uses <a href="https://tilawa.dev" target="_blank" rel="noopener">Tilawa</a> (code MIT; models <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, trained on Tarteel's tlog, CC BY 4.0, and other open data), on this device.</p>
    </div>
  </div>
</section>

<section id="statsSheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="statsTitle" hidden>
  <div class="grab" aria-hidden="true"></div>
  <div class="sheet-head">
    <span></span>
    <h2 id="statsTitle">Your practice</h2>
    <button class="done" data-close>Done</button>
  </div>
  <div class="sheet-body stats" id="statsBody"></div>
</section>

<div id="measure" class="measure" aria-hidden="true"></div>
<audio id="audio" preload="auto"></audio>
<pre id="sample" class="sample" hidden></pre>
`

const frame = $('#frame')
const stage = $('#stage')
const statusEl = $('#status')
const startBtn = $<HTMLButtonElement>('#start')
const playBtn = $<HTMLButtonElement>('#play')
const whereBtn = $<HTMLButtonElement>('#where')
const translitInput = $<HTMLInputElement>('#translit')
const tlInput = $<HTMLInputElement>('#tl')
const tlIdSel = $<HTMLSelectElement>('#tlId')
const reviseBtn = $<HTMLButtonElement>('#revise')
const sizeInput = $<HTMLInputElement>('#size')
const flowEl = $('#flow')
const flowWrap = $('#flowWrap')
const fsInput = $<HTMLInputElement>('#fs')
const reciterSel = $<HTMLSelectElement>('#reciter')
const progress = $('#progress')
const audio = $<HTMLAudioElement>('#audio')
const live = $('#live')
const dock = $('#dock')
const top = $('#top')
const measureBox = $('#measure')
const firstNote = $('#firstNote')

function setStatus(text: string) { statusEl.textContent = text }

// ---------- the page frame: fixed proportions, scaled as a whole ----------
document.documentElement.style.setProperty('--page-w', `${PAGE_W}px`)
document.documentElement.style.setProperty('--page-h', `${PAGE_H}px`)
let topH = 70
function fit() {
  // keep the page clear of the bottom bar, whatever its height (safe area)
  const dh = Math.ceil(dock.getBoundingClientRect().height)
  document.documentElement.style.setProperty('--dock-h', `${dh}px`)
  if (!document.body.classList.contains('active')) topH = Math.ceil(top.getBoundingClientRect().height)
  const wide = innerWidth >= 700
  const availW = innerWidth - (wide ? 120 : 12)
  const note = !firstNote.hidden && getComputedStyle(firstNote).position !== 'fixed' && wide ? firstNote.offsetHeight + 8 : 0
  const availH = innerHeight - topH - dh - note - (wide ? 26 : 14)
  const s = Math.max(0.45, Math.min(1, availW / PAGE_W, Math.max(availH / PAGE_H, wide ? 0.6 : 0.75 * (availW / PAGE_W))))
  document.documentElement.style.setProperty('--s', s.toFixed(4))
}
new ResizeObserver(fit).observe(dock)
window.addEventListener('resize', fit)

// ---------- settings ----------
translitInput.checked = prefs.translit
tlInput.checked = prefs.translation
tlIdSel.value = String(prefs.translationId)
sizeInput.value = String(prefs.size)
const applyPrefs = () => {
  const flow = prefs.view === 'flow'
  frame.classList.toggle('memo', prefs.memorize)
  flowEl.classList.toggle('memo', prefs.memorize)
  flowEl.classList.toggle('no-translit', !prefs.translit)
  flowEl.classList.toggle('with-tl', prefs.translation)
  // the page view shows the current ayah's translation in a panel under the page; the flowing view inline
  $('#aux').hidden = flow || !(prefs.translation || prefs.translit)
  $('#auxTr').hidden = !prefs.translation
  $('#auxTl').hidden = !prefs.translit
  $('#tlWhere').textContent = flow ? 'under each ayah' : 'the current ayah, under the page'
  $('#translitWhere').textContent = flow ? 'under each word' : 'the current ayah, under the page'
  $('#sizeRow').hidden = !flow
  document.documentElement.style.setProperty('--quran-size', `${prefs.size}px`)
  $('#sizeOut').textContent = `${prefs.size}px`
  reviseBtn.classList.toggle('on', prefs.memorize)
  reviseBtn.setAttribute('aria-pressed', String(prefs.memorize))
  reviseBtn.querySelector('span')!.textContent = prefs.memorize ? 'Revise on' : 'Revise'
}
applyPrefs()
translitInput.onchange = () => { prefs.translit = translitInput.checked; store.set('qp.translit', prefs.translit); applyPrefs(); void updateAux(); recenter() }
tlInput.onchange = () => { prefs.translation = tlInput.checked; store.set('qp.tl', prefs.translation); applyPrefs(); void updateAux(); void fillFlowTl(); recenter() }
tlIdSel.onchange = () => {
  prefs.translationId = Number(tlIdSel.value); store.set('qp.tlId', prefs.translationId)
  for (const a of ayahs) if (a.ftl) { a.ftl.textContent = ''; delete a.ftl.dataset.tl }
  void updateAux(); void fillFlowTl()
}
sizeInput.oninput = () => { prefs.size = Number(sizeInput.value); store.set('qp.size', prefs.size); applyPrefs(); recenter() }
reciterSel.onchange = () => { prefs.reciter = Number(reciterSel.value); store.set('qp.reciter', prefs.reciter) }

// full screen is the reader's choice, never requested on its own
const fsSupported = typeof (document.documentElement as any).requestFullscreen === 'function' && !!document.fullscreenEnabled
$('#fsRow').hidden = !fsSupported
fsInput.onchange = async () => {
  try {
    if (fsInput.checked && !document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    else if (!fsInput.checked && document.fullscreenElement) await document.exitFullscreen()
  } catch { /* refused: the switch shows the real state */ }
  fsInput.checked = !!document.fullscreenElement
}
document.addEventListener('fullscreenchange', () => { fsInput.checked = !!document.fullscreenElement; fit() })

// the one-line note, once, until dismissed
firstNote.hidden = store.bool('qp.noteSeen', false)
$('#firstNoteX').onclick = () => { firstNote.hidden = true; store.set('qp.noteSeen', true); fit() }

// ---------- bottom sheets ----------
const scrim = $('#scrim')
let openSheet: HTMLElement | null = null
let sheetReturn: HTMLElement | null = null
function showSheet(el: HTMLElement) {
  if (openSheet) closeSheet()
  sheetReturn = document.activeElement as HTMLElement | null
  openSheet = el
  scrim.hidden = false
  el.hidden = false
  document.body.classList.add('sheet-open')
  requestAnimationFrame(() => { scrim.classList.add('in'); el.classList.add('in') })
  ;(el.querySelector<HTMLElement>('.done'))?.focus({ preventScroll: true })
}
function closeSheet() {
  const el = openSheet
  if (!el) return
  openSheet = null
  el.classList.remove('in'); scrim.classList.remove('in')
  el.style.transform = ''
  document.body.classList.remove('sheet-open')
  setTimeout(() => { if (openSheet !== el) { el.hidden = true; if (!openSheet) scrim.hidden = true } }, 260)
  sheetReturn?.focus({ preventScroll: true })
}
scrim.onclick = closeSheet
document.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => (b.onclick = closeSheet))
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openSheet) closeSheet() })
// drag a sheet down by its handle or title row to close it
document.querySelectorAll<HTMLElement>('.sheet').forEach((sh) => {
  let y0 = -1
  for (const h of sh.querySelectorAll<HTMLElement>('.grab, .sheet-head')) {
    h.addEventListener('pointerdown', (e) => { if ((e.target as HTMLElement).closest('button')) return; y0 = e.clientY; h.setPointerCapture(e.pointerId) })
    h.addEventListener('pointermove', (e) => { if (y0 >= 0) { sh.classList.add('dragging'); sh.style.transform = `translate(-50%, ${Math.max(0, e.clientY - y0)}px)` } })
    const end = (e: PointerEvent) => {
      if (y0 < 0) return
      const dy = e.clientY - y0; y0 = -1
      sh.classList.remove('dragging')
      if (dy > 90) closeSheet(); else sh.style.transform = ''
    }
    h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end)
  }
})
$('#moreBtn').onclick = () => showSheet($('#settingsSheet'))
$('#statsBtn').onclick = () => { renderStats(); showSheet($('#statsSheet')) }

// the surah and ayah picker: surahs, then the ayahs of the one tapped
const surahList = $('#surahList')
const surahSearch = $<HTMLInputElement>('#surahSearch')
function pickLevel(surah: number | null) {
  $('#pickSurahs').hidden = surah !== null
  $('#pickAyahs').hidden = surah === null
  $('#pickBack').hidden = surah === null
  const ch = surah === null ? null : chapterById.get(surah)
  $('#pickTitle').textContent = ch ? `${ch.id}. ${ch.name}` : 'Choose a surah'
  if (ch) {
    const grid = $('#ayahGrid')
    grid.innerHTML = ''
    const here = place ? ayahs[place.a] : null
    for (let i = 1; i <= ch.verses; i++) {
      const b = document.createElement('button')
      b.className = 'num-btn'
      b.textContent = String(i)
      if (here && here.surah === ch.id && here.number === i) b.classList.add('here')
      b.onclick = () => { closeSheet(); void goTo(ch.id, i) }
      grid.append(b)
    }
  }
}
function fillSurahList() {
  const q = surahSearch.value.trim().toLowerCase().replace(/[-'`ʿʾ’\s]/g, '')
  const items = chapters.filter((c) => !q || String(c.id) === q || String(c.id).startsWith(q) && /^\d+$/.test(q)
    || c.name.toLowerCase().replace(/[-'`ʿʾ’\s]/g, '').includes(q) || c.translated.toLowerCase().replace(/\s/g, '').includes(q) || c.nameArabic.includes(surahSearch.value.trim()))
  surahList.innerHTML = ''
  const cur = currentSurah()
  for (const c of items) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = 'row-btn' + (c.id === cur ? ' here' : '')
    b.innerHTML = `<span class="badge"></span><span class="row-main"><b></b><small></small></span><span class="ar-name" lang="ar" dir="rtl"></span>`
    b.querySelector('.badge')!.textContent = String(c.id)
    b.querySelector('b')!.textContent = c.name
    b.querySelector('small')!.textContent = `${c.translated} · ${c.verses} ayahs · page ${c.pages[0]}`
    b.querySelector('.ar-name')!.textContent = c.nameArabic
    b.onclick = () => pickLevel(c.id)
    li.append(b)
    surahList.append(li)
  }
}
surahSearch.oninput = fillSurahList
$('#pickBack').onclick = () => pickLevel(null)
whereBtn.onclick = () => {
  if (mode !== 'idle') { setStatus('Stop first to choose another passage.'); return }
  surahSearch.value = ''
  fillSurahList()
  pickLevel(null)
  showSheet($('#pickSheet'))
  surahList.querySelector('.here')?.scrollIntoView({ block: 'center' })
}

function currentSurah(): number {
  if (place && ayahs[place.a]) return ayahs[place.a].surah
  const first = flatPage.indexOf(shownPage)
  return first >= 0 ? ayahs[ayahOfFlat(first)].surah : 1
}

function updateWhere() {
  const ch = chapterById.get(currentSurah())
  const a = place ? ayahs[place.a] : null
  $('#whereName').textContent = ch ? `${ch.id}. ${ch.name}` : 'Quran Prompter'
  $('#whereSub').textContent = `${prefs.source === 'find' ? 'Find my place · ' : ''}${a ? `Ayah ${a.number} · ` : ''}Page ${shownPage || 1}`
}

// install as an app (Chrome, Edge, Android offer a prompt; Safari uses Share > Add to Home Screen)
let installEvt: any = null
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#installBtn').hidden = false })
$('#installBtn').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('#installBtn').hidden = true }
if (matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone) $('#installHint').textContent = 'Quran Prompter is installed on this device.'

// ---------- the run: consecutive mushaf pages loaded for following ----------
interface RAyah {
  key: string
  surah: number
  number: number
  words: HTMLElement[] // recited words, in order
  translit: (string | null)[]
  uthmani: string
  page: number
  complete: boolean // its ayah-end marker is loaded
  fwords: HTMLElement[] // the same words in the flowing view
  fel: HTMLElement | null // the flowing view's block for this ayah
  fline: HTMLElement | null
  ftl: HTMLElement | null // its translation, in the flowing view
}
let chapters: Chapter[] = []
const chapterById = new Map<number, Chapter>()
let ayahs: RAyah[] = []
let flat: HTMLElement[] = [] // every recited word of the run, in reading order
let flatStart: number[] = [] // index in flat of each ayah's first word
let flatPage: number[] = [] // the page of each word in flat
let fflat: HTMLElement[] = [] // the flowing view's word for each word in flat (same index)
const pageEls = new Map<number, BuiltPage>()
const run = { start: 0, end: 0, version: 0 }
let shownPage = 0
let bismillah: PWord[] | null = null
let extending: Promise<void> | null = null

function ayahOfFlat(f: number): number {
  let lo = 0, hi = flatStart.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (flatStart[mid] <= f) lo = mid; else hi = mid - 1 }
  return lo
}

async function preparePage(n: number): Promise<BuiltPage> {
  const [data, fontOk] = await Promise.all([loadPage(n), loadPageFont(n)])
  let bOk = false
  if (data.words.length && needsBismillah(data)) {
    if (!bismillah) bismillah = bismillahFrom(await loadPage(1))
    bOk = await loadPageFont(1)
  }
  const built = buildPage(data, chapterById, bismillah, fontOk, bOk)
  if (!fontOk) console.warn(`The mushaf font for page ${n} did not load; showing plain text.`)
  return built
}
function needsBismillah(d: { num: number; words: PWord[] }) {
  // a surah (other than 1 and 9) starts on this page, or right at the top of it
  return d.words.some((w) => w.ayah === 1 && w.type === 'word' && w.surah !== 1 && w.surah !== 9) || d.num === 2
}

/** Append built pages to the run, in page order. */
function addToRun(pages: BuiltPage[]) {
  for (const bp of pages) {
    pageEls.set(bp.num, bp)
    measureBox.append(bp.el)
    justify(bp.el)
    for (const { w, el } of bp.words) {
      let a = ayahs[ayahs.length - 1]
      if (!a || a.key !== w.key) {
        a = { key: w.key, surah: w.surah, number: w.ayah, words: [], translit: [], uthmani: '', page: bp.num, complete: false, fwords: [], fel: null, fline: null, ftl: null }
        flowAyah(a, ayahs[ayahs.length - 1])
        ayahs.push(a)
        flatStart.push(flat.length)
      }
      if (w.type === 'end') { a.complete = true; el.dataset.a = String(ayahs.length - 1); flowEnd(a); continue }
      flowWord(a, w, flat.length)
      el.dataset.f = String(flat.length)
      a.words.push(el)
      a.translit.push(w.translit)
      a.uthmani += (a.uthmani ? ' ' : '') + w.uthmani
      flat.push(el)
      flatPage.push(bp.num)
    }
    bp.el.remove()
  }
  void fillFlowTl()
}

// ---------- the flowing view: the run's ayahs one after another, large text (the same words, mirrored) ----------
function flowAyah(a: RAyah, prev: RAyah | undefined) {
  if (prev && prev.page !== a.page) {
    const d = document.createElement('div')
    d.className = 'fpage'; d.dir = 'ltr'; d.lang = 'en'
    d.textContent = `Page ${a.page}`
    flowEl.append(d)
  }
  const ch = chapterById.get(a.surah)
  if (a.number === 1 && ch) {
    const h = document.createElement('header')
    h.className = 'surah-title'
    h.innerHTML = `<span class="ar-name"></span><span class="en-name" dir="ltr" lang="en"></span>`
    h.querySelector('.ar-name')!.textContent = ch.nameArabic
    h.querySelector('.en-name')!.textContent = `${ch.id}. ${ch.name} · ${ch.translated}`
    flowEl.append(h)
    if (ch.bismillahPre && bismillah) {
      const b = document.createElement('p')
      b.className = 'fbism'
      b.textContent = bismillah.map((w) => w.uthmani).join(' ')
      flowEl.append(b)
    }
  }
  const el = document.createElement('div')
  el.className = 'ayah'
  const line = document.createElement('p')
  line.className = 'line'
  const tl = document.createElement('p')
  tl.className = 'tl'; tl.dir = 'ltr'; tl.lang = 'en'
  el.append(line, tl)
  flowEl.append(el)
  a.fel = el; a.fline = line; a.ftl = tl
}
function flowWord(a: RAyah, w: PWord, f: number) {
  const span = document.createElement('span')
  span.className = 'w'
  span.dataset.f = String(f)
  const ar = document.createElement('span')
  ar.className = 'ar'
  ar.textContent = w.uthmani || w.text
  span.append(ar)
  if (w.translit) {
    const tr = document.createElement('span')
    tr.className = 'tr'; tr.dir = 'ltr'; tr.lang = 'en'
    tr.textContent = w.translit
    span.append(tr)
  }
  a.fline!.append(span, ' ')
  a.fwords.push(span)
  fflat[f] = span
}
function flowEnd(a: RAyah) {
  const num = document.createElement('span')
  num.className = 'num'; num.dir = 'ltr'
  num.textContent = String(a.number)
  num.setAttribute('aria-label', `Ayah ${a.number}`)
  a.fline?.append(num)
}

/** The flowing view's inline translations, page by page, for ayahs that have none yet. */
let flowTlBusy = false
async function fillFlowTl() {
  if (!prefs.translation || prefs.view !== 'flow' || flowTlBusy) return
  flowTlBusy = true
  try {
    for (;;) {
      const want = String(prefs.translationId)
      const a0 = ayahs.find((a) => a.ftl && a.ftl.dataset.tl !== want)
      if (!a0) break
      const list = ayahs
      const map = await loadPageTranslations(a0.page, prefs.translationId)
      if (list !== ayahs || want !== String(prefs.translationId)) continue
      for (const a of ayahs) if (a.page === a0.page && a.ftl) { a.ftl.textContent = map.get(a.key) ?? ''; a.ftl.dataset.tl = want }
      // the text grew above or around the place: keep the current word on the reading line
      recenter()
    }
  } catch (e) {
    setStatus(`${(e as Error).message}. The translation will show when the connection is back.`)
  } finally { flowTlBusy = false }
}

let scrollAnim = 0
/** Keep the current word on the reading line (flowing view): glide only when the line changed. */
function centerOn(el: HTMLElement | undefined, force = false) {
  if (!el || prefs.view !== 'flow') return
  const r = el.getBoundingClientRect()
  const c = r.top + r.height / 2
  const target = window.innerHeight * 0.42
  if (!force && Math.abs(c - target) < r.height * 0.6) return
  const to = Math.max(0, window.scrollY + c - target)
  if (reducedMotion) { window.scrollTo({ top: to }); return }
  cancelAnimationFrame(scrollAnim)
  const from = window.scrollY
  const t0 = performance.now()
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 650)
    window.scrollTo({ top: from + (to - from) * (1 - Math.pow(1 - k, 3)) })
    if (k < 1) scrollAnim = requestAnimationFrame(step)
  }
  scrollAnim = requestAnimationFrame(step)
}
function recenter() { if (prefs.view === 'flow' && cur >= 0) requestAnimationFrame(() => centerOn(fflat[cur], true)) }
window.addEventListener('resize', recenter)

// more ayahs load as the reader scrolls to the end of the flowing view
new IntersectionObserver((es) => {
  if (prefs.view === 'flow' && es.some((e) => e.isIntersecting) && run.end < LAST_PAGE && ayahs.length) void extendRun()
}, { rootMargin: '600px 0px' }).observe($('#flowEnd'))
$('#flowPrev').onclick = () => { void turn(-1) }

function applyView(v: 'page' | 'flow') {
  prefs.view = v
  store.set('qp.view', v)
  ;($('#viewPage') as HTMLInputElement).checked = v === 'page'
  ;($('#viewFlow') as HTMLInputElement).checked = v === 'flow'
  document.body.classList.toggle('view-flow', v === 'flow')
  stage.hidden = v === 'flow'
  flowWrap.hidden = v !== 'flow'
  applyPrefs()
  fit()
  if (v === 'flow') { void fillFlowTl(); if (cur >= 0) requestAnimationFrame(() => centerOn(fflat[cur], true)); else window.scrollTo({ top: 0 }) }
  else { window.scrollTo({ top: 0 }); if (cur >= 0 && flatPage[cur] !== shownPage) showPage(flatPage[cur]); void updateAux() }
}
$('#viewPage').onchange = () => applyView('page')
$('#viewFlow').onchange = () => applyView('flow')

/** Start a new run at `page` (one page before it too, so turning back once stays in the run). */
async function resetRun(page: number) {
  const version = ++run.version
  const start = Math.max(1, page - 1)
  const end = Math.min(LAST_PAGE, page + 2)
  const nums = Array.from({ length: end - start + 1 }, (_, i) => start + i)
  const built = await Promise.all(nums.map(preparePage))
  if (version !== run.version) return false
  clearMarks()
  ayahs = []; flat = []; flatStart = []; flatPage = []; fflat = []
  flowEl.innerHTML = ''
  pageEls.clear()
  addToRun(built)
  run.start = start; run.end = end
  units = null; unitsFor = -1; unitsUpTo = 0
  audioRun = -1
  // a Quran Lab take that was following the old pages ends; the recite loop starts a new one on these
  if (session && mode === 'recite' && prefs.source === 'pick') void session.finish().catch(() => {})
  return true
}

/** Load the next page onto the end of the run (and its units, when a take is following). */
function extendRun(): Promise<void> {
  if (extending) return extending
  if (run.end >= LAST_PAGE) return Promise.resolve()
  const version = run.version
  extending = (async () => {
    try {
      const bp = await preparePage(run.end + 1)
      if (version !== run.version || bp.num !== run.end + 1) return
      addToRun([bp])
      run.end = bp.num
      void topUpUnits()
    } catch (e) {
      console.warn('Could not load the next page', e)
    } finally { extending = null }
  })()
  return extending
}

/** Keep two pages loaded after the one on screen. */
function keepAhead() {
  if (run.end < LAST_PAGE && shownPage >= run.end - 1) void extendRun().then(() => { if (shownPage >= run.end - 1) keepAhead() })
}

let pageAnim = 0
function showPage(n: number, dir = 0) {
  const bp = pageEls.get(n)
  if (!bp) return
  if (shownPage === n && frame.firstElementChild === bp.el) return
  frame.innerHTML = ''
  frame.append(bp.el)
  justify(bp.el)
  if (dir && !reducedMotion) {
    bp.el.classList.remove('in-next', 'in-prev')
    void bp.el.offsetWidth
    bp.el.classList.add(dir > 0 ? 'in-next' : 'in-prev')
    clearTimeout(pageAnim)
    pageAnim = window.setTimeout(() => bp.el.classList.remove('in-next', 'in-prev'), 400)
  }
  shownPage = n
  ;($('#pgPrev') as HTMLButtonElement).disabled = n <= 1
  ;($('#pgNext') as HTMLButtonElement).disabled = n >= LAST_PAGE
  updateWhere()
  keepAhead()
  // the next page's font, ahead of time
  if (n < LAST_PAGE) { void loadPageFont(n + 1); void loadPage(n + 1).catch(() => {}) }
}

/** Open the page of surah:ayah with that ayah (word `word`) as the place. */
async function openAt(surah: number, ayah: number, word = 0): Promise<boolean> {
  let page: number
  const known = ayahs.findIndex((a) => a.surah === surah && a.number === ayah)
  if (known >= 0) page = ayahs[known].page
  else {
    const ch = chapterById.get(surah)
    page = ayah === 1 && ch ? ch.pages[0] : await pageOfAyah(surah, ayah)
  }
  if (!pageEls.has(page)) { if (!(await resetRun(page))) return false }
  const ai = ayahs.findIndex((a) => a.surah === surah && a.number === ayah)
  showPage(page)
  if (ai >= 0) mark(ai, word)
  return true
}

// ---------- the place: lighting words, turning the page with the reader ----------
let cur = -1 // flat index of the current word, -1 when none
let wholeAyah = -1
let place: { a: number; w: number } | null = null
let lastSavedAyah = ''

function clearMarks() {
  frame.querySelectorAll('.now,.done,.hl').forEach((e) => e.classList.remove('now', 'done', 'hl'))
  flowEl.querySelectorAll('.now,.done,.hl,.past,.current').forEach((e) => e.classList.remove('now', 'done', 'hl', 'past', 'current'))
  for (const bp of pageEls.values()) bp.el.querySelectorAll('.now,.done,.hl').forEach((e) => e.classList.remove('now', 'done', 'hl'))
  cur = -1; wholeAyah = -1; place = null
}

/** Light word w of ayah a (w < 0: the whole ayah, when the audio has no word timings). Position only. */
function mark(a: number, w: number) {
  if (a < 0 || a >= ayahs.length || !ayahs[a].words.length) return
  const whole = w < 0
  const word = Math.max(0, Math.min(ayahs[a].words.length - 1, w))
  const f = flatStart[a] + word
  if (f === cur && (whole ? wholeAyah === a : wholeAyah < 0)) return
  const lo = Math.min(cur < 0 ? 0 : cur, f)
  const hi = Math.max(cur, f)
  for (let i = lo; i <= hi && i < flat.length; i++) { flat[i].classList.toggle('done', i < f); fflat[i]?.classList.toggle('done', i < f) }
  if (cur >= 0) { flat[cur]?.classList.remove('now'); fflat[cur]?.classList.remove('now') }
  if (wholeAyah >= 0 && (wholeAyah !== a || !whole)) { const wa = ayahs[wholeAyah]; wa?.words.forEach((e) => e.classList.remove('hl')); wa?.fwords.forEach((e) => e.classList.remove('hl')); wholeAyah = -1 }
  if (whole) { ayahs[a].words.forEach((e) => e.classList.add('hl')); ayahs[a].fwords.forEach((e) => e.classList.add('hl')); wholeAyah = a }
  else { flat[f].classList.add('now'); fflat[f]?.classList.add('now') }
  // the flowing view's ayah blocks: which are behind the place (their translation shows in Revise)
  const prevA = cur >= 0 ? ayahOfFlat(cur) : 0
  for (let i = Math.min(prevA, a); i <= Math.max(prevA, a) && i < ayahs.length; i++) { ayahs[i].fel?.classList.toggle('past', i < a); ayahs[i].fel?.classList.toggle('current', i === a) }
  cur = f
  place = { a, w: word }
  // the reader reached another page: turn to it
  if (flatPage[f] !== shownPage) showPage(flatPage[f], flatPage[f] > shownPage ? 1 : -1)
  const ay = ayahs[a]
  if (ay.key !== lastSavedAyah) {
    lastSavedAyah = ay.key
    saveLast({ surah: ay.surah, ayah: ay.number, page: flatPage[f] })
    updateWhere()
    $('#srAyah').textContent = ay.uthmani
  }
  if (prefs.view === 'flow') centerOn(fflat[f])
  void updateAux()
}

/** First word on page n, as an ayah index and word. */
function firstOnPage(n: number): { a: number; w: number } | null {
  const f = flatPage.indexOf(n)
  if (f < 0) return null
  const a = ayahOfFlat(f)
  return { a, w: f - flatStart[a] }
}

// ---------- the panel under the page: the current ayah's translation and transliteration ----------
let auxFor = ''
async function updateAux() {
  if (!place || prefs.view === 'flow' || !(prefs.translation || prefs.translit)) return
  const a = ayahs[place.a]
  const ch = chapterById.get(a.surah)
  $('#auxKey').textContent = `${ch ? ch.name : `Surah ${a.surah}`} · ayah ${a.number}`
  if (prefs.translit) {
    const tl = $('#auxTl')
    tl.innerHTML = ''
    a.translit.forEach((t, i) => {
      const s = document.createElement('span')
      s.textContent = t ?? ''
      if (i === place!.w) s.className = 'now'
      else if (i < place!.w) s.className = 'done'
      else if (prefs.memorize) s.className = 'hide'
      tl.append(s, ' ')
    })
  }
  if (!prefs.translation) return
  const want = `${a.key}:${prefs.translationId}`
  if (auxFor === want) return
  auxFor = want
  const tr = $('#auxTr')
  try {
    const map = await loadPageTranslations(a.page, prefs.translationId)
    if (auxFor === want) tr.textContent = map.get(a.key) ?? ''
  } catch (e) {
    if (auxFor === want) { auxFor = ''; tr.textContent = `${(e as Error).message}. It will show when the connection is back.` }
  }
}

// ---------- turning pages: swipe, arrow keys, the arrows beside the page ----------
async function turn(d: 1 | -1) {
  if (!shownPage || navBusy) return
  const target = shownPage + d
  if (target < 1 || target > LAST_PAGE) { setStatus(d > 0 ? 'This is the last page.' : 'This is the first page.'); return }
  navBusy = true
  try {
    if (target < run.start) { if (!(await resetRun(target))) return }
    else if (target > run.end) { await extendRun(); if (target > run.end) return }
    showPage(target, d)
    const first = firstOnPage(target)
    if (!first) return
    if (mode === 'play') { void playAyah(first.a).catch((e) => { setStatus(friendly(e)); stopPlay() }); return }
    mark(first.a, first.w)
    if (prefs.view === 'flow') centerOn(fflat[cur], true)
    // a take already open goes on from the new page
    if (mode === 'recite' && prefs.source === 'pick' && follower && units && unitsFor === run.version) follower.pos = unitBeforePlace(units)
    if (mode === 'idle') setStatus(`Page ${target}. Tap Recite, or Listen.`)
  } finally { navBusy = false }
}
$('#pgPrev').onclick = () => { void turn(-1) }
$('#pgNext').onclick = () => { void turn(1) }

// a horizontal swipe turns the page: like a printed mushaf, the next page comes from the left (swipe right)
let sx = 0, sy = 0, st = 0, swiping = false
stage.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1) { swiping = false; return }
  swiping = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = performance.now()
}, { passive: true })
stage.addEventListener('touchend', (e) => {
  if (!swiping) return
  swiping = false
  const t = e.changedTouches[0]
  const dx = t.clientX - sx, dy = t.clientY - sy
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && performance.now() - st < 800) {
    suppressClick = performance.now()
    void turn(dx > 0 ? 1 : -1)
  }
}, { passive: true })
let suppressClick = 0

// ---------- hands-free screen: chrome fades, the screen stays awake ----------
type Mode = 'idle' | 'recite' | 'play'
let mode: Mode = 'idle'
// read through a function so TypeScript does not narrow it across awaits
const modeNow = (): Mode => mode
let hideTimer = 0
let wake: any = null

async function keepAwake(on: boolean) {
  const wl = (navigator as any).wakeLock
  try {
    if (on && !wake && wl && document.visibilityState === 'visible') {
      wake = await wl.request('screen')
      wake.addEventListener('release', () => { wake = null })
    } else if (!on && wake) {
      const w = wake; wake = null; await w.release()
    }
  } catch { /* not allowed here (battery saver, old browser): the page still works */ }
}

function scheduleHide(ms = 2500) {
  clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => { if (mode !== 'idle') document.body.classList.add('chrome-hidden') }, ms)
}
function showChrome(ms = 4000) { document.body.classList.remove('chrome-hidden'); if (mode !== 'idle') scheduleHide(ms) }

function setMode(m: Mode) {
  mode = m
  document.body.classList.toggle('active', m !== 'idle')
  live.dataset.mode = m
  live.querySelector('span')!.textContent = m === 'recite' ? 'Listening' : m === 'play' ? 'Playing' : ''
  startBtn.innerHTML = m === 'recite' ? `${ICON.stop}<span>Stop</span>` : `${ICON.mic}<span>Recite</span>`
  startBtn.setAttribute('aria-label', m === 'recite' ? 'Stop reciting' : 'Recite')
  startBtn.classList.toggle('on', m === 'recite')
  playBtn.innerHTML = m === 'play' ? `${ICON.pause}<span>Stop</span>` : `${ICON.listen}<span>Listen</span>`
  playBtn.setAttribute('aria-label', m === 'play' ? 'Stop the reciter' : 'Listen to a reciter')
  playBtn.classList.toggle('on', m === 'play')
  whereBtn.classList.toggle('locked', m !== 'idle')
  for (const id of ['#srcPick', '#srcFind']) ($(id) as HTMLInputElement).disabled = m !== 'idle'
  if (m === 'recite' && prefs.memorize) countRevise()
  if (m === 'idle') { reviseCounted = false; clearTimeout(hideTimer); document.body.classList.remove('chrome-hidden'); void keepAwake(false); stats.save() }
  else { closeSheet(); scheduleHide(); void keepAwake(true) }
}

function onTextTap(e: MouseEvent, list: () => HTMLElement[]) {
  if (performance.now() - suppressClick < 400) return
  if (mode === 'idle') {
    // tap a word to start from it
    const w = (e.target as HTMLElement).closest('.w') as HTMLElement | null
    const f = w?.dataset.f ? Number(w.dataset.f) : -1
    if (f < 0 || list()[f] !== w) return
    const a = ayahOfFlat(f)
    mark(a, f - flatStart[a])
    setStatus(`Ready from ayah ${ayahs[a].number}, word ${f - flatStart[a] + 1}. Tap Recite, or Listen.`)
    return
  }
  if (document.body.classList.contains('chrome-hidden')) showChrome()
  else { clearTimeout(hideTimer); document.body.classList.add('chrome-hidden') }
}
frame.addEventListener('click', (e) => onTextTap(e, () => flat))
flowEl.addEventListener('click', (e) => onTextTap(e, () => fflat))
// a tap anywhere outside the page (the margins, the header, the bar) brings the controls back too
document.addEventListener('pointerdown', (e) => {
  if (mode === 'idle' || !document.body.classList.contains('chrome-hidden')) return
  if (!(e.target as HTMLElement).closest('#frame, #flow')) showChrome(5000)
})
for (const el of [top, dock]) el.addEventListener('pointerdown', () => { if (mode !== 'idle') showChrome(5000) })
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (mode !== 'idle') void keepAwake(true)
    if (resumeOnShow) { resumeOnShow = false; setStatus('Welcome back. Tap Recite to go on from the highlighted place.') }
  }
})

// ---------- the model ----------
let client: Client | null = null
let model: Model | null = null
let modelReady: Promise<Model> | null = null

function friendly(e: any): string {
  const code = e?.code as string | undefined
  if (code === 'needs_connection' || code === 'download_failed') return 'Connect to the internet and try again.'
  if (code === 'microphone_denied') return 'Microphone access was refused. Allow it in your browser settings, then tap Recite.'
  if (code === 'microphone_unavailable') return 'No microphone was found on this device.'
  if (code === 'runtime_unsupported') return 'This browser cannot run the recitation model. Try a current Chrome, Edge, Firefox or Safari.'
  return (e?.message as string) || 'Something went wrong. Try again later.'
}

async function prepareModel(): Promise<Model> {
  if (!KEY) throw new Error('This build has no Quran Lab key.')
  client = await TajweedClient.create({ key: KEY, appVersion: APP_VERSION })
  progress.hidden = false
  const bar = progress.firstElementChild as HTMLElement
  await client.prefetch({
    onProgress: ({ bytesDone, bytesTotal }) => {
      const pct = bytesTotal ? Math.round((bytesDone / bytesTotal) * 100) : 0
      if (modeNow() !== 'idle') return // a take or playback owns the status line
      bar.style.width = `${pct}%`
      setStatus(`Downloading the recitation model (once): ${pct}%`)
    },
  })
  if (modeNow() === 'idle') setStatus('Opening the recitation model…')
  const m = await client.model()
  progress.hidden = true
  model = m
  return m
}

// ---------- expected units for following ----------
let units: Unit[] | null = null
let unitsFor = -1 // the run version the units were built for
let unitsUpTo = 0 // how many of the run's ayahs the units cover
let topping: Promise<void> = Promise.resolve()

/** Add the units of ayahs loaded since the units were built (pages added while following). One at a time. */
function topUpUnits(): Promise<void> {
  topping = topping.then(async () => {
    const m = model
    if (!m || !units || unitsFor !== run.version) return
    const version = run.version, us = units
    const from = unitsUpTo
    let to = from
    while (to < ayahs.length && ayahs[to].complete) to++
    if (to <= from) return
    const more = await buildUnits(m, from, to)
    if (version !== run.version || units !== us) return
    us.push(...more)
    unitsUpTo = to
  }).catch(() => {})
  return topping
}

/** Units of the run's complete ayahs from index `from` on (the model's reference, mapped to the page's words). */
async function buildUnits(m: Model, from = 0, to = Infinity): Promise<Unit[]> {
  const ref = m.reference
  if (!ref) return []
  const bar = m.tokens.wordBar
  const blank = m.tokens.blank
  const out: Unit[] = []
  const list = ayahs
  for (let ai = from; ai < Math.min(to, list.length); ai++) {
    const a = list[ai]
    if (!a.complete) break
    const r = await ref.units(a.surah, a.number)
    const shown = a.words.length
    const minW = r.words.length ? Math.min(...r.words) : 0
    const count = r.wordCount || shown
    for (let i = 0; i < r.units.length; i++) {
      const id = r.units[i]
      if (id === bar || id === blank) continue
      const w0 = r.words[i] - minW
      // reference word index -> word on the page (they normally match one to one)
      const word = count === shown ? w0 : Math.min(shown - 1, Math.floor((w0 * shown) / count))
      out.push({ id, ayahIdx: ai, word: Math.max(0, Math.min(shown - 1, word)) })
    }
  }
  return out
}

/** The last unit before the current place, so a new start follows on from where the page is. */
function unitBeforePlace(us: Unit[]): number {
  if (!place) return -1
  let idx = -1
  for (let i = 0; i < us.length; i++) {
    const u = us[i]
    if (u.ayahIdx < place.a || (u.ayahIdx === place.a && u.word < place.w)) idx = i
    else break
  }
  return idx
}

// ---------- reciting: the microphone follows the reader ----------
let session: Session | null = null
let follower: Follower | null = null
let resumeOnShow = false

async function runTake(m: Model): Promise<{ reason: string; chunks: number }> {
  // this take follows this run; if the run is replaced mid-take, the take ends and a new one starts
  const as = ayahs, us = units!, f = follower!, version = run.version
  const fromIdx = f.pos >= 0 ? us[f.pos].ayahIdx : (place?.a ?? 0)
  const s = SAMPLE_FOLLOW ? await m.listen({ from: m.sampleClips[0] }) : await m.listen({ endOnSilenceMs: SILENCE_MS })
  session = s
  setStatus('Listening… recite from the highlighted place.')
  let reason = ''
  let chunks = 0
  let moved = false
  const events = (async () => { for await (const ev of s.events) if (ev.type === 'ended') reason = ev.reason })()
  for await (const chunk of s.chunks) {
    chunks++
    if (version !== run.version) continue
    const heard = chunk.decoded.tokens.map((t) => t.id).filter((id) => id !== m.tokens.wordBar && id !== m.tokens.blank)
    const p = f.update(heard)
    if (p !== null) { moved = true; mark(us[p].ayahIdx, us[p].word); noteReached() }
    if (import.meta.env.DEV) (window as any).__qp = { chunks, heard: heard.length, units: us.length, pos: f.pos, text: chunk.decoded.text?.slice(-60) }
    if (f.pos === us.length - 1 && run.end >= LAST_PAGE && mode === 'recite') { await s.finish().catch(() => {}); reason = 'end' }
  }
  await events.catch(() => {})
  // one report per take: the ayahs this take followed (the app knows them: the reader chose the place)
  if (moved && f.pos >= 0) {
    const toIdx = us[f.pos].ayahIdx
    let lo = Math.min(fromIdx, toIdx)
    const hi = Math.max(fromIdx, toIdx)
    const surah = as[hi].surah
    while (as[lo].surah !== surah) lo++
    s.reportRecited(surah, as[lo].number, as[hi].number)
  }
  session = null
  return { reason, chunks }
}

async function startRecite() {
  if (mode === 'recite') return stopRecite()
  if (mode === 'play') stopPlay()
  setMode('recite')
  hideFirstNote()
  try {
    const m = model ?? (await (modelReady ??= prepareModel()))
    let empty = 0
    while (modeNow() === 'recite') {
      if (unitsFor !== run.version || !units || !follower) {
        // a new run (another page or passage): line up its words with the model's reference again
        setStatus('Preparing the page…')
        const version = run.version
        let n = 0
        while (n < ayahs.length && ayahs[n].complete) n++
        const us = await buildUnits(m, 0, n)
        if (version !== run.version) continue
        units = us; unitsFor = version; unitsUpTo = n
        void topUpUnits()
        if (!units.length) throw new Error('This model build has no ayah reference, so the page cannot follow along.')
        follower = new Follower(units)
        follower.pos = unitBeforePlace(units)
        if (modeNow() !== 'recite') break
      }
      const t0 = performance.now()
      const { reason, chunks } = await runTake(m)
      if (modeNow() !== 'recite') break
      if (SAMPLE_FOLLOW) {
        const a = place ? ayahs[place.a] : null
        setStatus(`Sample followed to ${a ? a.key : '0:0'}, word ${place ? place.w + 1 : 0}`)
        frame.dataset.sampleDone = '1'
        break
      }
      if (unitsFor !== run.version) continue // the reader moved to another page or passage
      if (reason === 'end') { setStatus('You reached the end of the Quran. May Allah accept it.'); break }
      if (reason === 'hidden' || reason === 'background') { setStatus('Paused while the page was hidden. Tap Recite to go on.'); resumeOnShow = true; break }
      if (reason === 'error' || reason === 'interrupted') { setStatus('Listening stopped. Tap Recite to go on.'); break }
      // silence, the take's length limit: listen again from the same place
      empty = chunks === 0 && performance.now() - t0 < 1500 ? empty + 1 : 0
      if (empty >= 2) { setStatus('The microphone stopped answering. Tap Recite to try again.'); break }
    }
  } catch (e) {
    setStatus(friendly(e))
  } finally {
    if (modeNow() === 'recite') setMode('idle')
  }
}

async function stopRecite() {
  setMode('idle')
  setStatus('Stopped.')
  await session?.finish().catch(() => {})
  await stopFind()
}

function hideFirstNote() {
  if (!firstNote.hidden) { firstNote.hidden = true; store.set('qp.noteSeen', true) }
}

// ---------- Listen: a reciter plays the ayahs, the words light up with the audio ----------
const audioMaps = new Map<string, Promise<Map<string, AyahAudio>>>()
let audioRun = -1
let playIdx = -1
let playRaf = 0
const nextAudio = new Audio()
nextAudio.preload = 'auto'

function audioFor(surah: number) {
  const k = `${prefs.reciter}:${surah}`
  let p = audioMaps.get(k)
  if (!p) { p = loadSurahAudio(prefs.reciter, surah); p.catch(() => audioMaps.delete(k)); audioMaps.set(k, p) }
  return p
}

async function startPlay() {
  if (mode === 'play') return stopPlay(true)
  if (mode === 'recite') await stopRecite() // the microphone is off before any audio plays
  if (!ayahs.length) return
  setMode('play')
  hideFirstNote()
  try {
    const start = place ? place.a : (firstOnPage(shownPage)?.a ?? 0)
    setStatus('Loading the recitation…')
    await audioFor(ayahs[start].surah)
    if (modeNow() !== 'play') return
    const reciter = reciterSel.selectedOptions[0]?.textContent ?? 'the reciter'
    setStatus(`Playing ${reciter}. Tap Stop to end.`)
    await playAyah(start)
  } catch (e) {
    setStatus(friendly(e))
    stopPlay()
  }
}

async function playAyah(i: number) {
  if (mode !== 'play') return
  if (i >= ayahs.length - 2 && run.end < LAST_PAGE) await extendRun()
  if (i >= ayahs.length) { stopPlay(); setStatus('The end of the Quran.'); return }
  const ay = ayahs[i]
  const map = await audioFor(ay.surah)
  if (mode !== 'play') return
  const info = map.get(ay.key)
  if (!info) { setStatus(`No audio for ${ay.key} from this reciter.`); stopPlay(); return }
  playIdx = i
  audioRun = run.version
  stats.practised(ay.surah)
  audio.src = info.url
  const nx = ayahs[i + 1]
  if (nx) void audioFor(nx.surah).then((m2) => { const n2 = m2.get(nx.key); if (n2) nextAudio.src = n2.url }).catch(() => {})
  mark(i, info.words.length ? info.words[0].word : -1)
  await audio.play()
  cancelAnimationFrame(playRaf)
  const tick = () => {
    if (mode !== 'play' || playIdx !== i || audioRun !== run.version) return
    if (info.words.length) {
      const t = audio.currentTime * 1000
      let w = info.words[0].word
      for (const s of info.words) { if (s.from <= t) w = s.word; else break }
      mark(i, w)
    }
    playRaf = requestAnimationFrame(tick)
  }
  playRaf = requestAnimationFrame(tick)
}
audio.addEventListener('ended', () => {
  if (mode !== 'play') return
  const next = audioRun === run.version ? playIdx + 1 : (place ? place.a + 1 : 0)
  void playAyah(next).catch((e) => { setStatus(friendly(e)); stopPlay() })
})
audio.addEventListener('error', () => { if (mode === 'play') { setStatus('The audio could not be played. Check your connection.'); stopPlay() } })

function stopPlay(byUser = false) {
  cancelAnimationFrame(playRaf)
  audio.pause()
  if (mode === 'play') setMode('idle')
  if (byUser) setStatus('Stopped.')
}

// ---------- Find my place: Tilawa locates the reader anywhere (a separate engine, separate takes) ----------
type FP = typeof import('./findplace.ts')
let fp: FP | null = null
let findTake: InstanceType<FP['FindTake']> | null = null
let pending: { surah: number; ayah: number; word: number } | null = null
let jumping = false
let findState = ''

function setSource(src: 'pick' | 'find', announce = true) {
  prefs.source = src
  store.set('qp.src', src)
  ;($('#srcPick') as HTMLInputElement).checked = src === 'pick'
  ;($('#srcFind') as HTMLInputElement).checked = src === 'find'
  document.body.classList.toggle('find', src === 'find')
  if (chapters.length) updateWhere()
  if (mode === 'idle' && announce) {
    setStatus(src === 'find'
      ? 'Find my place: tap Recite and start anywhere in the Quran. The page finds you.'
      : 'Pick a surah and ayah at the top, then tap Recite.')
  }
  if (src === 'find') void ensureFinder().catch((e) => setStatus(fp ? fp.finderError(e) : friendly(e)))
}

async function ensureFinder() {
  fp ??= await import('./findplace.ts')
  if (fp.finderLoaded()) return fp
  progress.hidden = false
  const bar = progress.firstElementChild as HTMLElement
  await fp.loadFinder((stage, f) => {
    bar.style.width = `${Math.round(f * 100)}%`
    setStatus(stage === 'warmup' ? 'Preparing Find my place…' : `Downloading Find my place (${stage}, once): ${Math.round(f * 100)}%`)
  }).finally(() => { progress.hidden = true })
  if (mode === 'idle' && prefs.source === 'find') setStatus('Find my place is ready. Tap Recite and start anywhere.')
  return fp
}

function onFindState(st: string) {
  if (st === findState) return
  findState = st
  live.querySelector('span')!.textContent =
    st === 'locked' ? 'Following' : st === 'ambiguous' ? 'Narrowing down…' : st === 'acquiring' ? 'Finding your place…' : 'Listening'
}

function onFindPlace(p: { surah: number; ayah: number; word: number }) {
  pending = p
  if (!jumping) void jump()
}

async function jump() {
  jumping = true
  try {
    while (pending && mode === 'recite') {
      const p = pending
      pending = null
      const ai = ayahs.findIndex((a) => a.surah === p.surah && a.number === p.ayah)
      if (ai >= 0) { mark(ai, p.word - 1); noteReached(); continue }
      if (await openAt(p.surah, p.ayah, p.word - 1)) {
        noteReached()
        const ch = chapterById.get(p.surah)
        setStatus(`Found you in ${ch ? ch.name : `surah ${p.surah}`}, ayah ${p.ayah}.`)
      }
    }
  } catch (e) {
    setStatus(friendly(e))
  } finally { jumping = false }
}

async function startFind() {
  if (mode === 'play') stopPlay()
  hideFirstNote()
  // the microphone has to be asked inside the tap on iOS: only possible once the module is here
  const prepared = fp && fp.finderLoaded() ? fp.prepareMic() : null
  setMode('recite')
  findState = ''
  onFindState('acquiring')
  try {
    const mod = await ensureFinder()
    if (mode !== 'recite') { prepared?.release(); return }
    const t = await mod.loadFinder(() => {})
    findTake = new mod.FindTake(t, onFindPlace, onFindState)
    await findTake.start(prepared)
    setStatus('Listening… start reciting anywhere. The page will find you.')
  } catch (e) {
    prepared?.release()
    findTake = null
    setStatus(fp ? fp.finderError(e) : friendly(e))
    if (modeNow() === 'recite') setMode('idle')
  }
}

async function stopFind() {
  const t = findTake
  findTake = null
  pending = null
  await t?.stop()
}

$('#srcPick').onchange = () => { if (mode === 'idle') setSource('pick') }
$('#srcFind').onchange = () => { if (mode === 'idle') setSource('find') }
setSource(prefs.source, false)

startBtn.onclick = () => {
  if (mode === 'recite') { void stopRecite(); return }
  if (prefs.source === 'find') void startFind()
  else void startRecite()
}
playBtn.onclick = () => { void startPlay() }

// ---------- Revise: words stay hidden until the reader's place reaches them (memorization) ----------
// One tap arms it (or turns it off); it does not start the microphone. Recite then follows as usual.
let reviseCounted = false
function countRevise() { if (!reviseCounted) { reviseCounted = true; stats.reviseSession() } }
reviseBtn.onclick = () => {
  prefs.memorize = !prefs.memorize
  store.set('qp.memo', prefs.memorize)
  applyPrefs()
  void updateAux()
  if (prefs.memorize && mode === 'recite') countRevise()
  if (mode === 'idle') setStatus(prefs.memorize
    ? 'Revise is on: the words stay hidden until you reach them. Tap Recite.'
    : 'Revise is off: all the words show.')
  else showChrome()
}

// ---------- practice stats (this browser only): time and the place reached, never how well ----------
function noteReached() {
  if (!place) return
  const a = ayahs[place.a]
  stats.reached(a.surah, a.number, flatPage[cur] ?? a.page)
}
let tickAt = performance.now()
setInterval(() => {
  const now = performance.now()
  const sec = Math.min(2, (now - tickAt) / 1000)
  tickAt = now
  if (document.visibilityState !== 'visible') return
  if (mode === 'play' && !audio.paused) stats.addTime('listen', sec)
  else if (mode === 'recite' && (session || findTake)) stats.addTime('recite', sec)
}, 1000)
window.addEventListener('pagehide', () => stats.save())
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stats.save() })

const fmtMin = (sec: number) => {
  const m = Math.floor(sec / 60)
  if (sec > 0 && m === 0) return '<1 min'
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`
}
function fmtDay(key: string) {
  const t = stats.dayKey()
  const y = stats.dayKey(new Date(Date.now() - 864e5))
  if (key === t) return 'Today'
  if (key === y) return 'Yesterday'
  const [yy, mm, dd] = key.split('-').map(Number)
  return new Date(yy, mm - 1, dd).toLocaleDateString('en', { day: 'numeric', month: 'short' })
}
function renderStats() {
  const s = stats.summary()
  const body = $('#statsBody')
  const max = Math.max(60, ...s.week.map((d) => d.sec))
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
  body.innerHTML = `
    <div class="tiles">
      <div class="tile"><b>${fmtMin(s.todaySec)}</b><span>Today</span></div>
      <div class="tile"><b>${fmtMin(s.weekSec)}</b><span>Last 7 days</span></div>
      <div class="tile"><b>${s.streak}</b><span>Day streak</span></div>
    </div>
    <div class="chart" role="img" aria-label="Practice minutes, last 7 days: ${s.week.map((d) => `${d.label} ${Math.floor(d.sec / 60)}`).join(', ')}">
      ${s.week.map((d) => `<div class="col${d.label === 'Today' ? ' today' : ''}"><small>${d.sec ? (d.sec < 60 ? '<1' : Math.floor(d.sec / 60)) : ''}</small><i style="height:${d.sec ? Math.max(4, Math.round((d.sec / max) * 100)) : 0}%"></i><span>${d.label === 'Today' ? 'Today' : d.label}</span></div>`).join('')}
    </div>
    <p class="stats-note">Minutes with Recite or Listen on. A day counts for the streak after a minute.</p>
    <div class="facts">
      <div><span>Ayahs reached while reciting</span><b>${s.ayahs}</b></div>
      <div><span>Pages reached while reciting</span><b>${s.pages}</b></div>
      <div><span>Listen time</span><b>${fmtMin(s.listenSec)}</b></div>
      <div><span>Revise sessions</span><b>${s.revise}</b></div>
    </div>
    <h3>Surahs practised</h3>
    ${s.surahs.length ? `<ul class="slist">${s.surahs.map((x) => { const c = chapterById.get(x.surah); return `<li><span>${x.surah}. ${esc(c ? c.name : 'Surah')}</span><small>${fmtDay(x.last)}</small></li>` }).join('')}</ul>` : '<p class="stats-note">None yet. Tap Recite or Listen to begin.</p>'}
    <p class="stats-note">Kept only in this browser. It counts time and the place you reached, never how well you recited.</p>
    <div class="reset" id="resetRow"><button class="pill" id="resetStats">Reset stats</button></div>`
  $('#resetStats').onclick = () => {
    const row = $('#resetRow')
    row.innerHTML = '<span>Erase all practice stats on this device?</span><button class="pill" id="resetNo">Cancel</button><button class="pill danger" id="resetYes">Erase</button>'
    $('#resetNo').onclick = renderStats
    $('#resetYes').onclick = () => { stats.reset(); renderStats(); setStatus('Practice stats erased.') }
  }
}
document.addEventListener('keydown', (e) => {
  if (openSheet || e.ctrlKey || e.metaKey || e.altKey) return
  const t = e.target as HTMLElement
  if (t.closest('input, select, textarea')) return
  const k = e.key
  // the mushaf reads right to left: the next page is to the left
  if (k === 'ArrowLeft' || k === 'PageDown') { e.preventDefault(); void turn(1) }
  else if (k === 'ArrowRight' || k === 'PageUp') { e.preventDefault(); void turn(-1) }
  else if (k === ' ' && !t.closest('button')) { e.preventDefault(); startBtn.click() }
  else if ((k === 'l' || k === 'L') && !t.closest('button')) { e.preventDefault(); playBtn.click() }
  else if ((k === 'r' || k === 'R') && !t.closest('button')) { e.preventDefault(); reviseBtn.click() }
})

// ---------- moving the place: a chosen passage ----------
let navBusy = false

async function goTo(surah: number, ayah: number) {
  if (navBusy) return
  navBusy = true
  try {
    if (mode !== 'idle') { if (mode === 'play') stopPlay(); else await stopRecite() }
    if (!(await openAt(surah, ayah))) return
    if (mode === 'idle') setStatus(prefs.source === 'find' ? 'Tap Recite and start anywhere.' : `Ready from ayah ${ayah}. Tap Recite, or Listen.`)
  } catch (e) {
    setStatus(`${(e as Error).message}. Check your connection and try again.`)
  } finally { navBusy = false }
}

// ---------- boot ----------
async function boot() {
  const last = readLast()
  applyView(prefs.view)
  fit()
  void loadCommonFonts().then(() => document.documentElement.classList.add('names-ready'))
  try {
    chapters = await loadChapters()
    for (const c of chapters) chapterById.set(c.id, c)
    whereBtn.disabled = false
    const s = last?.surah ?? 1, a = last?.ayah ?? 1
    let ok = false
    if (last?.page && last.page >= 1 && last.page <= LAST_PAGE) {
      if (await resetRun(last.page)) {
        showPage(last.page)
        const ai = ayahs.findIndex((x) => x.surah === s && x.number === a)
        if (ai >= 0) mark(ai, 0)
        ok = true
      }
    }
    if (!ok) ok = await openAt(s, a)
    if (last && !(last.surah === 1 && last.ayah === 1)) {
      const ch = chapterById.get(s)
      setStatus(`Welcome back: ${ch ? ch.name : `surah ${s}`}, ayah ${a}.`)
    }
    playBtn.disabled = false
    if (prefs.view === 'flow') recenter()
  } catch (e) {
    frame.innerHTML = `<p class="loading" dir="ltr"></p>`
    frame.querySelector('p')!.textContent = `${(e as Error).message}. Check your connection and reload.`
    setStatus(`${(e as Error).message}. Check your connection and reload.`)
  }
  fit()
  loadReciters()
    .then((rs) => {
      reciterSel.innerHTML = rs.map((r) => `<option value="${r.id}">${r.name}</option>`).join('')
      reciterSel.value = String(rs.some((r) => r.id === prefs.reciter) ? prefs.reciter : rs[0]?.id)
    })
    .catch(() => { reciterSel.innerHTML = '<option value="7">Mishari Rashid al-`Afasy</option>' })
  // start the model download early, before the first tap
  modelReady = prepareModel()
  modelReady
    .then(() => { if (mode === 'idle') setStatus('Ready. Tap Recite and read aloud, or Listen to a reciter.') })
    .catch((e) => { modelReady = null; setStatus(friendly(e)) })
  startBtn.disabled = false
}

// ---------- development only: play the model's first sample clip, no microphone ----------
async function sampleRun() {
  const out = $('#sample')
  out.hidden = false
  out.textContent = 'Sample run: loading the model…'
  try {
    const m = await (modelReady ??= prepareModel())
    const clip = m.sampleClips[0]
    const s = await m.listen({ from: clip, pace: 'fast' })
    let text = ''
    for await (const chunk of s.chunks) { text = chunk.decoded.text; if (chunk.decoded.isFinal) break }
    const diag = await client!.diagnose()
    const result = { clip: { name: clip.name, kind: clip.kind, durationMs: clip.durationMs }, heard: text, diagnose: diag }
    out.textContent = JSON.stringify(result, null, 2)
    out.dataset.done = '1'
    console.log('[quranlab-sample]', result)
  } catch (e: any) {
    out.textContent = `Sample run failed: ${e?.code ?? ''} ${e?.message ?? e}`
    out.dataset.done = 'error'
    try { out.textContent += '\n' + JSON.stringify(await client?.diagnose(), null, 2) } catch {}
  }
}

// app shell for the home-screen app (production only; it never touches models, audio, fonts or Quran.com)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}) })
}

void boot().then(async () => {
  if (SAMPLE_FOLLOW) { await modelReady; void startRecite() } else if (SAMPLE_MODE) void sampleRun()
})
