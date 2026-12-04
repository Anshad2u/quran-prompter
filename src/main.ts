import './style.css'
import { TajweedClient } from '@quran-lab/tajweedformer'
import { loadChapters, loadAyahs, type Ayah, type Chapter } from './quran.ts'
import { Follower, type Unit } from './follow.ts'

// The SDK hears the recitation and reports what it heard. Quran Prompter only uses that to follow
// the reader's place on the page: it shows no mistakes, scores or verdicts.

type Client = Awaited<ReturnType<typeof TajweedClient.create>>
type Model = Awaited<ReturnType<Client['model']>>
type Session = Awaited<ReturnType<Model['listen']>>

const KEY = import.meta.env.VITE_QURANLAB_KEY as string | undefined
const SAMPLE_MODE = import.meta.env.DEV && new URLSearchParams(location.search).has('quranlab-sample')
// development only: ?quranlab-sample=follow feeds the model's first sample clip through the follow screen instead of the microphone
const SAMPLE_FOLLOW = SAMPLE_MODE && new URLSearchParams(location.search).get('quranlab-sample') === 'follow'

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const prefs = {
  get size() { return Number(localStorage.getItem('qp.size') ?? 44) },
  set size(v: number) { localStorage.setItem('qp.size', String(v)) },
  get translit() { return localStorage.getItem('qp.translit') !== '0' },
  set translit(v: boolean) { localStorage.setItem('qp.translit', v ? '1' : '0') },
}

$('#app').innerHTML = `
<header class="bar">
  <div class="brand"><img src="${import.meta.env.BASE_URL}icon.png" alt="" width="28" height="28"><span>Quran Prompter</span></div>
  <button id="settingsBtn" class="ghost" aria-expanded="false" aria-controls="settings">Settings</button>
</header>

<section id="setup" class="setup">
  <label class="field"><span>Surah</span><select id="surah" disabled><option>Loading…</option></select></label>
  <label class="field small"><span>From ayah</span><input id="ayah" type="number" min="1" value="1" inputmode="numeric"></label>
</section>

<section id="settings" class="settings" hidden>
  <label class="field grow"><span>Text size</span><input id="size" type="range" min="28" max="88" step="2"></label>
  <label class="toggle"><input id="translit" type="checkbox"><span>Transliteration</span></label>
</section>

<div id="status" class="status" role="status" aria-live="polite"></div>
<div id="progress" class="progress" hidden><div></div></div>

<main id="page" class="page" dir="rtl" lang="ar"></main>

<footer class="dock">
  <button id="start" class="primary" disabled>Start</button>
  <p class="note">Automatic following can be wrong and doesn't replace a qualified teacher.</p>
</footer>
<pre id="sample" class="sample" hidden></pre>
`

const page = $('#page')
const statusEl = $('#status')
const startBtn = $<HTMLButtonElement>('#start')
const surahSel = $<HTMLSelectElement>('#surah')
const ayahInput = $<HTMLInputElement>('#ayah')
const sizeInput = $<HTMLInputElement>('#size')
const translitInput = $<HTMLInputElement>('#translit')
const progress = $('#progress')

function setStatus(text: string) { statusEl.textContent = text }

// ---------- settings ----------
sizeInput.value = String(prefs.size)
translitInput.checked = prefs.translit
const applyPrefs = () => {
  document.documentElement.style.setProperty('--quran-size', `${prefs.size}px`)
  page.classList.toggle('no-translit', !prefs.translit)
}
applyPrefs()
sizeInput.oninput = () => { prefs.size = Number(sizeInput.value); applyPrefs() }
translitInput.onchange = () => { prefs.translit = translitInput.checked; applyPrefs() }
$('#settingsBtn').onclick = () => {
  const s = $('#settings'); s.hidden = !s.hidden
  $('#settingsBtn').setAttribute('aria-expanded', String(!s.hidden))
}

// ---------- the text ----------
let chapters: Chapter[] = []
let ayahs: Ayah[] = []
let wordEls: HTMLElement[][] = []
let ayahEls: HTMLElement[] = []
let loadToken = 0

