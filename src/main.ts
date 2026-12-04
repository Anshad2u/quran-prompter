import './style.css'
import { TajweedClient } from '@quran-lab/tajweedformer'
import {
  loadChapters, loadAyahs, loadReciters, loadSurahAudio, loadTranslations, TRANSLATIONS,
  type Ayah, type Chapter, type AyahAudio,
} from './quran.ts'
import { Follower, type Unit } from './follow.ts'

// The SDK hears the recitation and reports what it heard. Quran Prompter only uses that to follow
// the reader's place on the page: it shows no mistakes, scores or verdicts. Memorization mode reveals
// words by that same place only. The reciter playback ("Listen") lights words by Quran.com's own audio
// timings and never runs while the microphone is listening.

type Client = Awaited<ReturnType<typeof TajweedClient.create>>
type Model = Awaited<ReturnType<Client['model']>>
type Session = Awaited<ReturnType<Model['listen']>>

const KEY = import.meta.env.VITE_QURANLAB_KEY as string | undefined
const params = new URLSearchParams(location.search)
const SAMPLE_MODE = import.meta.env.DEV && params.has('quranlab-sample')
// development only: ?quranlab-sample=follow feeds the model's first sample clip through the follow screen instead of the microphone
const SAMPLE_FOLLOW = SAMPLE_MODE && params.get('quranlab-sample') === 'follow'
const SILENCE_MS = 2500 // a take ends after this much quiet following speech; the app then listens again
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

// ---------- saved settings and place (this device only) ----------
const store = {
  num(k: string, d: number) { const v = localStorage.getItem(k); return v === null ? d : Number(v) },
  bool(k: string, d: boolean) { const v = localStorage.getItem(k); return v === null ? d : v === '1' },
  set(k: string, v: number | boolean | string) { localStorage.setItem(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)) },
}
const prefs = {
  size: store.num('qp.size', innerWidth < 520 ? 40 : 52),
  translit: store.bool('qp.translit', false),
  translation: store.bool('qp.tl', false),
  translationId: store.num('qp.tlId', 20),
  memorize: store.bool('qp.memo', false),
  reciter: store.num('qp.reciter', 7),
  // 'pick': the reader picks a passage and Quran Lab follows it; 'find': Tilawa finds the place from anywhere
  source: (localStorage.getItem('qp.src') === 'find' ? 'find' : 'pick') as 'pick' | 'find',
}
type Last = { surah: number; ayah: number }
function readLast(): Last | null {
  try { const v = JSON.parse(localStorage.getItem('qp.last') ?? 'null'); return v && v.surah ? v : null } catch { return null }
}
function saveLast(l: Last) { localStorage.setItem('qp.last', JSON.stringify(l)) }

