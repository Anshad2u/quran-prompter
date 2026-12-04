// Daily mode: a few minutes of recall cards a day, answered by reciting, scheduled with FSRS (src/cards.ts).
//
// Each card: the reciter plays a short cue (Quran.com audio, the Listen reciter, only the cue's words; the microphone
// is gated off), then the take opens at once and the reader answers. The take is a Tilawa startMemorization session
// fed from one microphone stream that stays open for the whole Daily session (src/mic.ts), and it ends the way Learn's
// takes end (src/takeend.ts). The grade comes from the take:
//   Again  a Tilawa-confirmed mark on the answer's words, the answer not reached, or no speech / no tracking by ~5 s
//   Hard   right, but a slow start (latency over 2.5 s) or the first-letter hint was shown
//   Good   right at a normal pace
//   Easy   right, a quick start (latency under 1 s) and fluent (no stall over 3 s between tracked words)
// Latency is measured on Tilawa's session clock (0 = the end of the cue): the onset of the stretch of speech in which
// the first correctly tracked answer word was heard. The tracked event itself comes later (the tracker needs a word or
// so of evidence), so that time is recorded too but not used for the thresholds. After 3 s of quiet the first letter of
// the next word shows as a hint. After grading the answer shows with a one-tap override (Again / Hard / Good / Easy).
// Then one page-flow card (a learned page recited hidden) and a short summary.
import type { Chapter, AyahAudio } from './quran.ts'
import { loadAyahWords, loadSurahAudio } from './quran.ts'
import type { Tilawa, CheckerEvent, PositionEvent } from './engine.ts'
import { OpenMic } from './mic.ts'
import { reachedEnd, SILENCE_END, SPEECH_DB } from './takeend.ts'
import * as cards from './cards.ts'
import type { DCard, Grade, Span, Ref } from './cards.ts'
import * as store from './slips.ts'
import { TurnPill, sound, unlockSound, settings } from './cues.ts'
import { timed } from './timing.ts'

export interface DailyDeps {
  chapter(n: number): Chapter | undefined
  reciter(): number | string
  loadModel(): Promise<Tilawa>
  status(text: string): void
  shown(open: boolean): void
  running(on: boolean): void
  openLearn(surah: number, ayah: number): void
  changed(): void // the due count may have changed (badge)
}

const NOTE = "Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher."
const KIDS = "Not yet tested with children's voices."
export const HINT_AFTER = 3000 // ms of quiet before the first letter of the next word shows
export const AGAIN_AFTER = 5000 // ms with no speech / no tracked answer word: Again
const TRACK_GRACE = 4000 // speech that began this recently may still be locking on (the tracker needs a word or so;
// a mid-ayah gap answer begun at 3.6 s was first tracked 2.4 s later, so 2.5 s cut correct answers off: v1.8 uses 4 s)
export const HARD_OVER = 2500 // latency above this: Hard
export const EASY_UNDER = 1000 // latency below this (and fluent): Easy
const STALL_MAX = 3000 // a gap between tracked words above this is not fluent
const AUTO_NEXT = 6 // seconds the graded card stays before the next one
const VOICED_GAP = 250 // ms of quiet that ends a stretch of speech (for the onset)
const PHRASE_GAP = 1000 // pauses up to this long inside the answer still belong to the same phrase

const TYPE_NAME: Record<string, string> = { link: 'Link', cold: 'Cold start', gap: 'Gap', twin: 'Twin', page: 'Page flow' }
const KIND: Record<string, store.SlipKindRec> = { omitted_word: 'missed', wrong_word: 'different', added_word: 'extra', skipped_passage: 'skipped' }

type Why = 'stop' | 'skip'
class Interrupt extends Error { readonly why: Why; constructor(w: Why) { super(w); this.why = w } }

const cmp = (a: Ref, b: Ref) => a.ayah - b.ayah || a.word - b.word
const inSpan = (t: Span, r: { surah: number; ayah: number; word: number }) => r.surah === t.surah && cmp(r, t.from) >= 0 && cmp(r, t.to) <= 0
const arNum = (n: number) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)])

interface TakeOut {
  marks: CheckerEvent[]
  reached: boolean
  furthest: Ref | null
  heard: boolean
  trackMs: number | null // session ms of the first tracked answer word
  onsetMs: number | null // session ms when the speech carrying it began = the latency
  hint: boolean
  stall: number // longest gap between tracked words (session ms)
  ended: 'reached' | 'silence' | 'notrack' | 'timeout'
  relocated: { from: Ref & { surah: number }; to: Ref & { surah: number } }[]
}
interface Verdict { g: Grade; why: string; lat: number | null }

