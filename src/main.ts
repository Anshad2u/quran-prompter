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
  size: store.num('qp.size', 52),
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

$('#app').innerHTML = `
<div id="top" class="chrome top">
  <header class="bar">
    <div class="brand"><img src="${import.meta.env.BASE_URL}icon.png" alt="" width="26" height="26"><span>Quran Prompter</span></div>
    <button id="settingsBtn" class="ghost" aria-expanded="false" aria-controls="settings">Settings</button>
  </header>
  <div id="resume" class="resume" hidden>
    <button id="resumeBtn" class="resume-btn"><span>Continue where you stopped</span><b id="resumeWhere"></b></button>
    <button id="resumeX" class="ghost icon" aria-label="Dismiss">✕</button>
  </div>
  <div class="modes" role="radiogroup" aria-label="How to start">
    <button id="srcPick" role="radio" class="seg">Pick a passage</button>
    <button id="srcFind" role="radio" class="seg">Find my place</button>
  </div>
  <section class="setup">
    <label class="field"><span>Surah</span><select id="surah" disabled><option>Loading…</option></select></label>
    <label class="field small"><span>From ayah</span><input id="ayah" type="number" min="1" value="1" inputmode="numeric"></label>
  </section>
  <section id="settings" class="settings" hidden>
    <label class="field grow"><span>Text size</span><input id="size" type="range" min="32" max="120" step="2"></label>
    <div class="toggles">
      <label class="toggle"><input id="memo" type="checkbox"><span>Memorization (words appear as you recite)</span></label>
      <label class="toggle"><input id="tl" type="checkbox"><span>English translation</span></label>
      <label class="toggle"><input id="translit" type="checkbox"><span>Transliteration</span></label>
    </div>
    <label class="field"><span>Translation</span><select id="tlId">${TRANSLATIONS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select></label>
    <label class="field"><span>Reciter for Listen</span><select id="reciter"><option value="7">Loading…</option></select></label>
    <p class="credit">Text, translation, reciters and audio timing from Quran.com. Pick a passage listens with Quran Lab's TajweedFormer, on this device. Find my place listens with Tilawa, on this device.</p>
  </section>
  <div id="status" class="status" role="status" aria-live="polite"></div>
  <div id="progress" class="progress" hidden><div></div></div>
</div>

<div id="live" class="live" aria-hidden="true"><i></i><span></span></div>

<main id="page" class="page" dir="rtl" lang="ar"></main>

<footer id="dock" class="chrome dock">
  <div class="actions">
    <button id="play" class="secondary" disabled aria-label="Listen to a reciter">▶ Listen</button>
    <button id="start" class="primary" disabled>Recite</button>
  </div>
  <p class="note">Automatic following can be wrong and doesn't replace a qualified teacher.</p>
  <p class="note attr">Find my place uses <a href="https://tilawa.dev" target="_blank" rel="noopener">Tilawa</a> (code MIT; models <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, trained on Tarteel's tlog, CC BY 4.0, and other open data).</p>
</footer>
<audio id="audio" preload="auto"></audio>
<pre id="sample" class="sample" hidden></pre>
`

const page = $('#page')
const statusEl = $('#status')
const startBtn = $<HTMLButtonElement>('#start')
const playBtn = $<HTMLButtonElement>('#play')
const surahSel = $<HTMLSelectElement>('#surah')
const ayahInput = $<HTMLInputElement>('#ayah')
const sizeInput = $<HTMLInputElement>('#size')
const translitInput = $<HTMLInputElement>('#translit')
const tlInput = $<HTMLInputElement>('#tl')
const tlIdSel = $<HTMLSelectElement>('#tlId')
const memoInput = $<HTMLInputElement>('#memo')
const reciterSel = $<HTMLSelectElement>('#reciter')
const progress = $('#progress')
const audio = $<HTMLAudioElement>('#audio')
const live = $('#live')

function setStatus(text: string) { statusEl.textContent = text }

