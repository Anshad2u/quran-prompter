// Learn mode: memorize a portion a few lines at a time, hands-free.
//
// A portion (one surah's ayah range, or a mushaf page) is cut into sessions of at most MAX_LINES mushaf lines and
// each session into steps (src/learnplan.ts). Each step goes through four levels:
//   0 Listen ×3: the chosen reciter plays only that step, its words light up, the microphone is off
//   1 Read along: the words show; recite them
//   2 First-letter hints: only each word's first letter shows
//   3 From memory: the words are hidden until you reach them
// A level passes after 2 clean takes in a row. A take is clean when Tilawa confirmed no mistake on the step's own
// words and the reader's place reached the step's last word. After a slip: the word is shown, the step plays again,
// and the reader tries again; after 3 slips at one level the step goes back one level. "I said it right" counts the
// take as clean (and takes its slips back out of the store), Skip and Back move between steps.
// Chaining: after a step that is not the first of its ayah, the ayah from its start through that step, hidden; at
// the end, the whole session hidden, twice. Then the session is saved as learned with a first review the next day.
//
// One microphone stream stays open for the whole session (src/mic.ts); each take is its own Tilawa
// startMemorization session, fed with that stream's samples only while the take is open.
import type { Chapter, AyahAudio, PWord } from './quran.ts'
import { loadPage, pageOfAyah, loadSurahAudio } from './quran.ts'
import type { Tilawa, CheckerEvent } from './engine.ts'
import { OpenMic } from './mic.ts'
import {
  planSessions, planTasks, firstLetter, inTarget, cmp, target as mkTarget,
  type LAyah, type LWord, type LSession, type Target, type Task, type Ref,
} from './learnplan.ts'
import * as store from './slips.ts'

export interface LearnDeps {
  chapter(n: number): Chapter | undefined
  chapters(): Chapter[]
  reciter(): number
  here(): { surah: number; ayah: number; page: number }
  loadModel(): Promise<Tilawa>
  status(text: string): void
  /** Stop Listen / Recite before Learn opens. */
  beforeOpen(): Promise<void>
  /** Learn's screen is shown or hidden; a session is running or not. */
  shown(open: boolean): void
  running(on: boolean): void
}

const NOTE = "Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher."
const KIDS = "Not yet tested with children's voices."
const LEVELS = ['Listen', 'Read', 'Hints', 'Memory']
const LISTENS = 3
const NEED = 2 // clean takes in a row to pass a level
const DROP_AFTER = 3 // slips at one level before going back one level
const REACH_WAIT = 1200 // ms after the place reaches the last word before the take may end…
const REACH_QUIET = 700 // …once the reader has also been quiet this long (a long madd on the last word is not cut)…
const REACH_MAX = 4000 // …or at the latest this long after reaching it
const SILENCE_END = 2500 // ms of quiet after speech that also ends a take
const SPEECH_DB = -45 // input level above this counts as speech (for the silence fallback only)

type Why = 'stop' | 'skip' | 'back' | 'ok'
class Interrupt extends Error { readonly why: Why; constructor(w: Why) { super(w); this.why = w } }

const KIND: Record<string, store.SlipKindRec> = { omitted_word: 'missed', wrong_word: 'different', added_word: 'extra', skipped_passage: 'skipped' }
const KIND_SAY: Record<store.SlipKindRec, string> = { missed: 'a missed word', different: 'a different word', extra: 'an extra word', skipped: 'a skipped part', hesitation: 'a pause' }

interface TakeResult {
  id: string
  clean: boolean
  override: boolean
  reached: boolean
  heard: boolean
  marks: CheckerEvent[]
  furthest: Ref | null
  ended: 'reached' | 'silence' | 'timeout' | 'ok'
}