export function grade(t: TakeOut): Verdict {
  const lat = t.onsetMs
  if (t.marks.length) return { g: 1, why: `A ${KIND[t.marks[0].errorClass] === 'different' ? 'different' : KIND[t.marks[0].errorClass] ?? ''} word was marked`.replace('  ', ' '), lat }
  if (!t.heard) return { g: 1, why: 'Nothing was heard', lat: null }
  if (t.trackMs === null) return { g: 1, why: 'The answer was not heard', lat: null }
  if (!t.reached) return { g: 1, why: 'It stopped before the end', lat }
  const s = lat === null ? '' : ` · started after ${(lat / 1000).toFixed(1)} s`
  if (t.hint) return { g: 2, why: `With a hint${s}`, lat }
  if (lat !== null && lat > HARD_OVER) return { g: 2, why: `Slow start${s}`, lat }
  if (lat !== null && lat < EASY_UNDER && t.stall <= STALL_MAX) return { g: 4, why: `Quick and fluent${s}`, lat }
  return { g: 3, why: `Right${s}`, lat }
}

export function initDaily(root: HTMLElement, deps: DailyDeps) {
  const el = document.createElement('section')
  el.id = 'daily'
  el.className = 'learn daily'
  el.hidden = true
  el.setAttribute('aria-labelledby', 'dyH')
  el.innerHTML = `
<div id="dyHome" class="lr-start">
  <h2 id="dyH">Daily</h2>
  <p class="lr-intro">A few minutes of short recall cards from what you learned and where you slipped. The reciter gives a cue, you carry on reciting. Hands-free: it moves on by itself.</p>
  <div class="dy-count"><b id="dyN">0</b><span id="dyNText">cards today</span></div>
  <p id="dyPlan" class="lr-plan" aria-live="polite"></p>
  <button id="dyGo" class="lr-go">Start Daily</button>
  <div id="dyLeech" class="lr-due" hidden><h3>Relearn in Learn</h3><p class="lr-none">These kept slipping, so they are set aside from Daily until you learn them again.</p><div id="dyLeechList"></div></div>
  <p class="lr-warn">${NOTE}</p>
  <p class="lr-kids">${KIDS}</p>
</div>
<div id="dyRun" class="lr-run" hidden>
  <div class="lr-top">
    <button id="dyX" class="iconbtn small" aria-label="Stop Daily">✕</button>
    <div class="lr-where"><b id="dyTitle"></b><small id="dySub"></small></div>
  </div>
  <div id="dyTurnBox" class="turn-box"></div>
  <p id="dyKind" class="dy-kind"></p>
  <p id="dyQ" class="dy-q"></p>
  <div id="dyPrompt" class="dy-prompt" dir="rtl" lang="ar"></div>
  <div id="dyAns" class="lr-step lv-memory dy-ans" dir="rtl" lang="ar"></div>
  <div id="dyAns2" class="lr-step lv-memory dy-ans" dir="rtl" lang="ar" hidden></div>
  <p id="dySay" class="lr-say" role="status" aria-live="polite"></p>
  <div id="dyGraded" class="dy-graded" hidden>
    <p id="dyResult" class="dy-result"></p>
    <div class="dy-grades" role="group" aria-label="Change the grade">
      <button class="dy-g" data-g="1">Again</button><button class="dy-g" data-g="2">Hard</button><button class="dy-g" data-g="3">Good</button><button class="dy-g" data-g="4">Easy</button>
    </div>
    <button id="dyNext" class="lr-go small">Next</button>
  </div>
  <div class="lr-btns dy-btns">
    <button id="dySkip" class="pill">Skip card</button>
  </div>
  <p class="lr-warn small">${NOTE} ${KIDS}</p>
</div>
<div id="dySum" class="lr-start" hidden>
  <h2>Done for today</h2>
  <div id="dySumBody"></div>
  <button id="dySumX" class="lr-go">Close</button>
  <p class="lr-warn">${NOTE}</p>
  <p class="lr-kids">${KIDS}</p>
</div>`
  root.insertBefore(el, root.querySelector('.page-foot'))
  const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!
  const pill = new TurnPill()
  pill.el.id = 'dyTurn'
  q('#dyTurnBox').append(pill.el)
  const ansEl = q('#dyAns'), ans2El = q('#dyAns2'), promptEl = q('#dyPrompt'), sayEl = q('#dySay')
  const la = new Audio()
  la.preload = 'auto'

  let open = false
  let running = false
  let mic: OpenMic | null = null
  let activity: 'listen' | 'recite' | null = null
  let turn = 0
  const takes: unknown[] = [] // every take's measurements, for tests
  ;(window as any).__daily = { el, cards, takes, grade }

  const name = (s: number) => deps.chapter(s)?.name ?? `Surah ${s}`
  const where = (sp: Span) => `${name(sp.surah)} ${sp.from.ayah}${sp.to.ayah !== sp.from.ayah ? `–${sp.to.ayah}` : ''}`
  function say(t: string) { sayEl.textContent = t }
  function setMic(on: boolean) { el.dataset.mic = on ? '1' : '0' }
  function setPhase(p: string) { el.dataset.phase = p }

  // ---------- home ----------
  async function renderHome(msg?: string) {
    q('#dyHome').hidden = false; q('#dyRun').hidden = true; q('#dySum').hidden = true
    setPhase('home')
    q('#dyPlan').textContent = msg ?? 'Getting your cards ready…'
    await cards.sync().catch(() => {})
    const n = cards.dueCount()
    q('#dyN').textContent = String(n)
    q('#dyNText').textContent = n === 1 ? 'card today' : 'cards today'
    const page = await cards.nextPage().catch(() => null)
    const all = cards.cards().length
    q<HTMLButtonElement>('#dyGo').disabled = !n && !page
    if (!msg) {
      q('#dyPlan').textContent = !all
        ? 'No cards yet. Cards come from portions you finish in Learn and from words marked while you recite.'
        : `${n ? `About ${Math.max(1, Math.round(n * 0.4))} min` : 'Nothing due today'}${page ? ` · then page ${page.page} from memory` : ''}${n ? '' : ` · ${cards.dueTomorrow()} due tomorrow`}`
    }
    const lee = cards.leeches()
    q('#dyLeech').hidden = !lee.length
    const list = q('#dyLeechList')
    list.innerHTML = ''
    for (const c of lee) {
      const b = document.createElement('button')
      b.className = 'lr-due-item'
      b.dataset.card = c.id
      b.innerHTML = '<b></b><small>Relearn in Learn</small>'
      b.querySelector('b')!.textContent = `${name(c.surah)} ${c.ayah}`
      b.onclick = () => deps.openLearn(c.surah, c.ayah)
      list.append(b)
    }
    el.dataset.due = String(n)
    deps.changed()
  }
  q('#dyGo').onclick = () => void start()
  q('#dySumX').onclick = () => void renderHome()

  // ---------- interruption ----------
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
  q('#dyX').onclick = () => { if (running) interrupt('stop'); else void renderHome() }
  q('#dySkip').onclick = () => { if (running && el.dataset.phase !== 'graded') interrupt('skip') }

  // ---------- drawing a card ----------
  type W = { surah: number; ayah: number; word: number; text: string }
  async function spanWords(sp: Span): Promise<W[]> {
    const out: W[] = []
    for (let a = sp.from.ayah; a <= sp.to.ayah; a++) {
      const ws = await loadAyahWords(sp.surah, a)
      for (const w of ws) if (inSpan(sp, { surah: sp.surah, ayah: a, word: w.word })) out.push({ surah: sp.surah, ayah: a, word: w.word, text: w.text })
    }
    return out
  }
  const ayahEnds = async (sp: Span) => { const n = (await loadAyahWords(sp.surah, sp.to.ayah)).length; return sp.to.word >= n }
  function firstLetter(text: string) {
    const clean = text.replace(/\s+[\u06D6-\u06DC]$/, '')
    const seg = typeof Intl !== 'undefined' && (Intl as any).Segmenter
      ? [...new (Intl as any).Segmenter('ar', { granularity: 'grapheme' }).segment(clean)].map((x: any) => x.segment as string)
      : [...clean]
    const k = seg.length > 2 && /^[\u0671\u0627\u0623\u0625\u0622]/.test(seg[0]) ? 2 : 1
    return [seg.slice(0, k).join(''), seg.slice(k).join('')]
  }
  async function drawWords(box: HTMLElement, sp: Span, cls: string) {
    const ws = await spanWords(sp)
    box.innerHTML = ''
    let last = -1
    for (const w of ws) {
      if (last >= 0 && w.ayah !== last) box.append(endMark(last), ' ')
      last = w.ayah
      const s = document.createElement('span')
      s.className = cls
      s.dataset.k = `${w.surah}:${w.ayah}:${w.word}`
      const [fl, rest] = firstLetter(w.text)
      const b = document.createElement('b'); b.className = 'fl'; b.textContent = fl
      const r = document.createElement('span'); r.className = 'rs'; r.textContent = rest
      s.append(b, r)
      box.append(s, ' ')
    }
    if (ws.length && (await ayahEnds(sp))) box.append(endMark(last))
    box.classList.toggle('long', ws.length > 8)
    return ws
  }
  function endMark(n: number) { const e = document.createElement('span'); e.className = 'lr-end'; e.textContent = arNum(n); return e }
  const wordEl = (box: HTMLElement, s: number, a: number, w: number) => box.querySelector<HTMLElement>(`[data-k="${s}:${a}:${w}"]`)

  // ---------- reciter cue ----------
  const audioMaps = new Map<string, Promise<Map<string, AyahAudio>>>()
  function audioFor(surah: number) {
    const k = `${deps.reciter()}:${surah}`
    let p = audioMaps.get(k)
    if (!p) { p = loadSurahAudio(deps.reciter(), surah); p.catch(() => audioMaps.delete(k)); audioMaps.set(k, p) }
    return p
  }
  async function playCue(sp: Span) {
    activity = 'listen'
    setMic(false)
    setPhase('cue')
    void pill.set('listen')
    try {
      const map = await audioFor(sp.surah)
      for (let ay = sp.from.ayah; ay <= sp.to.ayah; ay++) {
        guard()
        const raw = map.get(`${sp.surah}:${ay}`)
        if (!raw) throw new Error(`No audio for ${sp.surah}:${ay} from this reciter.`)
        // reciters without word timings: aligned with Tilawa (loaded for Daily anyway), or estimated
        const info = raw.approx ? await timed(raw, tilawa ?? await ensureModel().catch(() => null)) : raw
        guard()
        const n = (await loadAyahWords(sp.surah, ay)).length
        const fw = ay === sp.from.ayah ? sp.from.word : 1
        const lw = ay === sp.to.ayah ? sp.to.word : n
        const seg = (w: number) => info.words.find((s) => s.word === w - 1)
        const fromMs = fw === 1 ? 0 : (seg(fw)?.from ?? 0)
        const toMs = lw === n ? Infinity : (seg(lw)?.to ?? Infinity)
        await playSpan(info.url, fromMs, toMs, (ms) => {
          for (const s of info.words) if (s.from <= ms) wordEl(promptEl, sp.surah, ay, s.word + 1)?.classList.add('lit')
        })
      }
    } finally { activity = null }
  }
  async function playSpan(url: string, fromMs: number, toMs: number, tick: (ms: number) => void) {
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
    const spanMs = (Number.isFinite(toMs) ? toMs : (Number.isFinite(la.duration) ? la.duration * 1000 : started + 60000)) - started
    const deadline = performance.now() + spanMs + 4000
    let stillSince = performance.now(), lastMs = -1
    await new Promise<void>((res, rej) => {
      let finished = false
      const done = () => { if (finished) return; finished = true; clear(); la.pause(); res() }
      const h = () => { clear(); la.pause(); rej(new Interrupt(why!)) }
      const iv = setInterval(() => {
        const ms = la.currentTime * 1000
        const now = performance.now()
        tick(ms)
        if (ms >= toMs || la.ended) { done(); return }
        if (ms !== lastMs) { lastMs = ms; stillSince = now }
        if (now - stillSince > 1000 && la.paused) { stillSince = now; void la.play().catch(() => {}) }
        if (now > deadline) done()
      }, 20)
      const clear = () => { clearInterval(iv); la.removeEventListener('ended', done); hooks.delete(h) }
      la.addEventListener('ended', done)
      hooks.add(h)
    })
  }

  // ---------- one take ----------
  let tilawa: Tilawa | null = null
  async function ensureModel() {
    if (tilawa) return tilawa
    const before = sayEl.textContent ?? ''
    say('Opening the recitation model…')
    // one retry: a dropped connection while the engine's runtime files load should not end the session
    try { tilawa = await deps.loadModel() } catch { await sleep(1500); tilawa = await deps.loadModel() }
    deps.status('')
    say(before)
    return tilawa
  }
  async function maxMsFor(sp: Span) {
    try {
      const map = await audioFor(sp.surah)
      let ms = 0
      for (let ay = sp.from.ayah; ay <= sp.to.ayah; ay++) for (const s of map.get(`${sp.surah}:${ay}`)?.words ?? []) if (inSpan(sp, { surah: sp.surah, ayah: ay, word: s.word + 1 })) ms += s.to - s.from
      if (ms > 0) return ms * 2.2 + 9000
    } catch { /* no timings */ }
    return (await spanWords(sp)).length * 1500 + 9000
  }

  async function take(sp: Span, box: HTMLElement): Promise<TakeOut> {
    const tw = await ensureModel()
    guard()
    const maxMs = await maxMsFor(sp)
    const s = tw.startMemorization({ surah: sp.surah, fromAyah: sp.from.ayah, toAyah: sp.to.ayah })
    const confirmed = new Map<string, CheckerEvent>()
    const relocated: TakeOut['relocated'] = []
    let furthest: Ref | null = null, trackMs: number | null = null, lastAdvance = 0, stall = 0
    let reachedAt = 0, heard = false, lastSpeech = 0, firstSpeech = 0
    // speech stretches on the session clock (from the samples Tilawa gets)
    let voiced = false, quietSince = 0
    const runs: { start: number; end: number }[] = [] // stretches of speech, session ms
    const offAudio = s.onAudio((pcm, startMs) => {
      let sum = 0
      for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i]
      const db = 10 * Math.log10(sum / Math.max(1, pcm.length) + 1e-12)
      const endMs = startMs + (pcm.length / 16000) * 1000
      if (db > SPEECH_DB) { if (!voiced) { voiced = true; runs.push({ start: startMs, end: endMs }) } quietSince = 0; runs[runs.length - 1].end = endMs }
      else if (voiced) { if (!quietSince) quietSince = startMs; if (endMs - quietSince >= VOICED_GAP) voiced = false }
    })
    const off = s.subscribe((e) => {
      if (e.type === 'checker') {
        if (!inSpan(sp, e.location) || !KIND[e.errorClass]) return
        const we = wordEl(box, e.location.surah, e.location.ayah, e.location.word)
        // strictness (Settings): Relaxed = confirmed only; Normal = a faint hint on a suspected word; Strict = suspected
        // words marked at once in a light colour. The grade still comes from confirmed marks only.
        if (e.state === 'suspected') { const st = settings.strict; if (st !== 'relaxed') we?.classList.add(st === 'strict' ? 'sus' : 'sus-faint'); return }
        we?.classList.remove('sus', 'sus-faint')
        if (e.state === 'confirmed') { const fresh = !confirmed.has(e.id); confirmed.set(e.id, e); we?.classList.add('rv', 'mk', `mk-${KIND[e.errorClass]}`); if (fresh) void sound('beep') }
        else if (e.state === 'resolved' || e.state === 'uncertain') { if (confirmed.delete(e.id)) we?.classList.remove('rv', 'mk', 'mk-missed', 'mk-different', 'mk-extra', 'mk-skipped') }
        return
      }
      if (e.type !== 'position') return
      const pe = e as PositionEvent
      if (pe.relocated && (pe.relocated.from.surah !== pe.relocated.to.surah || pe.relocated.from.ayah !== pe.relocated.to.ayah)) relocated.push({ from: { ...pe.relocated.from }, to: { ...pe.relocated.to } })
      if (pe.state !== 'locked') return
      const best = pe.observed[0]?.word
      if (!best || !inSpan(sp, best)) return
      if (trackMs === null) { trackMs = pe.timeMs; lastAdvance = pe.timeMs }
      if (!furthest || cmp(best, furthest) > 0) {
        furthest = { ayah: best.ayah, word: best.word }
        stall = Math.max(stall, pe.timeMs - lastAdvance)
        lastAdvance = pe.timeMs
        for (const k of box.querySelectorAll<HTMLElement>('[data-k]')) {
          const [, a, w] = k.dataset.k!.split(':').map(Number)
          if (cmp({ ayah: a, word: w }, furthest) <= 0) k.classList.add('done')
        }
      }
      if (!reachedAt && cmp(furthest, sp.to) >= 0) reachedAt = performance.now()
    })
    // whose turn: the chime plays before the microphone opens (never part of the take or its latency)
    await pill.set('turn')
    guard()
    turn++
    el.dataset.turn = String(turn)
    setPhase('take')
    setMic(true)
    activity = 'recite'
    const t0 = performance.now()
    let hint = false
    mic!.onLevel = (db) => { if (db > SPEECH_DB) { if (!heard) firstSpeech = performance.now(); heard = true; lastSpeech = performance.now() } }
    mic!.target = (pcm, rate) => { void s.pushAudio(pcm, rate).catch(() => {}) }
    let ended: TakeOut['ended'] = 'timeout'
    const cleanup = () => { mic!.target = null; mic!.onLevel = null; setMic(false); activity = null }
    try {
      for (;;) {
        await sleep(100)
        const now = performance.now()
        const quietFrom = Math.max(t0, lastSpeech)
        if (!reachedAt && !hint && now - quietFrom >= HINT_AFTER) {
          // the first letter of the next word
          hint = true
          const next = [...box.querySelectorAll<HTMLElement>('[data-k]')].find((k) => !k.classList.contains('done'))
          next?.classList.add('hint')
          say('Hint: the first letter of the next word.')
        }
        if (reachedEnd(now, reachedAt, lastSpeech)) { ended = 'reached'; break }
        if (trackMs === null && now - t0 >= AGAIN_AFTER) {
          if (!heard) { ended = 'silence'; break }
          if (now - firstSpeech >= TRACK_GRACE || now - t0 >= AGAIN_AFTER + 4000) { ended = 'notrack'; break }
        }
        if (heard && now - lastSpeech >= SILENCE_END && !(trackMs === null && now - t0 < AGAIN_AFTER)) { ended = 'silence'; break }
        if (now - t0 >= maxMs) { ended = 'timeout'; break }
      }
    } catch (e) { cleanup(); offAudio(); off(); s.dispose(); throw e }
    cleanup()
    setPhase('judging')
    void pill.set('wait')
    try { await Promise.race([s.end(), new Promise((r) => setTimeout(r, 6000))]) } catch { /* ended */ }
    offAudio(); off(); s.dispose()
    const tr = trackMs as number | null
    // latency: when the reader began the phrase in which the first answer word was tracked: the stretch of speech
    // under that tracked event, and back through the stretches before it while the pauses between them are short
    // (a reciter breathes or pauses inside a phrase); a sound followed by a long silence is not counted
    let onsetMs: number | null = null
    if (tr !== null && runs.length) {
      let i = runs.length - 1
      while (i > 0 && runs[i].start > tr) i--
      while (i > 0 && runs[i].start - runs[i - 1].end <= PHRASE_GAP) i--
      onsetMs = runs[i].start
    }
    const fur = furthest as Ref | null
    return { marks: [...confirmed.values()], reached: !!fur && cmp(fur, sp.to) >= 0, furthest: fur, heard, trackMs: tr, onsetMs, hint, stall, ended, relocated }
  }

  // ---------- one card ----------
  async function runCard(c: DCard, i: number, n: number): Promise<{ g: Grade; auto: Grade; why: string } | null> {
    setPhase('prep')
    q('.dy-btns').hidden = false
    el.dataset.card = c.id
    el.dataset.type = c.type
    q('#dyTitle').textContent = `${TYPE_NAME[c.type]} · ${name(c.surah)} ${c.ayah}`
    q('#dySub').textContent = `Card ${i + 1} of ${n}`
    q('#dyGraded').hidden = true
    ans2El.hidden = true
    const sides = c.type === 'twin' && c.twin ? [c.twin.a, c.twin.b] : [{ prompt: c.prompt, answer: c.answer }]
    const outs: TakeOut[] = []
    for (let k = 0; k < sides.length; k++) {
      const sd = sides[k]
      const box = k === 0 ? ansEl : ans2El
      if (k === 1) { ansEl.hidden = true; ans2El.hidden = false }
      q('#dyKind').textContent = kindLine(c, k)
      q('#dyQ').textContent = question(c, sd.prompt, sd.answer, k)
      promptEl.hidden = !sd.prompt
      if (sd.prompt) await drawWords(promptEl, sd.prompt, 'lw pw')
      await drawWords(box, sd.answer, 'lw')
      box.className = `lr-step lv-memory dy-ans${box.querySelectorAll('[data-k]').length > 8 ? ' long' : ''}`
      if (sd.prompt) { say('Listen to the cue…'); await playCue(sd.prompt) }
      else { say('Get ready…'); void pill.set('wait'); await sleep(900) }
      say('Your turn: carry on reciting.')
      const out = await take(sd.answer, box)
      outs.push(out)
      el.dataset.lastTake = JSON.stringify({ card: c.id, side: k, ...out, marks: out.marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`) })
      takes.push({ card: c.id, side: k, ...out, marks: out.marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`) })
      for (const r of out.relocated) recordDrift(r)
    }
    // the grade: the weaker of the two sides on a twin card
    const vs = outs.map(grade)
    const v = vs.reduce((a, b) => (b.g < a.g ? b : a))
    // show the right text
    for (const box of [ansEl, ans2El]) box.querySelectorAll('[data-k]').forEach((k) => k.classList.add('rv'))
    if (c.type === 'twin' && c.twin) {
      ansEl.hidden = false; ans2El.hidden = false
      const d = await cards.differing({ surah: c.twin.a.answer.surah, ayah: c.twin.a.answer.from.ayah }, { surah: c.twin.b.answer.surah, ayah: c.twin.b.answer.from.ayah }).catch(() => ({ a: [], b: [] }))
      for (const w of d.a) wordEl(ansEl, c.twin.a.answer.surah, c.twin.a.answer.from.ayah, w)?.classList.add('diff')
      for (const w of d.b) wordEl(ans2El, c.twin.b.answer.surah, c.twin.b.answer.from.ayah, w)?.classList.add('diff')
      q('#dyKind').textContent = 'Twin · the words that differ are highlighted'
    }
    return await graded(v, c)
  }
  function kindLine(c: DCard, side: number) {
    if (c.type === 'link') return 'Link · continue into the next ayah'
    if (c.type === 'gap') return 'Gap · say the next words'
    if (c.type === 'cold') return 'Cold start · no cue'
    return `Twin · similar places, ${side === 0 ? 'first' : 'second'} of two`
  }
  function question(c: DCard, prompt: Span | null, answer: Span, _side: number) {
    if (!prompt) return `Recite ${name(answer.surah)}, ayah ${answer.from.ayah}${answer.from.word > 1 ? `, from word ${answer.from.word}` : ''}`
    if (c.type === 'link') return `After this, carry on into ayah ${answer.from.ayah}`
    return `${where(answer)}: carry on after the cue`
  }

  /** Show the grade with a one-tap override; resolves with the grade to keep. */
  function graded(v: Verdict, c: DCard | null): Promise<{ g: Grade; auto: Grade; why: string }> {
    setPhase('graded')
    say('')
    q('.dy-btns').hidden = true
    q('#dyGraded').hidden = false
    const res = q('#dyResult')
    res.innerHTML = `<b></b> <span></span>`
    res.querySelector('b')!.textContent = cards.GRADE_NAME[v.g]
    res.querySelector('span')!.textContent = v.why
    res.dataset.g = String(v.g)
    el.dataset.auto = String(v.g)
    el.dataset.why = v.why
    el.dataset.lat = v.lat === null ? '' : String(Math.round(v.lat))
    const btns = [...el.querySelectorAll<HTMLButtonElement>('.dy-g')]
    btns.forEach((b) => b.classList.toggle('on', Number(b.dataset.g) === v.g))
    void pill.set(v.g === 1 ? 'slip' : 'pass', v.g === 1 ? 'Not yet' : 'Remembered')
    return new Promise((resolve, reject) => {
      let left = AUTO_NEXT
      const tick = () => { q('#dyNext').textContent = `Next (${left})`; if (left-- <= 0) finish(v.g) }
      tick()
      const iv = setInterval(tick, 1000)
      const h = () => { clear(); reject(new Interrupt(why!)) }
      hooks.add(h)
      const clear = () => { clearInterval(iv); hooks.delete(h); btns.forEach((b) => (b.onclick = null)); q('#dyNext').onclick = null }
      const finish = (g: Grade) => { clear(); resolve({ g, auto: v.g, why: v.why }) }
      btns.forEach((b) => (b.onclick = () => finish(Number(b.dataset.g) as Grade)))
      q('#dyNext').onclick = () => finish(v.g)
      void c
    })
  }

  function recordDrift(r: TakeOut['relocated'][number]) {
    store.addDrift({ id: `D${Date.now().toString(36)}:${r.from.surah}:${r.from.ayah}:${r.to.surah}:${r.to.ayah}`, t: Date.now(), mode: 'daily', from: r.from, to: r.to, source: 'relocated' })
  }

  // ---------- page flow ----------
  async function runPage(p: { page: number; surah: number; fromAyah: number; toAyah: number }) {
    const last = (await loadAyahWords(p.surah, p.toAyah)).length
    const sp: Span = { surah: p.surah, from: { ayah: p.fromAyah, word: 1 }, to: { ayah: p.toAyah, word: last } }
    setPhase('prep')
    q('.dy-btns').hidden = false
    el.dataset.card = `page:${p.page}`
    el.dataset.type = 'page'
    q('#dyTitle').textContent = `Page flow · page ${p.page}`
    q('#dySub').textContent = `${where(sp)} · from memory`
    q('#dyGraded').hidden = true
    ans2El.hidden = true; ansEl.hidden = false
    q('#dyKind').textContent = 'Page flow · the whole page, hidden'
    q('#dyQ').textContent = `Recite page ${p.page}: ${name(p.surah)} from ayah ${p.fromAyah}${p.toAyah > p.fromAyah ? ` to ${p.toAyah}` : ''}`
    promptEl.hidden = true
    await drawWords(ansEl, sp, 'lw')
    ansEl.className = 'lr-step lv-memory dy-ans xl'
    say('Get ready…')
    void pill.set('wait')
    await sleep(900)
    say('Your turn: recite the page.')
    const out = await take(sp, ansEl)
    el.dataset.lastTake = JSON.stringify({ card: `page:${p.page}`, ...out, marks: out.marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`) })
    takes.push({ card: `page:${p.page}`, ...out, marks: out.marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`) })
    // a page recited from memory is a new place to find slips: they go into the store like Recite's (as Daily's)
    if (out.marks.length) {
      const tk = `Y${Date.now().toString(36)}`
      store.addSlips(out.marks.map((m) => ({ id: `${tk}:${m.id}`, t: Date.now(), mode: 'daily' as const, surah: m.location.surah, ayah: m.location.ayah, word: m.location.word, kind: KIND[m.errorClass], portion: `${p.surah}:${p.fromAyah}-${p.toAyah}`, step: null, take: tk })))
    }
    for (const r of out.relocated) recordDrift(r)
    ansEl.querySelectorAll('[data-k]').forEach((k) => k.classList.add('rv'))
    const r = await graded(grade(out), null)
    cards.pageDone(p.page, r.g, r.auto)
    return { page: p.page, ...r }
  }

  // ---------- the session ----------
  async function start() {
    if (running) return
    let m: OpenMic
    try { m = new OpenMic() } catch (e) { q('#dyPlan').textContent = (e as Error).message; return }
    unlockSound()
    mic = m
    running = true
    why = null
    deps.running(true)
    q('#dyHome').hidden = true; q('#dySum').hidden = true; q('#dyRun').hidden = false
    ansEl.innerHTML = ''; promptEl.innerHTML = ''
    q('#dyTitle').textContent = 'Daily'; q('#dySub').textContent = ''
    setPhase('loading')
    say('Getting ready…')
    la.muted = true; void la.play().catch(() => {}).finally(() => { la.pause(); la.muted = false })
    const t0 = Date.now()
    const done: { c: DCard; g: Grade; auto: Grade }[] = []
    let page: { page: number; g: Grade; auto: Grade } | null = null
    let stoppedEarly = false
    const capSec = cards.settings.minutes * 60
    const used = () => cards.secondsToday() + (Date.now() - t0) / 1000
    try {
      await m.start()
      await cards.sync()
      // the model is opened before the first cue: loading it keeps the page busy, and a cue must not overlap that
      await ensureModel()
      const list = cards.queue()
      for (let i = 0; i < list.length; i++) {
        if (used() >= capSec) { stoppedEarly = true; break }
        try {
          const r = await runCard(list[i], i, list.length)
          if (r) {
            const c = await cards.grade(list[i].id, r.g, r.auto, Number(el.dataset.lat) || null, r.g === r.auto ? r.why : `${r.why} (changed from ${cards.GRADE_NAME[r.auto]})`)
            if (c) done.push({ c, g: r.g, auto: r.auto })
            deps.changed()
          }
        } catch (e) {
          if (e instanceof Interrupt && e.why === 'skip') { why = null; stopAudio(); continue }
          throw e
        }
      }
      if (used() < capSec) {
        const p = await cards.nextPage().catch(() => null)
        if (p) {
          try { page = await runPage(p) } catch (e) { if (!(e instanceof Interrupt && e.why === 'skip')) throw e; why = null }
        }
      }
      finishRun(t0)
      showSummary(done, page, stoppedEarly)
    } catch (e) {
      const stopped = e instanceof Interrupt && e.why === 'stop'
      finishRun(t0)
      if (done.length || page) showSummary(done, page, false)
      else void renderHome(stopped ? 'Stopped.' : (e as Error).message || 'Something went wrong.')
    }
  }
  function stopAudio() { la.pause() }
  function finishRun(t0: number) {
    stopAudio()
    cards.addSeconds((Date.now() - t0) / 1000)
    mic?.close(); mic = null
    running = false; activity = null; why = null
    hooks.clear()
    void pill.set('off')
    deps.running(false)
    deps.changed()
  }

  function showSummary(done: { c: DCard; g: Grade; auto: Grade }[], page: { page: number; g: Grade } | null, capped: boolean) {
    q('#dyHome').hidden = true; q('#dyRun').hidden = true; q('#dySum').hidden = false
    setPhase('summary')
    const per = new Map<number, { ok: number; n: number }>()
    for (const d of done) { const x = per.get(d.c.surah) ?? { ok: 0, n: 0 }; x.n++; if (d.g > 1) x.ok++; per.set(d.c.surah, x) }
    const body = q('#dySumBody')
    const leeches = done.filter((d) => d.c.leech)
    body.innerHTML = `
      <div class="tiles"><div class="tile"><b>${done.length}</b><span>Cards done</span></div><div class="tile"><b>${cards.dueTomorrow()}</b><span>Due tomorrow</span></div>${page ? `<div class="tile"><b>${cards.GRADE_NAME[page.g]}</b><span>Page ${page.page}</span></div>` : ''}</div>
      ${per.size ? `<h3>Remembered, by surah</h3><ul class="slist">${[...per].map(([s, x]) => `<li><span>${s}. ${name(s)}</span><small>${x.ok} of ${x.n}</small></li>`).join('')}</ul>` : ''}
      ${capped ? `<p class="stats-note">Today's limit (${cards.settings.minutes} min) was reached; the rest wait for tomorrow.</p>` : ''}
      ${leeches.length ? `<p class="stats-note">Set aside to relearn in Learn: ${leeches.map((d) => `${name(d.c.surah)} ${d.c.ayah}`).join(', ')}.</p>` : ''}
      <p class="stats-note">Remembered = graded Hard, Good or Easy. It helps plan the next reviews; it is not a score.</p>`
    el.dataset.summary = JSON.stringify({ done: done.length, per: [...per], tomorrow: cards.dueTomorrow(), page })
    deps.changed()
  }

  return {
    get open() { return open },
    get running() { return running },
    activity: () => activity,
    show() {
      if (open) return
      open = true
      el.hidden = false
      deps.status('')
      void renderHome()
      deps.shown(true)
      window.scrollTo({ top: 0 })
    },
    hide() {
      if (running) interrupt('stop')
      open = false
      el.hidden = true
      deps.shown(false)
    },
    refresh: async () => { await cards.sync().catch(() => {}); return cards.dueCount() },
  }
}