// ---------- settings ----------
sizeInput.value = String(prefs.size)
translitInput.checked = prefs.translit
tlInput.checked = prefs.translation
tlIdSel.value = String(prefs.translationId)
memoInput.checked = prefs.memorize
const applyPrefs = () => {
  document.documentElement.style.setProperty('--quran-size', `${prefs.size}px`)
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
$('#settingsBtn').onclick = () => {
  const s = $('#settings'); s.hidden = !s.hidden
  $('#settingsBtn').setAttribute('aria-expanded', String(!s.hidden))
}

// ---------- the text ----------
let chapters: Chapter[] = []
let ayahs: Ayah[] = []
let flat: HTMLElement[] = [] // every word on the page, in reading order
let flatStart: number[] = [] // index in flat of each ayah's first word
let ayahEls: HTMLElement[] = []
let tlEls: HTMLElement[] = []
let loadToken = 0
let translationsFor = '' // "<surah>:<from>:<id>" the .tl lines hold

const currentSurah = () => Number(surahSel.value) || 1

async function showText() {
  const surah = currentSurah()
  const ch = chapters.find((c) => c.id === surah)
  const total = ch?.verses ?? 7
  ayahInput.max = String(total)
  const from = Math.min(Math.max(1, Number(ayahInput.value) || 1), total)
  ayahInput.value = String(from)
  const token = ++loadToken
  page.innerHTML = '<p class="loading" dir="ltr">Loading text…</p>'
  try {
    const list = await loadAyahs(surah, from, total)
    if (token !== loadToken) return
    ayahs = list
    render(ch)
    units = null
    audioMap = null
    translationsFor = ''
    saveLast({ surah, ayah: from })
    void fillTranslations()
    window.scrollTo({ top: 0 })
  } catch (e) {
    page.innerHTML = `<p class="loading" dir="ltr">${(e as Error).message}. Check your connection and try again.</p>`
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
  if (a !== lastSavedAyah) { lastSavedAyah = a; saveLast({ surah: currentSurah(), ayah: ayahs[a].number }) }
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
  startBtn.textContent = m === 'recite' ? 'Stop' : 'Recite'
  startBtn.classList.toggle('on', m === 'recite')
  playBtn.textContent = m === 'play' ? '❚❚ Stop' : '▶ Listen'
  playBtn.classList.toggle('on', m === 'play')
  surahSel.disabled = ayahInput.disabled = m !== 'idle'
  if (m === 'idle') { clearTimeout(hideTimer); document.body.classList.remove('chrome-hidden'); void keepAwake(false) }
  else { $('#settings').hidden = true; $('#settingsBtn').setAttribute('aria-expanded', 'false'); scheduleHide(); void keepAwake(true) }
}

page.addEventListener('click', () => {
  if (mode === 'idle') return
  if (document.body.classList.contains('chrome-hidden')) showChrome()
  else { clearTimeout(hideTimer); document.body.classList.add('chrome-hidden') }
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
  client = await TajweedClient.create({ key: KEY, appVersion: '1.1.0' })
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
        surahSel.value = String(p.surah)
        ayahInput.value = '1'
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
surahSel.onchange = () => { ayahInput.value = '1'; $('#resume').hidden = true; void showText() }
ayahInput.onchange = () => { $('#resume').hidden = true; void showText() }

// ---------- boot ----------
async function boot() {
  const last = readLast()
  try {
    chapters = await loadChapters()
    surahSel.innerHTML = chapters.map((c) => `<option value="${c.id}">${c.id}. ${c.name} — ${c.translated}</option>`).join('')
    surahSel.disabled = false
    if (last && !(last.surah === 1 && last.ayah === 1)) {
      const ch = chapters.find((c) => c.id === last.surah)
      if (ch) {
        $('#resumeWhere').textContent = `${ch.name}, ayah ${last.ayah}`
        $('#resume').hidden = false
        $('#resumeBtn').onclick = () => {
          $('#resume').hidden = true
          surahSel.value = String(last.surah)
          ayahInput.value = String(last.ayah)
          void showText()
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
    .then(() => { if (mode === 'idle') setStatus('Ready. Tap Recite and read aloud, or ▶ Listen to a reciter.') })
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

void boot().then(async () => {
  if (SAMPLE_FOLLOW) { await modelReady; void startRecite() } else if (SAMPLE_MODE) void sampleRun()
})