// small line icons drawn for this app (24px grid, stroke = currentColor)
const ico = (d: string) => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON = {
  up: ico('<path d="M6 15l6-6 6 6"/>'),
  down: ico('<path d="M6 9l6 6 6-6"/>'),
  mic: ico('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  stop: ico('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>'),
  listen: ico('<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>'),
  pause: ico('<path d="M9 6v12M15 6v12"/>'),
  menu: ico('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  back: ico('<path d="M15 6l-6 6 6 6"/>'),
  chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
}

$('#app').innerHTML = `
<header id="top" class="chrome top">
  <div class="bar">
    <img class="logo" src="${import.meta.env.BASE_URL}icon-192.png" alt="" width="30" height="30">
    <button id="where" class="where" aria-haspopup="dialog" aria-controls="pickSheet" disabled>
      <span class="where-main"><b id="whereName">Loading…</b>${ICON.chevron}</span>
      <span id="whereSub" class="where-sub">Quran Prompter</span>
    </button>
    <button id="settingsBtn" class="iconbtn" aria-haspopup="dialog" aria-controls="settingsSheet" aria-label="Menu and settings">${ICON.menu}</button>
  </div>
  <div id="status" class="status" role="status" aria-live="polite"></div>
  <div id="progress" class="progress" hidden><div></div></div>
</header>

<div id="live" class="live" aria-hidden="true"><i></i><span></span></div>

<section id="resume" class="resume" hidden>
  <button id="resumeBtn" class="resume-btn"><span>Continue where you stopped</span><b id="resumeWhere"></b></button>
  <button id="resumeX" class="iconbtn small" aria-label="Dismiss">✕</button>
</section>

<main id="page" class="page" dir="rtl" lang="ar"></main>
<footer class="page-foot">
  <p>Automatic following can be wrong and doesn't replace a qualified teacher.</p>
</footer>

<nav id="dock" class="chrome dock" aria-label="Prompter controls">
  <div class="modes" role="radiogroup" aria-label="How to start">
    <button id="srcPick" role="radio" class="seg">Pick a passage</button>
    <button id="srcFind" role="radio" class="seg">Find my place</button>
  </div>
  <div class="controls">
    <button id="play" class="ctl" disabled aria-label="Listen to a reciter">${ICON.listen}<span>Listen</span></button>
    <button id="prev" class="ctl" aria-label="Previous ayah" aria-keyshortcuts="P">${ICON.up}<span>Previous</span></button>
    <button id="start" class="ctl main" disabled aria-label="Recite">${ICON.mic}<span>Recite</span></button>
    <button id="next" class="ctl" aria-label="Next ayah" aria-keyshortcuts="N">${ICON.down}<span>Next</span></button>
    <button id="moreBtn" class="ctl" aria-haspopup="dialog" aria-controls="settingsSheet" aria-label="Settings">${ICON.menu}<span>Settings</span></button>
  </div>
  <p class="note">Automatic following can be wrong and doesn't replace a qualified teacher.</p>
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
    <label class="field"><span>Text size <output id="sizeOut"></output></span><input id="size" type="range" min="28" max="120" step="2"></label>
    <div class="toggles">
      <label class="toggle"><span>Memorization<small>words appear as you recite</small></span><input id="memo" type="checkbox" role="switch"></label>
      <label class="toggle"><span>English translation</span><input id="tl" type="checkbox" role="switch"></label>
      <label class="toggle"><span>Transliteration</span><input id="translit" type="checkbox" role="switch"></label>
    </div>
    <label class="field"><span>Translation</span><select id="tlId">${TRANSLATIONS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select></label>
    <label class="field"><span>Reciter for Listen</span><select id="reciter"><option value="7">Loading…</option></select></label>
    <div class="about">
      <h3>How it works</h3>
      <p><b>Pick a passage</b>: choose a surah and ayah, tap Recite, and the page follows you word by word. <b>Find my place</b>: tap Recite and start anywhere; the page finds you. <b>Previous / Next</b> move the starting place by one ayah; you can also tap a word to start from it.</p>
      <p class="warn">Automatic following can be wrong and doesn't replace a qualified teacher.</p>
      <h3>Add to your home screen</h3>
      <p id="installHint">iPhone or iPad: tap Share, then Add to Home Screen. Android: open the browser menu and choose Install app. It then opens full screen like an app.</p>
      <button id="installBtn" class="pill" hidden>Install app</button>
      <h3>Credits</h3>
      <p>Text, translation, reciters and audio timing from Quran.com. Pick a passage listens with Quran Lab's TajweedFormer, on this device. Find my place uses <a href="https://tilawa.dev" target="_blank" rel="noopener">Tilawa</a> (code MIT; models <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, trained on Tarteel's tlog, CC BY 4.0, and other open data), on this device.</p>
    </div>
  </div>
</section>

<audio id="audio" preload="auto"></audio>
<pre id="sample" class="sample" hidden></pre>
`

const page = $('#page')
const statusEl = $('#status')
const startBtn = $<HTMLButtonElement>('#start')
const playBtn = $<HTMLButtonElement>('#play')
const prevBtn = $<HTMLButtonElement>('#prev')
const nextBtn = $<HTMLButtonElement>('#next')
const whereBtn = $<HTMLButtonElement>('#where')
const sizeInput = $<HTMLInputElement>('#size')
const translitInput = $<HTMLInputElement>('#translit')
const tlInput = $<HTMLInputElement>('#tl')
const tlIdSel = $<HTMLSelectElement>('#tlId')
const memoInput = $<HTMLInputElement>('#memo')
const reciterSel = $<HTMLSelectElement>('#reciter')
const progress = $('#progress')
const audio = $<HTMLAudioElement>('#audio')
const live = $('#live')
const dock = $('#dock')

function setStatus(text: string) { statusEl.textContent = text }

// the passage on screen: its surah and the ayah the page starts from
let surahNow = 1
let fromAyah = 1

// keep the page clear of the bottom bar, whatever its height (safe area, wrapping)
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--dock-h', `${Math.ceil(dock.getBoundingClientRect().height)}px`)
}).observe(dock)