async function showText() {
  const surah = Number(surahSel.value) || 1
  const ch = chapters.find((c) => c.id === surah)
  const total = ch?.verses ?? 7
  ayahInput.max = String(total)
  let from = Math.min(Math.max(1, Number(ayahInput.value) || 1), total)
  ayahInput.value = String(from)
  const token = ++loadToken
  page.innerHTML = '<p class="loading" dir="ltr">Loading text…</p>'
  try {
    const list = await loadAyahs(surah, from, total)
    if (token !== loadToken) return
    ayahs = list
    render()
    units = null
  } catch (e) {
    page.innerHTML = `<p class="loading" dir="ltr">${(e as Error).message}. Check your connection and try again.</p>`
  }
}

function render() {
  page.innerHTML = ''
  wordEls = []
  ayahEls = []
  ayahs.forEach((a) => {
    const el = document.createElement('p')
    el.className = 'ayah'
    const ws: HTMLElement[] = []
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
      el.append(span, ' ')
      ws.push(span)
    })
    const num = document.createElement('span')
    num.className = 'num'
    num.dir = 'ltr'
    num.textContent = String(a.number)
    num.setAttribute('aria-label', `Ayah ${a.number}`)
    el.append(num)
    page.append(el)
    wordEls.push(ws)
    ayahEls.push(el)
  })
}

// ---------- the model ----------
let client: Client | null = null
let model: Model | null = null
let modelReady: Promise<Model> | null = null

function friendly(e: any): string {
  const code = e?.code as string | undefined
  if (code === 'needs_connection' || code === 'download_failed') return 'Connect to the internet and try again.'
  if (code === 'microphone_denied') return 'Microphone access was refused. Allow it in your browser settings, then tap Start.'
  if (code === 'microphone_unavailable') return 'No microphone was found on this device.'
  if (code === 'runtime_unsupported') return 'This browser cannot run the recitation model. Try a current Chrome, Edge, Firefox or Safari.'
  return (e?.message as string) || 'Something went wrong. Try again later.'
}