export function initLearn(root: HTMLElement, deps: LearnDeps) {
  const el = document.createElement('section')
  el.id = 'learn'
  el.className = 'learn'
  el.hidden = true
  el.setAttribute('aria-labelledby', 'lrH')
  el.innerHTML = `
<div id="lrStart" class="lr-start">
  <h2 id="lrH">Learn</h2>
  <p class="lr-intro">Memorize a few lines at a time. Each part plays three times, then you recite it with the words, with first letters only, and from memory. It moves on by itself.</p>
  <div class="segs" role="radiogroup" aria-label="What to learn">
    <label class="segopt"><input type="radio" name="lrKind" value="range" id="lrKindRange" checked><span>Ayahs<small>a surah and a range</small></span></label>
    <label class="segopt"><input type="radio" name="lrKind" value="page" id="lrKindPage"><span>Page<small>one mushaf page</small></span></label>
  </div>
  <div id="lrRange" class="lr-form">
    <label class="field"><span>Surah</span><select id="lrSurah"></select></label>
    <div class="lr-row">
      <label class="field"><span>From ayah</span><input id="lrFrom" type="number" inputmode="numeric" min="1"></label>
      <label class="field"><span>To ayah</span><input id="lrTo" type="number" inputmode="numeric" min="1"></label>
    </div>
  </div>
  <div id="lrPageBox" class="lr-form" hidden>
    <label class="field"><span>Page (1–604)</span><input id="lrPage" type="number" inputmode="numeric" min="1" max="604"></label>
  </div>
  <p id="lrPlan" class="lr-plan" aria-live="polite"></p>
  <button id="lrGo" class="lr-go">Start learning</button>
  <div class="lr-due">
    <h3>Due today</h3>
    <div id="lrDue"></div>
  </div>
  <p class="lr-warn">${NOTE}</p>
  <p class="lr-kids">${KIDS}</p>
</div>
<div id="lrRun" class="lr-run" hidden>
  <div class="lr-top">
    <button id="lrX" class="iconbtn small" aria-label="Stop learning">✕</button>
    <div class="lr-where"><b id="lrTitle"></b><small id="lrSub"></small></div>
    <span id="lrMic" class="lr-mic" data-on="0" aria-live="polite"><i></i><span>Mic off</span></span>
  </div>
  <ol id="lrLevels" class="lr-levels" aria-label="Levels">${LEVELS.map((l, i) => `<li data-l="${i}">${l}</li>`).join('')}</ol>
  <p id="lrCtx" class="lr-ctx" dir="rtl" lang="ar" aria-hidden="true"></p>
  <div id="lrStep" class="lr-step" dir="rtl" lang="ar"></div>
  <p id="lrSay" class="lr-say" role="status" aria-live="polite"></p>
  <p id="lrTakes" class="lr-takes" aria-hidden="true"></p>
  <button id="lrGoOn" class="lr-go small" hidden>Continue</button>
  <div class="lr-btns">
    <button id="lrBack" class="pill">Back</button>
    <button id="lrOk" class="pill ok" disabled>I said it right</button>
    <button id="lrSkip" class="pill">Skip</button>
  </div>
  <p class="lr-warn small">${NOTE} ${KIDS}</p>
</div>`
  root.insertBefore(el, root.querySelector('.page-foot'))
  const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!
  const surahSel = q<HTMLSelectElement>('#lrSurah')
  const fromIn = q<HTMLInputElement>('#lrFrom')
  const toIn = q<HTMLInputElement>('#lrTo')
  const pageIn = q<HTMLInputElement>('#lrPage')
  const stepEl = q('#lrStep')
  const ctxEl = q('#lrCtx')
  const sayEl = q('#lrSay')
  const micEl = q('#lrMic')
  const okBtn = q<HTMLButtonElement>('#lrOk')
  const la = new Audio()
  la.preload = 'auto'

  let open = false
  let running = false
  let mic: OpenMic | null = null
  let activity: 'listen' | 'recite' | null = null
  let turn = 0 // takes opened so far (for tests and the screen)
  const plays: { key: string; from: number; to: number }[] = [] // what Listen played (ms in each ayah's file), for tests
  ;(window as any).__learn = { plays, el, store }

  // ---------- start screen ----------
  function fillSurahs() {
    if (surahSel.options.length) return
    surahSel.innerHTML = deps.chapters().map((c) => `<option value="${c.id}">${c.id}. ${c.name}</option>`).join('')
  }
  function defaults() {
    fillSurahs()
    const h = deps.here()
    const ch = deps.chapter(h.surah)
    surahSel.value = String(h.surah)
    fromIn.value = String(h.ayah)
    toIn.value = String(Math.min(ch?.verses ?? h.ayah, h.ayah + 2))
    pageIn.value = String(h.page)
  }
  const kind = () => (q<HTMLInputElement>('#lrKindPage').checked ? 'page' : 'range')
  function syncKind() { q('#lrRange').hidden = kind() !== 'range'; q('#lrPageBox').hidden = kind() !== 'page'; void preview() }
  q('#lrKindRange').onchange = syncKind
  q('#lrKindPage').onchange = syncKind
  surahSel.onchange = () => { const ch = deps.chapter(Number(surahSel.value)); fromIn.value = '1'; toIn.value = String(Math.min(ch?.verses ?? 1, 3)); void preview() }
  for (const i of [fromIn, toIn, pageIn]) i.onchange = () => void preview()

  type Spec = { kind: 'range'; surah: number; from: number; to: number } | { kind: 'page'; page: number }
  function spec(): Spec | string {
    if (kind() === 'page') {
      const p = Math.round(Number(pageIn.value))
      return p >= 1 && p <= 604 ? { kind: 'page', page: p } : 'Choose a page from 1 to 604.'
    }
    const s = Number(surahSel.value)
    const ch = deps.chapter(s)
    let f = Math.round(Number(fromIn.value)), t = Math.round(Number(toIn.value))
    if (!ch) return 'Choose a surah.'
    if (!(f >= 1)) f = 1
    if (!(t >= f)) t = f
    f = Math.min(f, ch.verses); t = Math.min(t, ch.verses)
    fromIn.value = String(f); toIn.value = String(t)
    return { kind: 'range', surah: s, from: f, to: t }
  }

  /** The words of a portion, ayah by ayah (Quran.com, by the words' own page numbers). */
  async function loadPortion(sp: Spec): Promise<LAyah[]> {
    let pages: number[]
    let keep: (a: LAyah) => boolean
    if (sp.kind === 'page') {
      pages = [sp.page, sp.page + 1].filter((n) => n <= 604)
      keep = (a) => a.words[0]?.page === sp.page
    } else {
      const ch = deps.chapter(sp.surah)
      const p1 = sp.from === 1 && ch ? ch.pages[0] : await pageOfAyah(sp.surah, sp.from)
      const p2 = sp.to === ch?.verses ? ch.pages[1] : await pageOfAyah(sp.surah, sp.to)
      if (p2 - p1 > 20) throw new Error('That is a long portion. Choose up to about 20 pages at a time.')
      pages = []
      for (let n = p1; n <= Math.min(604, p2 + 1); n++) pages.push(n)
      keep = (a) => a.surah === sp.surah && a.ayah >= sp.from && a.ayah <= sp.to
    }
    const data = await Promise.all(pages.map(loadPage))
    const byKey = new Map<string, LAyah>()
    const order: LAyah[] = []
    for (const d of data) for (const w of d.words as PWord[]) {
      if (w.type !== 'word') continue
      let a = byKey.get(w.key)
      if (!a) { a = { surah: w.surah, ayah: w.ayah, words: [] }; byKey.set(w.key, a); order.push(a) }
      a.words.push({ surah: w.surah, ayah: w.ayah, word: a.words.length + 1, text: w.uthmani || w.text, page: w.page, line: w.line })
    }
    order.sort((x, y) => x.surah - y.surah || x.ayah - y.ayah)
    return order.filter(keep)
  }

  let previewSeq = 0
  async function preview() {
    const seq = ++previewSeq
    const sp = spec()
    const out = q('#lrPlan')
    if (typeof sp === 'string') { out.textContent = sp; return }
    out.textContent = 'Planning…'
    try {
      const ss = planSessions(await loadPortion(sp))
      if (seq !== previewSeq) return
      const steps = ss.reduce((n, s) => n + s.steps.length, 0)
      out.textContent = ss.length
        ? `${ss.length === 1 ? 'One session' : `${ss.length} sessions`} of up to 6 lines · ${steps} step${steps === 1 ? '' : 's'}${ss.length > 1 ? ` · first: ayahs ${ss[0].fromAyah}–${ss[0].toAyah}` : ''}`
        : 'No ayahs found there.'
    } catch (e) { if (seq === previewSeq) out.textContent = (e as Error).message }
  }

  function renderDue() {
    const box = q('#lrDue')
    const due = store.dueToday()
    const week = Date.now() - 7 * 864e5
    const groups: [string, store.Portion[]][] = [
      ['New', due.filter((p) => !p.reviews.length)],
      ['Recent (7 days)', due.filter((p) => p.reviews.length && p.lastLearnedAt >= week)],
      ['Old', due.filter((p) => p.reviews.length && p.lastLearnedAt < week)],
    ]
    if (!due.length) {
      const next = store.portions().sort((a, b) => a.due.localeCompare(b.due))[0]
      box.innerHTML = `<p class="lr-none">Nothing due today.${next ? ` Next review: ${label(next)}, ${next.due === store.localDay(new Date(Date.now() + 864e5)) ? 'tomorrow' : next.due}.` : ''}</p>`
      return
    }
    box.innerHTML = ''
    for (const [name, list] of groups) {
      if (!list.length) continue
      const h = document.createElement('h4'); h.textContent = name; box.append(h)
      for (const p of list) {
        const b = document.createElement('button')
        b.className = 'lr-due-item'
        b.dataset.portion = p.id
        b.innerHTML = '<b></b><small></small>'
        b.querySelector('b')!.textContent = label(p)
        b.querySelector('small')!.textContent = `Learned ${new Date(p.learnedAt).toLocaleDateString('en', { day: 'numeric', month: 'short' })} · review`
        b.onclick = () => void start({ kind: 'range', surah: p.surah, from: p.fromAyah, to: p.toAyah }, p.id)
        box.append(b)
      }
    }
  }
  const label = (p: { surah: number; fromAyah: number; toAyah: number }) => {
    const ch = deps.chapter(p.surah)
    return `${ch ? ch.name : `Surah ${p.surah}`} ${p.fromAyah}${p.toAyah !== p.fromAyah ? `–${p.toAyah}` : ''}`
  }

  q('#lrGo').onclick = () => { const sp = spec(); if (typeof sp === 'string') { q('#lrPlan').textContent = sp; return } void start(sp, null) }

  // ---------- interruption: Stop, Skip, Back, I said it right ----------
  let why: Why | null = null
  const hooks = new Set<() => void>()
  function interrupt(w: Why) { why = w; for (const h of [...hooks]) h() }
  function guard() { if (why) throw new Interrupt(why) }
  function sleep(ms: number) {
    return new Promise<void>((res, rej) => {
      if (why) { rej(new Interrupt(why)); return }
      const h = () => { clearTimeout(id); hooks.delete(h); rej(new Interrupt(why!)) }
      const id = setTimeout(() => { hooks.delete(h); res() }, ms)
      hooks.add(h)
    })
  }
  let phase = ''
  function setPhase(p: string) {
    phase = p
    el.dataset.phase = p
    okBtn.disabled = !(p === 'take' || p === 'slip' || p === 'replay')
  }
  let okFlag = false
  okBtn.onclick = () => {
    if (phase === 'take') okFlag = true
    else if (phase === 'slip' || phase === 'replay') interrupt('ok')
  }
  q('#lrSkip').onclick = () => { if (running) interrupt('skip') }
  q('#lrBack').onclick = () => { if (running) interrupt('back') }
  q('#lrX').onclick = () => { if (running) interrupt('stop'); else showStart() }
  let goOn: (() => void) | null = null
  q('#lrGoOn').onclick = () => { goOn?.() }
  function waitContinue(text: string) {
    say(text)
    setPhase('paused')
    q('#lrGoOn').hidden = false
    return new Promise<void>((res, rej) => {
      const h = () => { hooks.delete(h); goOn = null; q('#lrGoOn').hidden = true; rej(new Interrupt(why!)) }
      hooks.add(h)
      goOn = () => { hooks.delete(h); goOn = null; q('#lrGoOn').hidden = true; res() }
    })
  }

  // ---------- the screen while learning ----------
  let sess: LSession | null = null
  const wordEls = new Map<string, HTMLElement>() // "ayah:word" -> the big step word
  const wk = (a: number, w: number) => `${a}:${w}`
  function say(t: string) { sayEl.textContent = t }
  function setMic(on: boolean) {
    micEl.dataset.on = on ? '1' : '0'
    micEl.querySelector('span')!.textContent = on ? 'Mic on · your turn' : 'Mic off'
  }
  function setLevel(level: number | null, labelText?: string) {
    el.dataset.level = level === null ? (labelText ?? '') : LEVELS[level].toLowerCase()
    q('#lrLevels').querySelectorAll('li').forEach((li) => {
      const l = Number(li.dataset.l)
      li.classList.toggle('on', level === l)
      li.classList.toggle('past', level !== null && l < level)
    })
    q('#lrLevels').classList.toggle('joined', level === null)
    q('#lrLevels').dataset.label = labelText ?? ''
  }
  function setTakes(clean: number, need: number) {
    q('#lrTakes').innerHTML = need ? Array.from({ length: need }, (_, i) => `<i class="${i < clean ? 'on' : ''}"></i>`).join('') : ''
  }

  function words(t: Target) {
    const out: { a: LAyah; w: LWord }[] = []
    for (const a of sess!.ayahs) for (const w of a.words) if (inTarget(t, w)) out.push({ a, w })
    return out
  }
  /** Draw a target big (the current step, a chain, the session) and the rest of the session small and faded. */
  function render(t: Target, level: number) {
    stepEl.innerHTML = ''
    wordEls.clear()
    const list = words(t)
    stepEl.className = `lr-step lv-${LEVELS[level].toLowerCase()} ${list.length > 30 ? 'xl' : list.length > 14 ? 'long' : ''}`
    let lastAyah = -1
    for (const { a, w } of list) {
      if (lastAyah >= 0 && a.ayah !== lastAyah) stepEl.append(endMark(lastAyah), ' ')
      lastAyah = a.ayah
      const s = document.createElement('span')
      s.className = 'lw'
      s.dataset.k = wk(w.ayah, w.word)
      const [fl, rest] = firstLetter(w.text)
      const b = document.createElement('b'); b.className = 'fl'; b.textContent = fl
      const r = document.createElement('span'); r.className = 'rs'; r.textContent = rest
      s.append(b, r)
      stepEl.append(s, ' ')
      wordEls.set(s.dataset.k, s)
    }
    const last = list[list.length - 1]
    if (last && last.w.word === last.a.words.length) stepEl.append(endMark(last.a.ayah))
    // the session around it, faded; the target's own words are left out there (they are shown big)
    ctxEl.innerHTML = ''
    const whole = sess!.ayahs.reduce((n, a) => n + a.words.length, 0)
    ctxEl.hidden = list.length >= whole
    for (const a of sess!.ayahs) {
      for (const w of a.words) {
        const s = document.createElement('span')
        if (inTarget(t, w)) { s.className = 'cw gap'; s.textContent = '•' }
        else { s.className = 'cw'; s.textContent = w.text }
        ctxEl.append(s, ' ')
      }
      ctxEl.append(endMark(a.ayah, 'cw'), ' ')
    }
    el.dataset.target = t.id
  }
  function endMark(n: number, cls = '') {
    const e = document.createElement('span')
    e.className = `lr-end ${cls}`
    e.textContent = String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)])
    return e
  }
  function clearWordState() { for (const e of wordEls.values()) e.classList.remove('now', 'done', 'rv', 'mk', 'mk-missed', 'mk-different', 'mk-extra', 'mk-skipped', 'lit') }
  /** Light word (a, w) and everything before it in the target (as reached / as played). */
  function lightTo(t: Target, r: Ref, cls: 'done' | 'lit') {
    for (const [k, e] of wordEls) {
      const [a, w] = k.split(':').map(Number)
      const c = cmp({ ayah: a, word: w }, r)
      e.classList.toggle('now', c === 0)
      if (c <= 0) e.classList.add(cls)
    }
    void t
  }

  // ---------- reciter audio: only the target's words ----------
  const audioMaps = new Map<string, Promise<Map<string, AyahAudio>>>()
  function audioFor(surah: number) {
    const k = `${deps.reciter()}:${surah}`
    let p = audioMaps.get(k)
    if (!p) { p = loadSurahAudio(deps.reciter(), surah); p.catch(() => audioMaps.delete(k)); audioMaps.set(k, p) }
    return p
  }
  function stopAudio() { la.pause() }
  async function playSpan(url: string, fromMs: number, toMs: number, tick: (ms: number) => void, key: string) {
    if (la.src !== url) {
      la.src = url
      await new Promise<void>((res, rej) => {
        const ok = () => { off(); res() }
        const bad = () => { off(); rej(new Error('The audio could not be played. Check your connection.')) }
        const h = () => { off(); la.pause(); rej(new Interrupt(why!)) }
        const off = () => { la.removeEventListener('loadedmetadata', ok); la.removeEventListener('error', bad); hooks.delete(h) }
        la.addEventListener('loadedmetadata', ok); la.addEventListener('error', bad); hooks.add(h)
        la.load()
      })
    }
    guard()
    la.currentTime = fromMs / 1000
    await la.play()
    const started = la.currentTime * 1000
    // a watchdog: the span's length (to the end of the file when it runs to the ayah's end) plus a margin
    const spanMs = (Number.isFinite(toMs) ? toMs : (Number.isFinite(la.duration) ? la.duration * 1000 : started + 60000)) - started
    const deadline = performance.now() + spanMs + 4000
    let stillSince = performance.now(), lastMs = -1
    await new Promise<void>((res, rej) => {
      let finished = false
      const done = () => { if (finished) return; finished = true; clear(); la.pause(); plays.push({ key, from: Math.round(started), to: Math.round(la.currentTime * 1000) }); res() }
      const h = () => { clear(); la.pause(); rej(new Interrupt(why!)) }
      const iv = setInterval(() => {
        const ms = la.currentTime * 1000
        const now = performance.now()
        el.dataset.audio = `${Math.round(ms)}|${la.paused ? 'paused' : 'playing'}|${la.ended ? 'ended' : ''}|rs${la.readyState}`
        tick(ms)
        if (ms >= toMs || la.ended) { done(); return }
        if (ms !== lastMs) { lastMs = ms; stillSince = now }
        // stalled or paused by the browser: nudge it once a second, give up at the deadline
        if (now - stillSince > 1000 && la.paused) { stillSince = now; void la.play().catch(() => {}) }
        if (now > deadline) { console.warn('Learn: audio did not finish in time', key, ms); done() }
      }, 20)
      const clear = () => { clearInterval(iv); la.removeEventListener('ended', done); hooks.delete(h) }
      la.addEventListener('ended', done)
      hooks.add(h)
    })
  }
  /** Play only the words of target t, lighting them as they are recited. */
  async function playTarget(t: Target, cls: 'lit' | 'done' = 'lit') {
    activity = 'listen'
    setMic(false)
    try {
      const map = await audioFor(t.surah)
      for (let ay = t.from.ayah; ay <= t.to.ayah; ay++) {
        guard()
        const key = `${t.surah}:${ay}`
        const info = map.get(key)
        const a = sess!.ayahs.find((x) => x.ayah === ay)
        if (!info || !a) throw new Error(`No audio for ${key} from this reciter.`)
        const n = a.words.length
        const fw = ay === t.from.ayah ? t.from.word : 1
        const lw = ay === t.to.ayah ? t.to.word : n
        const seg = (w: number) => info.words.find((s) => s.word === w - 1)
        const fromMs = fw === 1 ? 0 : (seg(fw)?.from ?? 0)
        const toMs = lw === n ? Infinity : (seg(lw)?.to ?? Infinity)
        lightTo(t, { ayah: ay, word: fw }, cls)
        await playSpan(info.url, fromMs, toMs, (ms) => {
          let w = fw
          for (const s of info.words) if (s.from <= ms && s.word + 1 >= fw && s.word + 1 <= lw) w = s.word + 1
          lightTo(t, { ayah: ay, word: w }, cls)
        }, key)
      }
    } finally { activity = null }
  }

  // ---------- one take: the microphone feeds a new Tilawa session until the target's end ----------
  let tilawa: Tilawa | null = null
  async function ensureModel() {
    if (tilawa) return tilawa
    say('Opening the recitation model…')
    tilawa = await deps.loadModel()
    deps.status('')
    return tilawa
  }

  async function take(t: Target, maxMs: number): Promise<TakeResult> {
    const tw = await ensureModel()
    guard()
    const id = `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const s = tw.startMemorization({ surah: t.surah, fromAyah: t.from.ayah, toAyah: t.to.ayah })
    const confirmed = new Map<string, CheckerEvent>()
    let furthest: Ref | null = null
    let reachedAt = 0
    let heard = false
    let lastSpeech = 0
    const off = s.subscribe((e) => {
      if (e.type === 'checker') {
        if (!inTarget(t, e.location) || !KIND[e.errorClass]) return
        if (e.state === 'confirmed') { confirmed.set(e.id, e); showMark(e) }
        else if (e.state === 'resolved' || e.state === 'uncertain') { if (confirmed.delete(e.id)) unshowMark(e) }
        return
      }
      if (e.type !== 'position' || e.state !== 'locked') return
      const best = e.observed[0]?.word
      if (!best || !inTarget(t, best)) return
      if (!furthest || cmp(best, furthest) > 0) furthest = { ayah: best.ayah, word: best.word }
      lightTo(t, furthest, 'done')
      if (!reachedAt && cmp(furthest, t.to) >= 0) reachedAt = performance.now()
    })
    turn++
    el.dataset.turn = String(turn)
    clearWordState()
    okFlag = false
    setPhase('take')
    setMic(true)
    activity = 'recite'
    const t0 = performance.now()
    mic!.onLevel = (db) => { if (db > SPEECH_DB) { heard = true; lastSpeech = performance.now() } }
    mic!.target = (pcm, rate) => { void s.pushAudio(pcm, rate).catch(() => {}) }
    let ended: TakeResult['ended'] = 'timeout'
    try {
      for (;;) {
        await sleep(100)
        const now = performance.now()
        if (okFlag) { ended = 'ok'; break }
        if (reachedAt && now - reachedAt >= REACH_WAIT && (now - lastSpeech >= REACH_QUIET || now - reachedAt >= REACH_MAX)) { ended = 'reached'; break }
        if (heard && now - lastSpeech >= SILENCE_END) { ended = 'silence'; break }
        if (!heard && now - t0 >= 12000) { ended = 'silence'; break }
        if (now - t0 >= maxMs) { ended = 'timeout'; break }
      }
    } catch (e) {
      mic!.target = null; mic!.onLevel = null; setMic(false); activity = null
      off(); s.dispose()
      throw e
    }
    mic!.target = null
    mic!.onLevel = null
    setMic(false)
    activity = null
    setPhase('judging')
    try { await Promise.race([s.end(), new Promise((r) => setTimeout(r, 6000))]) } catch { /* ended */ }
    off(); s.dispose()
    const marks = [...confirmed.values()]
    const reached = !!furthest && cmp(furthest, t.to) >= 0
    const override = ended === 'ok'
    const r: TakeResult = { id, clean: override || (reached && marks.length === 0), override, reached, heard, marks, furthest, ended }
    el.dataset.lastTake = JSON.stringify({ id, clean: r.clean, reached, heard, ended, marks: marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`), furthest })
    if (!r.clean && marks.length) {
      store.addSlips(marks.map((m) => ({
        id: `${id}:${m.id}`, t: Date.now(), mode: 'learn' as const, surah: m.location.surah, ayah: m.location.ayah, word: m.location.word,
        kind: KIND[m.errorClass], portion: sess!.id, step: t.id, take: id, ...(m.expected ? { expected: m.expected } : {}),
      })))
    }
    return r
  }
  function showMark(e: CheckerEvent) {
    const k = KIND[e.errorClass]
    const w = wordEls.get(wk(e.location.ayah, e.location.word))
    w?.classList.add('rv', 'mk', `mk-${k}`)
  }
  function unshowMark(e: CheckerEvent) {
    const w = wordEls.get(wk(e.location.ayah, e.location.word))
    w?.classList.remove('rv', 'mk', 'mk-missed', 'mk-different', 'mk-extra', 'mk-skipped')
  }

  // ---------- levels ----------
  async function maxMsFor(t: Target) {
    try {
      const map = await audioFor(t.surah)
      let ms = 0
      for (let ay = t.from.ayah; ay <= t.to.ayah; ay++) {
        const info = map.get(`${t.surah}:${ay}`)
        for (const s of info?.words ?? []) if (inTarget(t, { surah: t.surah, ayah: ay, word: s.word + 1 })) ms += s.to - s.from
      }
      if (ms > 0) return ms * 2.2 + 8000
    } catch { /* no timings */ }
    return words(t).length * 1500 + 8000
  }

  /** Takes at one level until `need` clean in a row; 'drop' after `dropAfter` slips (0: never). */
  async function practise(t: Target, level: number, need: number, dropAfter: number, title?: string): Promise<{ res: 'pass' | 'drop'; slips: number }> {
    let clean = 0, miss = 0, slipsSeen = 0, quiet = 0
    const maxMs = await maxMsFor(t)
    for (;;) {
      setPhase('prep')
      setLevel(title ? null : level, title)
      render(t, level)
      setTakes(clean, need)
      say(level === 1 ? 'Your turn: recite it with the words.' : level === 2 ? 'Your turn: recite it with the first letters.' : 'Your turn: recite it from memory.')
      const r = await take(t, maxMs)
      if (!r.heard && !r.marks.length && !r.override) {
        quiet++
        if (quiet >= 2) { await waitContinue('I didn’t hear anything. Tap Continue when you are ready.'); quiet = 0 }
        continue
      }
      quiet = 0
      if (r.clean) {
        clean++
        setTakes(clean, need)
        if (clean >= need) { setPhase('pass'); say(title ? 'Well done.' : `Well done. ${level < 3 ? 'On to the next level.' : 'This part is done.'}`); await sleep(1000); return { res: 'pass', slips: slipsSeen } }
        setPhase('again'); say('Good. Once more.'); await sleep(900)
        continue
      }
      const before = clean
      clean = 0; miss++; slipsSeen++
      setTakes(0, need)
      try {
        setPhase('slip')
        // show the word: a marked word, or (when the place did not reach the end) the first word not reached
        if (r.marks.length) {
          const kinds = [...new Set(r.marks.map((m) => KIND[m.errorClass]))]
          say(`That looks like ${kinds.map((k) => KIND_SAY[k]).join(' and ')}. Here it is.`)
        } else {
          const next = nextWord(t, r.furthest)
          if (next) wordEls.get(wk(next.ayah, next.word))?.classList.add('rv', 'mk', 'mk-missed')
          say('I didn’t hear the end of it. Here is the next word.')
        }
        await sleep(1800)
        if (dropAfter && miss >= dropAfter) { say('Let’s go back one level.'); await sleep(1200); return { res: 'drop', slips: slipsSeen } }
        setPhase('replay')
        say('Listen again.')
        await playTarget(t, 'lit')
        await sleep(400)
      } catch (e) {
        if (e instanceof Interrupt && e.why === 'ok') {
          why = null
          store.removeTake(r.id)
          miss--; slipsSeen--
          clean = before + 1
          if (clean >= need) { setPhase('pass'); say('Counted as right.'); await sleep(900); return { res: 'pass', slips: slipsSeen } }
          continue
        }
        throw e
      }
    }
  }
  function nextWord(t: Target, f: Ref | null): Ref | null {
    const list = words(t)
    if (!f) return list[0] ? { ayah: list[0].w.ayah, word: list[0].w.word } : null
    const i = list.findIndex((x) => cmp(x.w, f) > 0)
    return i >= 0 ? { ayah: list[i].w.ayah, word: list[i].w.word } : null
  }

  async function listenLevel(t: Target) {
    setLevel(0)
    render(t, 0)
    setTakes(0, 0)
    void ensureModel().catch(() => {})
    for (let n = 1; n <= LISTENS; n++) {
      setPhase('listen')
      el.dataset.listen = String(n)
      say(`Listen (${n} of ${LISTENS})`)
      clearWordState()
      await playTarget(t, 'lit')
      await sleep(700)
    }
    clearWordState()
  }

  async function runTask(task: Task) {
    const s = sess!
    if (task.kind === 'step') {
      q('#lrSub').textContent = `Step ${task.index + 1}/${s.steps.length} · ${rangeText(task.t)}`
      let level = 0
      while (level <= 3) {
        if (level === 0) { await listenLevel(task.t); level = 1; continue }
        const r = await practise(task.t, level, NEED, DROP_AFTER)
        level = r.res === 'pass' ? level + 1 : level - 1
      }
      return
    }
    if (task.kind === 'chain') {
      q('#lrSub').textContent = `Joining · ${rangeText(task.t)}`
      const r = await practise(task.t, 3, 1, DROP_AFTER, 'Joining')
      if (r.res === 'drop') await practise(task.t, 1, 1, 0, 'Joining')
      return
    }
    q('#lrSub').textContent = `Whole session · ${rangeText(task.t)}`
    const r = await practise(task.t, 3, 2, DROP_AFTER, 'Whole session')
    if (r.res === 'drop') { await practise(task.t, 1, 1, 0, 'Whole session'); await practise(task.t, 3, 2, 0, 'Whole session') }
  }
  const rangeText = (t: Target) => t.from.ayah === t.to.ayah
    ? `ayah ${t.from.ayah}${t.from.word === 1 && t.to.word === sess!.ayahs.find((a) => a.ayah === t.to.ayah)!.words.length ? '' : `, words ${t.from.word}–${t.to.word}`}`
    : `ayahs ${t.from.ayah}–${t.to.ayah}`

  async function runSession(s: LSession, idx: number, total: number) {
    sess = s
    const ch = deps.chapter(s.surah)
    q('#lrTitle').textContent = `${ch ? ch.name : `Surah ${s.surah}`} ${s.fromAyah}–${s.toAyah}${total > 1 ? ` · session ${idx + 1} of ${total}` : ''}`
    el.dataset.session = s.id
    const tasks = planTasks(s)
    let i = 0
    let skipped = false
    while (i < tasks.length) {
      el.dataset.task = `${tasks[i].kind}:${tasks[i].t.id}`
      try { await runTask(tasks[i]); i++ } catch (e) {
        if (!(e instanceof Interrupt) || e.why === 'stop') throw e
        const w = e.why
        why = null
        stopAudio()
        if (w === 'skip') { if (tasks[i].kind === 'session') skipped = true; i++ }
        else if (w === 'back') {
          let j = tasks[i].kind === 'step' ? i - 1 : i
          while (j > 0 && tasks[j].kind !== 'step') j--
          i = Math.max(0, j)
        }
      }
    }
    const hasSession = tasks.some((t) => t.kind === 'session')
    if (!skipped || !hasSession) { store.learned(s.id, s.surah, s.fromAyah, s.toAyah); return true }
    return false
  }

  async function runReview(s: LSession, portionId: string) {
    sess = s
    const ch = deps.chapter(s.surah)
    q('#lrTitle').textContent = `Review · ${ch ? ch.name : `Surah ${s.surah}`} ${s.fromAyah}–${s.toAyah}`
    const last = s.ayahs[s.ayahs.length - 1]
    const t = mkTarget(s.surah, { ayah: s.fromAyah, word: 1 }, { ayah: s.toAyah, word: last.words.length })
    q('#lrSub').textContent = 'From memory'
    el.dataset.task = `review:${t.id}`
    try {
      const r = await practise(t, 3, 1, 0, 'Review')
      store.reviewed(portionId, r.slips === 0)
      return r.slips === 0
    } catch (e) {
      if (e instanceof Interrupt && (e.why === 'skip' || e.why === 'back')) { why = null; return null }
      throw e
    }
  }

  // ---------- start and stop ----------
  async function start(sp: Spec, reviewId: string | null) {
    if (running) return
    // the microphone is asked for inside this tap (iOS)
    let m: OpenMic
    try { m = new OpenMic() } catch (e) { q('#lrPlan').textContent = (e as Error).message; return }
    mic = m
    running = true
    why = null
    deps.running(true)
    q('#lrStart').hidden = true
    q('#lrRun').hidden = false
    q('#lrGoOn').hidden = true
    stepEl.innerHTML = ''; ctxEl.innerHTML = ''
    q('#lrTitle').textContent = 'Learn'
    q('#lrSub').textContent = ''
    setLevel(0)
    setPhase('loading')
    say('Getting ready…')
    // la.play() is first called after awaits: unlock it now, inside the tap
    la.muted = true; void la.play().catch(() => {}).finally(() => { la.pause(); la.muted = false })
    try {
      await m.start()
      const ayahs = await loadPortion(sp)
      const sessions = planSessions(ayahs)
      if (!sessions.length) throw new Error('No ayahs found there.')
      if (reviewId) {
        const s = sessions.find((x) => x.id === reviewId) ?? sessions[0]
        const ok = await runReview(s, reviewId)
        stopRun()
        showStart(ok === null ? 'Review skipped.' : ok ? 'Reviewed. The next review is a little further away.' : 'Reviewed. It comes back tomorrow, to make it firm.')
        return
      }
      const done: string[] = []
      for (let i = 0; i < sessions.length; i++) {
        if (await runSession(sessions[i], i, sessions.length)) done.push(sessions[i].id)
      }
      stopRun()
      showStart(done.length ? `Learned ${done.length === 1 ? 'this portion' : `${done.length} sessions`}. The first review is tomorrow.` : 'Finished.')
    } catch (e) {
      const stopped = e instanceof Interrupt && e.why === 'stop'
      stopRun()
      showStart(stopped ? 'Stopped.' : (e as Error).message || 'Something went wrong.')
    }
  }
  function stopRun() {
    stopAudio()
    mic?.close()
    mic = null
    running = false
    activity = null
    why = null
    hooks.clear()
    setPhase('')
    deps.running(false)
  }
  function showStart(msg?: string) {
    q('#lrStart').hidden = false
    q('#lrRun').hidden = true
    renderDue()
    if (msg) { q('#lrPlan').textContent = msg; deps.status(msg) }
    el.dataset.phase = 'start'
  }

  return {
    get open() { return open },
    get running() { return running },
    activity: () => activity,
    show() {
      if (open) return
      open = true
      el.hidden = false
      defaults()
      showStart()
      void preview()
      deps.shown(true)
      window.scrollTo({ top: 0 })
    },
    hide() {
      if (running) interrupt('stop')
      open = false
      el.hidden = true
      deps.shown(false)
    },
    dueCount: () => store.dueToday().length,
  }
}