// ---------- settings ----------
sizeInput.value = String(prefs.size)
translitInput.checked = prefs.translit
tlInput.checked = prefs.translation
tlIdSel.value = String(prefs.translationId)
memoInput.checked = prefs.memorize
const applyPrefs = () => {
  document.documentElement.style.setProperty('--quran-size', `${prefs.size}px`)
  $('#sizeOut').textContent = `${prefs.size}px`
  page.classList.toggle('no-translit', !prefs.translit)
  page.classList.toggle('no-tl', !prefs.translation)
  page.classList.toggle('memo', prefs.memorize)
}
applyPrefs()
sizeInput.oninput = () => { prefs.size = Number(sizeInput.value); store.set('qp.size', prefs.size); applyPrefs(); recenter() }
translitInput.onchange = () => { prefs.translit = translitInput.checked; store.set('qp.translit', prefs.translit); applyPrefs() }
memoInput.onchange = () => { prefs.memorize = memoInput.checked; store.set('qp.memo', prefs.memorize); applyPrefs() }
tlInput.onchange = () => { prefs.translation = tlInput.checked; store.set('qp.tl', prefs.translation); applyPrefs(); void fillTranslations() }
tlIdSel.onchange = () => { prefs.translationId = Number(tlIdSel.value); store.set('qp.tlId', prefs.translationId); void fillTranslations(true) }
reciterSel.onchange = () => { prefs.reciter = Number(reciterSel.value); store.set('qp.reciter', prefs.reciter) }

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
$('#settingsBtn').onclick = () => showSheet($('#settingsSheet'))
$('#moreBtn').onclick = () => showSheet($('#settingsSheet'))