async function prepareModel(): Promise<Model> {
  if (!KEY) throw new Error('This build has no Quran Lab key.')
  client = await TajweedClient.create({ key: KEY, appVersion: '1.0.0' })
  progress.hidden = false
  const bar = progress.firstElementChild as HTMLElement
  await client.prefetch({
    onProgress: ({ bytesDone, bytesTotal }) => {
      const pct = bytesTotal ? Math.round((bytesDone / bytesTotal) * 100) : 0
      bar.style.width = `${pct}%`
      setStatus(`Downloading the recitation model (once): ${pct}%`)
    },
  })
  setStatus('Opening the recitation model…')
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

// ---------- following ----------
let running = false
let session: Session | null = null
let follower: Follower | null = null
let lastMark: { a: number; w: number } | null = null
let takeFromAyah = 0 // ayah index where this take started

function mark(u: Unit) {
  if (lastMark && lastMark.a === u.ayahIdx && lastMark.w === u.word) return
  const prev = page.querySelector('.w.now')
  prev?.classList.remove('now')
  // words before the place read as passed; this is position only, never a judgement
  ayahEls.forEach((el, ai) => el.classList.toggle('past', ai < u.ayahIdx))
  wordEls.forEach((ws, ai) => ws.forEach((w, wi) => w.classList.toggle('done', ai < u.ayahIdx || (ai === u.ayahIdx && wi < u.word))))
  const el = wordEls[u.ayahIdx]?.[u.word]
  el?.classList.add('now')
  ayahEls[u.ayahIdx]?.classList.add('current')
  ayahEls.forEach((a, i) => { if (i !== u.ayahIdx) a.classList.remove('current') })
  if (!lastMark || lastMark.a !== u.ayahIdx || Math.abs(lastMark.w - u.word) > 0) {
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  lastMark = { a: u.ayahIdx, w: u.word }
}

async function runTake(m: Model) {
  const surah = Number(surahSel.value) || 1
  takeFromAyah = follower && follower.pos >= 0 ? units![follower.pos].ayahIdx : 0
  const s = SAMPLE_FOLLOW ? await m.listen({ from: m.sampleClips[0] }) : await m.listen({})
  session = s
  setStatus('Listening… recite from the highlighted place.')
  let endReason = ''
  const events = (async () => { for await (const ev of s.events) if (ev.type === 'ended') endReason = ev.reason })()
  for await (const chunk of s.chunks) {
    const heard = chunk.decoded.tokens.map((t) => t.id).filter((id) => id !== m.tokens.wordBar && id !== m.tokens.blank)
    const p = follower!.update(heard)
    if (p !== null) mark(units![p])
    if (follower!.pos === units!.length - 1) { await s.finish().catch(() => {}); endReason = 'end' }
  }
  await events.catch(() => {})
  // report the ayahs this take followed (the app knows them: the reader chose the surah and place)
  const toIdx = follower!.pos >= 0 ? units![follower!.pos].ayahIdx : takeFromAyah
  if (follower!.pos >= 0) s.reportRecited(surah, ayahs[takeFromAyah].number, ayahs[Math.max(toIdx, takeFromAyah)].number)
  session = null
  return endReason
}

async function start() {
  if (running) return stop()
  running = true
  startBtn.textContent = 'Stop'
  startBtn.classList.add('on')
  surahSel.disabled = ayahInput.disabled = true
  try {
    const m = model ?? (await (modelReady ??= prepareModel()))
    if (!units) {
      setStatus('Preparing the page…')
      units = await buildUnits(m)
    }
    if (!units.length) throw new Error('This model build has no ayah reference, so the page cannot follow along.')
    follower = new Follower(units)
    lastMark = null
    wordEls[0]?.[0]?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    while (running) {
      const reason = await runTake(m)
      if (reason === 'end') { setStatus('End of the surah. May Allah accept it.'); break }
      if (reason === 'hidden' || reason === 'background') { setStatus('Paused while the page was hidden. Tap Start to go on.'); resumeOnShow = true; break }
      if (reason === 'error' || reason === 'interrupted') { setStatus('Listening stopped. Tap Start to go on.'); break }
      if (SAMPLE_FOLLOW) { setStatus(`Sample followed to ayah ${follower.pos >= 0 ? ayahs[units[follower.pos].ayahIdx].number : 0}, word ${currentWord()}`); page.dataset.sampleDone = '1'; break }
      // a take reached its length limit or ended on its own: keep listening from the same place
    }
  } catch (e) {
    setStatus(friendly(e))
  } finally {
    running = false
    startBtn.textContent = 'Start'
    startBtn.classList.remove('on')
    surahSel.disabled = ayahInput.disabled = false
  }
}

let resumeOnShow = false
async function stop() {
  running = false
  setStatus('Stopped.')
  await session?.finish().catch(() => {})
}

startBtn.onclick = () => { void start() }
surahSel.onchange = () => { ayahInput.value = '1'; void showText() }
ayahInput.onchange = () => { void showText() }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && resumeOnShow) { resumeOnShow = false; setStatus('Welcome back. Tap Start to go on.') }
})

// ---------- boot ----------
async function boot() {
  try {
    chapters = await loadChapters()
    surahSel.innerHTML = chapters.map((c) => `<option value="${c.id}">${c.id}. ${c.name} — ${c.translated}</option>`).join('')
    surahSel.disabled = false
    await showText()
  } catch (e) {
    setStatus(`${(e as Error).message}. Check your connection and reload.`)
  }
  // start the model download early, before the first tap
  modelReady = prepareModel()
  modelReady
    .then(() => { startBtn.disabled = false; setStatus('Ready. Pick a surah and ayah, then tap Start.') })
    .catch((e) => { startBtn.disabled = false; modelReady = null; setStatus(friendly(e)) })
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
  if (SAMPLE_FOLLOW) { await modelReady; void start() } else if (SAMPLE_MODE) void sampleRun()
})

function currentWord(): number { return lastMark ? lastMark.w + 1 : 0 }