// the surah and ayah picker: surahs, then the ayahs of the one tapped
const surahList = $('#surahList')
const surahSearch = $<HTMLInputElement>('#surahSearch')
function pickLevel(surah: number | null) {
  $('#pickSurahs').hidden = surah !== null
  $('#pickAyahs').hidden = surah === null
  $('#pickBack').hidden = surah === null
  const ch = surah === null ? null : chapters.find((c) => c.id === surah)
  $('#pickTitle').textContent = ch ? `${ch.id}. ${ch.name}` : 'Choose a surah'
  if (ch) {
    const grid = $('#ayahGrid')
    grid.innerHTML = ''
    for (let i = 1; i <= ch.verses; i++) {
      const b = document.createElement('button')
      b.className = 'num-btn'
      b.textContent = String(i)
      if (ch.id === surahNow && place && ayahs[place.a]?.number === i) b.classList.add('here')
      b.onclick = () => { closeSheet(); goTo(ch.id, i) }
      grid.append(b)
    }
  }
}
function fillSurahList() {
  const q = surahSearch.value.trim().toLowerCase().replace(/[-'`ʿʾ’\s]/g, '')
  const items = chapters.filter((c) => !q || String(c.id) === q || String(c.id).startsWith(q) && /^\d+$/.test(q)
    || c.name.toLowerCase().replace(/[-'`ʿʾ’\s]/g, '').includes(q) || c.translated.toLowerCase().replace(/\s/g, '').includes(q) || c.nameArabic.includes(surahSearch.value.trim()))
  surahList.innerHTML = ''
  for (const c of items) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = 'row' + (c.id === surahNow ? ' here' : '')
    b.innerHTML = `<span class="badge"></span><span class="row-main"><b></b><small></small></span><span class="ar-name" lang="ar" dir="rtl"></span>`
    b.querySelector('.badge')!.textContent = String(c.id)
    b.querySelector('b')!.textContent = c.name
    b.querySelector('small')!.textContent = `${c.translated} · ${c.verses} ayahs`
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

function updateWhere() {
  const ch = chapters.find((c) => c.id === surahNow)
  const n = place ? ayahs[place.a]?.number : fromAyah
  $('#whereName').textContent = ch ? `${ch.id}. ${ch.name}` : `Surah ${surahNow}`
  $('#whereSub').textContent = `Ayah ${n ?? 1}${ch ? ` of ${ch.verses}` : ''} · ${prefs.source === 'find' ? 'Find my place' : 'Pick a passage'}`
}

// install as an app (Chrome, Edge, Android offer a prompt; Safari uses Share > Add to Home Screen)
let installEvt: any = null
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#installBtn').hidden = false })
$('#installBtn').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('#installBtn').hidden = true }
if (matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone) $('#installHint').textContent = 'Quran Prompter is installed on this device.'

// ---------- the text ----------
let chapters: Chapter[] = []
let ayahs: Ayah[] = []
let flat: HTMLElement[] = [] // every word on the page, in reading order
let flatStart: number[] = [] // index in flat of each ayah's first word
let ayahEls: HTMLElement[] = []
let tlEls: HTMLElement[] = []
let loadToken = 0
let translationsFor = '' // "<surah>:<from>:<id>" the .tl lines hold

const currentSurah = () => surahNow

async function showText(): Promise<boolean> {
  const surah = currentSurah()
  const ch = chapters.find((c) => c.id === surah)
  const total = ch?.verses ?? 7
  const from = Math.min(Math.max(1, fromAyah || 1), total)
  fromAyah = from
  const token = ++loadToken
  updateWhere()
  page.innerHTML = '<p class="loading" dir="ltr">Loading text…</p>'
  try {
    const list = await loadAyahs(surah, from, total)
    if (token !== loadToken) return false
    ayahs = list
    render(ch)
    units = null
    audioMap = null
    translationsFor = ''
    saveLast({ surah, ayah: from })
    void fillTranslations()
    window.scrollTo({ top: 0 })
    updateWhere()
    return true
  } catch (e) {
    page.innerHTML = `<p class="loading" dir="ltr">${(e as Error).message}. Check your connection and try again.</p>`
    return false
  }
}

function render(ch?: Chapter) {
  page.innerHTML = ''
  flat = []; flatStart = []; ayahEls = []; tlEls = []
  clearMarks()
  if (ch) {
    const h = document.createElement('header')
    h.className = 'surah-title'
    h.innerHTML = `<span class="ar-name"></span><span class="en-name" dir="ltr" lang="en"></span>`
    h.querySelector('.ar-name')!.textContent = ch.nameArabic
    h.querySelector('.en-name')!.textContent = `${ch.name} · ${ch.translated}`
    page.append(h)
  }
  ayahs.forEach((a) => {
    const el = document.createElement('div')
    el.className = 'ayah'
    const line = document.createElement('p')
    line.className = 'line'
    flatStart.push(flat.length)
    a.words.forEach((w) => {
      const span = document.createElement('span')
      span.className = 'w'
      const ar = document.createElement('span')
      ar.className = 'ar'
      ar.textContent = w.text
      span.append(ar)
      if (w.translit) {
        const tr = document.createElement('span')
        tr.className = 'tr'
        tr.dir = 'ltr'
        tr.lang = 'en'
        tr.textContent = w.translit
        span.append(tr)
      }
      line.append(span, ' ')
      flat.push(span)
    })
    const num = document.createElement('span')
    num.className = 'num'
    num.dir = 'ltr'
    num.textContent = String(a.number)
    num.setAttribute('aria-label', `Ayah ${a.number}`)
    line.append(num)
    const tl = document.createElement('p')
    tl.className = 'tl'
    tl.dir = 'ltr'
    tl.lang = 'en'
    el.append(line, tl)
    page.append(el)
    ayahEls.push(el)
    tlEls.push(tl)
  })
}

async function fillTranslations(force = false) {
  if (!prefs.translation || !ayahs.length) return
  const surah = currentSurah()
  const from = ayahs[0].number
  const want = `${surah}:${from}:${prefs.translationId}`
  if (!force && translationsFor === want) return
  const token = loadToken
  try {
    const map = await loadTranslations(surah, from, ayahs[ayahs.length - 1].number, prefs.translationId)
    if (token !== loadToken) return
    ayahs.forEach((a, i) => { tlEls[i].textContent = map.get(a.key) ?? '' })
    translationsFor = want
  } catch (e) {
    setStatus(`${(e as Error).message}. The translation will show when the connection is back.`)
  }
}

// ---------- the place: lighting words, keeping the line centred ----------
let cur = -1 // flat index of the current word, -1 when none
let curAyah = -1
let curWhole = false
let place: { a: number; w: number } | null = null
let lastSavedAyah = -1

function clearMarks() {
  page.querySelectorAll('.now,.done,.past,.current,.whole').forEach((e) => e.classList.remove('now', 'done', 'past', 'current', 'whole'))
  cur = -1; curAyah = -1; curWhole = false; place = null
}

/** Light word w of ayah a (w < 0: the whole ayah, when the audio has no word timings). Position only. */
function mark(a: number, w: number) {
  if (a < 0 || a >= ayahs.length) return
  const whole = w < 0
  const word = Math.max(0, Math.min(ayahs[a].words.length - 1, w))
  const f = flatStart[a] + (whole ? 0 : word)
  if (f === cur && whole === curWhole) return
  const lo = Math.min(cur < 0 ? 0 : cur, f)
  const hi = Math.max(cur, f)
  for (let i = lo; i <= hi && i < flat.length; i++) flat[i].classList.toggle('done', i < f)
  if (cur >= 0) flat[cur]?.classList.remove('now')
  if (!whole) flat[f].classList.add('now')
  const alo = Math.min(curAyah < 0 ? 0 : curAyah, a)
  const ahi = Math.max(curAyah, a)
  for (let i = alo; i <= ahi; i++) ayahEls[i].classList.toggle('past', i < a)
  if (curAyah >= 0 && curAyah !== a) ayahEls[curAyah].classList.remove('current', 'whole')
  ayahEls[a].classList.add('current')
  ayahEls[a].classList.toggle('whole', whole)
  cur = f; curAyah = a; curWhole = whole
  place = { a, w: word }
  if (a !== lastSavedAyah) { lastSavedAyah = a; saveLast({ surah: currentSurah(), ayah: ayahs[a].number }); updateWhere() }
  centerOn(flat[f])
}

let scrollAnim = 0
function centerOn(el: HTMLElement | undefined, force = false) {
  if (!el) return
  const r = el.getBoundingClientRect()
  const c = r.top + r.height / 2
  const target = window.innerHeight * 0.42
  // move only when the line changed (the word is off the reading line), so the page glides line by line
  if (!force && Math.abs(c - target) < r.height * 0.6) return
  const to = Math.max(0, window.scrollY + c - target)
  if (reducedMotion) { window.scrollTo({ top: to }); return }
  cancelAnimationFrame(scrollAnim)
  const from = window.scrollY
  const t0 = performance.now()
  const dur = 650
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / dur)
    const e = 1 - Math.pow(1 - k, 3)
    window.scrollTo({ top: from + (to - from) * e })
    if (k < 1) scrollAnim = requestAnimationFrame(step)
  }
  scrollAnim = requestAnimationFrame(step)
}
function recenter() { if (cur >= 0) centerOn(flat[cur], true) }
window.addEventListener('resize', recenter)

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
  for (const b of [$('#srcPick'), $('#srcFind')]) (b as HTMLButtonElement).disabled = m !== 'idle'
  if (m === 'idle') { clearTimeout(hideTimer); document.body.classList.remove('chrome-hidden'); void keepAwake(false) }
  else { closeSheet(); scheduleHide(); void keepAwake(true) }
}

page.addEventListener('click', (e) => {
  if (mode === 'idle') {
    // tap a word to start from it
    const w = (e.target as HTMLElement).closest('.w') as HTMLElement | null
    const f = w ? flat.indexOf(w) : -1
    if (f < 0) return
    let a = 0
    while (a + 1 < flatStart.length && flatStart[a + 1] <= f) a++
    mark(a, f - flatStart[a])
    setStatus(`Ready from ayah ${ayahs[a].number}, word ${f - flatStart[a] + 1}. Tap Recite, or Listen.`)
    return
  }
  if (document.body.classList.contains('chrome-hidden')) showChrome()
  else { clearTimeout(hideTimer); document.body.classList.add('chrome-hidden') }
})
// a tap anywhere outside the text (the empty margins, the header, the bar) brings the controls back too
document.addEventListener('pointerdown', (e) => {
  if (mode === 'idle' || !document.body.classList.contains('chrome-hidden')) return
  if (!(e.target as HTMLElement).closest('#page')) showChrome(5000)
})
for (const el of [$('#top'), $('#dock')]) el.addEventListener('pointerdown', () => { if (mode !== 'idle') showChrome(5000) })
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
  client = await TajweedClient.create({ key: KEY, appVersion: '1.2.0' })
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

async function buildUnits(m: Model): Promise<Unit[]> {
  const ref = m.reference
  if (!ref) return []
  const bar = m.tokens.wordBar
  const blank = m.tokens.blank
  const out: Unit[] = []
  for (let ai = 0; ai < ayahs.length; ai++) {
    const a = ayahs[ai]
    const surah = Number(a.key.split(':')[0])
    const r = await ref.units(surah, a.number)
    const shown = a.words.length
    const minW = r.words.length ? Math.min(...r.words) : 0
    const count = r.wordCount || shown
    for (let i = 0; i < r.units.length; i++) {
      const id = r.units[i]
      if (id === bar || id === blank) continue
      const w0 = r.words[i] - minW
      // reference word index -> displayed word (they normally match one to one)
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
  const surah = currentSurah()
  const fromIdx = follower!.pos >= 0 ? units![follower!.pos].ayahIdx : (place?.a ?? 0)
  const s = SAMPLE_FOLLOW ? await m.listen({ from: m.sampleClips[0] }) : await m.listen({ endOnSilenceMs: SILENCE_MS })
  session = s
  setStatus('Listening… recite from the highlighted place.')
  let reason = ''
  let chunks = 0
  let moved = false
  const events = (async () => { for await (const ev of s.events) if (ev.type === 'ended') reason = ev.reason })()
  for await (const chunk of s.chunks) {
    chunks++
    const heard = chunk.decoded.tokens.map((t) => t.id).filter((id) => id !== m.tokens.wordBar && id !== m.tokens.blank)
    const p = follower!.update(heard)
    if (p !== null) { moved = true; mark(units![p].ayahIdx, units![p].word) }
    if (follower!.pos === units!.length - 1 && mode === 'recite') { await s.finish().catch(() => {}); reason = 'end' }
  }
  await events.catch(() => {})
  // one report per take: the ayahs this take followed (the app knows them, the reader chose the surah and place)
  if (moved) {
    const toIdx = units![follower!.pos].ayahIdx
    s.reportRecited(surah, ayahs[Math.min(fromIdx, toIdx)].number, ayahs[Math.max(fromIdx, toIdx)].number)
  }
  session = null
  return { reason: reason === 'end' ? 'end' : reason, chunks }
}

async function startRecite() {
  if (mode === 'recite') return stopRecite()
  if (mode === 'play') stopPlay()
  setMode('recite')
  try {
    const m = model ?? (await (modelReady ??= prepareModel()))
    if (!units) {
      setStatus('Preparing the page…')
      units = await buildUnits(m)
    }
    if (!units.length) throw new Error('This model build has no ayah reference, so the page cannot follow along.')
    follower = new Follower(units)
    follower.pos = unitBeforePlace(units)
    centerOn(flat[Math.max(0, cur)] ?? flat[0], true)
    let empty = 0
    while (modeNow() === 'recite') {
      const t0 = performance.now()
      const { reason, chunks } = await runTake(m)
      if (modeNow() !== 'recite') break
      if (SAMPLE_FOLLOW) {
        setStatus(`Sample followed to ayah ${place ? ayahs[place.a].number : 0}, word ${place ? place.w + 1 : 0}`)
        page.dataset.sampleDone = '1'
        break
      }
      if (reason === 'end') {
        // the surah is done: back to the top and straight back to listening
        clearMarks()
        follower.pos = -1
        setStatus('End of the surah. Listening again from the top.')
        window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' })
        continue
      }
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

// ---------- Listen: a reciter plays the ayahs, the words light up with the audio ----------
let audioMap: Map<string, AyahAudio> | null = null
let audioFor = ''
let playIdx = -1
let playRaf = 0
const nextAudio = new Audio()
nextAudio.preload = 'auto'

async function startPlay() {
  if (mode === 'play') return stopPlay(true)
  if (mode === 'recite') await stopRecite() // the microphone is off before any audio plays
  if (!ayahs.length) return
  setMode('play')
  try {
    const want = `${prefs.reciter}:${currentSurah()}`
    if (!audioMap || audioFor !== want) {
      setStatus('Loading the recitation…')
      audioMap = await loadSurahAudio(prefs.reciter, currentSurah())
      audioFor = want
    }
    if (modeNow() !== 'play') return
    const reciter = reciterSel.selectedOptions[0]?.textContent ?? 'the reciter'
    setStatus(`Playing ${reciter}. Tap Stop to end.`)
    await playAyah(place ? place.a : 0)
  } catch (e) {
    setStatus(friendly(e))
    stopPlay()
  }
}

async function playAyah(i: number) {
  if (mode !== 'play' || !audioMap) return
  if (i >= ayahs.length) { stopPlay(); setStatus('End of the surah.'); return }
  const info = audioMap.get(ayahs[i].key)
  if (!info) { setStatus(`No audio for ayah ${ayahs[i].number} from this reciter.`); stopPlay(); return }
  playIdx = i
  audio.src = info.url
  const next = ayahs[i + 1] && audioMap.get(ayahs[i + 1].key)
  if (next) nextAudio.src = next.url
  mark(i, info.words.length ? info.words[0].word : -1)
  await audio.play()
  cancelAnimationFrame(playRaf)
  const tick = () => {
    if (mode !== 'play' || playIdx !== i) return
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
audio.addEventListener('ended', () => { if (mode === 'play') void playAyah(playIdx + 1).catch((e) => { setStatus(friendly(e)); stopPlay() }) })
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

function setSource(src: 'pick' | 'find') {
  prefs.source = src
  store.set('qp.src', src)
  $('#srcPick').setAttribute('aria-checked', String(src === 'pick'))
  $('#srcFind').setAttribute('aria-checked', String(src === 'find'))
  document.body.classList.toggle('find', src === 'find')
  updateWhere()
  if (mode === 'idle') {
    setStatus(src === 'find'
      ? 'Find my place: tap Recite and start anywhere in the Quran. The page finds you.'
      : 'Pick a surah and ayah, then tap Recite.')
  }
  if (src === 'find') void ensureFinder()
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
      if (p.surah !== currentSurah() || !ayahs.some((a) => a.number === p.ayah)) {
        surahNow = p.surah
        fromAyah = 1
        await showText()
        const ch = chapters.find((c) => c.id === p.surah)
        setStatus(`Found you in ${ch ? ch.name : `surah ${p.surah}`}, ayah ${p.ayah}.`)
      }
      const ai = ayahs.findIndex((a) => a.number === p.ayah)
      if (ai >= 0) mark(ai, p.word - 1)
    }
  } finally { jumping = false }
}

async function startFind() {
  if (mode === 'play') stopPlay()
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

$('#srcPick').onclick = () => { if (mode === 'idle') setSource('pick') }
$('#srcFind').onclick = () => { if (mode === 'idle') setSource('find') }
setSource(prefs.source)

startBtn.onclick = () => {
  if (mode === 'recite') { void stopRecite(); return }
  if (prefs.source === 'find') void startFind()
  else void startRecite()
}
playBtn.onclick = () => { void startPlay() }
prevBtn.onclick = () => { void stepAyah(-1) }
nextBtn.onclick = () => { void stepAyah(1) }
document.addEventListener('keydown', (e) => {
  if (openSheet || e.ctrlKey || e.metaKey || e.altKey) return
  const t = e.target as HTMLElement
  if (t.closest('input, select, textarea, button')) return
  const k = e.key.toLowerCase()
  if (k === 'n' || k === 'j') { e.preventDefault(); void stepAyah(1) }
  else if (k === 'p' || k === 'k') { e.preventDefault(); void stepAyah(-1) }
  else if (k === ' ') { e.preventDefault(); startBtn.click() }
  else if (k === 'l') { e.preventDefault(); playBtn.click() }
})

// ---------- moving the place: a chosen passage, or one ayah back or forward ----------
let navBusy = false

/** Open surah `surah` with ayah `ayah` as the place (the page starts a few ayahs earlier when `context`). */
async function goTo(surah: number, ayah: number, context = 0) {
  if (navBusy) return
  navBusy = true
  try {
    if (mode !== 'idle') { if (mode === 'play') stopPlay(); else await stopRecite() }
    $('#resume').hidden = true
    surahNow = surah
    fromAyah = Math.max(1, ayah - context)
    if (!(await showText())) return
    const ai = ayahs.findIndex((a) => a.number === ayah)
    if (ai >= 0) { mark(ai, 0); centerOn(flat[cur], true) }
    if (mode === 'idle') setStatus(prefs.source === 'find' ? 'Tap Recite and start anywhere.' : `Ready from ayah ${ayah}. Tap Recite, or Listen.`)
  } finally { navBusy = false }
}

async function stepAyah(d: 1 | -1) {
  if (!ayahs.length || navBusy) return
  const base = place ? place.a : -1
  const i = base + d
  if (i >= 0 && i < ayahs.length) {
    if (mode === 'play') { void playAyah(i).catch((e) => { setStatus(friendly(e)); stopPlay() }); return }
    mark(i, 0)
    centerOn(flat[cur], true)
    // a take already open goes on from the new place
    if (mode === 'recite' && prefs.source === 'pick' && follower && units) follower.pos = unitBeforePlace(units)
    if (mode === 'idle') setStatus(`Ready from ayah ${ayahs[i].number}. Tap Recite, or Listen.`)
    return
  }
  const ch = chapters.find((c) => c.id === surahNow)
  if (i < 0) {
    const first = ayahs[0].number
    if (first > 1) return goTo(surahNow, first - 1, 9)
    if (surahNow > 1) { const pc = chapters.find((c) => c.id === surahNow - 1); return goTo(surahNow - 1, pc?.verses ?? 1, 9) }
    setStatus('This is the first ayah of the Quran.')
  } else {
    if (ch && surahNow < 114) return goTo(surahNow + 1, 1)
    setStatus('This is the last ayah of the Quran.')
  }
}

// ---------- boot ----------
async function boot() {
  const last = readLast()
  try {
    chapters = await loadChapters()
    whereBtn.disabled = false
    if (last && !(last.surah === 1 && last.ayah === 1)) {
      const ch = chapters.find((c) => c.id === last.surah)
      if (ch) {
        $('#resumeWhere').textContent = `${ch.name}, ayah ${last.ayah}`
        $('#resume').hidden = false
        $('#resumeBtn').onclick = () => {
          void goTo(last.surah, last.ayah)
        }
        $('#resumeX').onclick = () => { $('#resume').hidden = true }
      }
    }
    await showText()
    if (last) saveLast(last) // opening the page does not overwrite where the reader stopped
    playBtn.disabled = false
  } catch (e) {
    setStatus(`${(e as Error).message}. Check your connection and reload.`)
  }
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

// app shell for the home-screen app (production only; it never touches models, audio or Quran.com)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}) })
}

void boot().then(async () => {
  if (SAMPLE_FOLLOW) { await modelReady; void startRecite() } else if (SAMPLE_MODE) void sampleRun()
})
