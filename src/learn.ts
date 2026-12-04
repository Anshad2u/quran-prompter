// Learn mode: memorize a portion a few lines at a time, hands-free.
// v1.8: the progressive-part method (each ayah alone, then the pair with the ayah before, then the cumulative run
// from the first ayah, hidden, with vanishing first-word cues), Learning pace presets (src/cues.ts), turn cues,
// strictness of the marks, a beep on a confirmed mistake, and the next-day recall of the last portion.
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
  planSessions, planTasks, planUnits, unitOf, taskLabel, firstLetter, inTarget, cmp, target as mkTarget,
  type LAyah, type LWord, type LSession, type Target, type Task, type Ref, type Unit,
} from './learnplan.ts'
import { PACES, PACE_NAME, settings, TurnPill, sound, unlockSound, type Pace, type PaceSpec } from './cues.ts'
import * as store from './slips.ts'
import { REACH_WAIT, REACH_QUIET, REACH_MAX, SILENCE_END, SPEECH_DB } from './takeend.ts'
import { timed } from './timing.ts'

export interface LearnDeps {
  chapter(n: number): Chapter | undefined
  chapters(): Chapter[]
  reciter(): number | string
  here(): { surah: number; ayah: number; page: number }
  loadModel(): Promise<Tilawa>
  status(text: string): void
  /** Stop Listen / Recite before Learn opens. */
  beforeOpen(): Promise<void>
  /** Learn's screen is shown or hidden; a session is running or not. */
  shown(open: boolean): void
  running(on: boolean): void
  /** Reviews of learned portions are in Daily (FSRS cards) since v1.7. */
  openDaily(): void
  dueDaily(): number
  /** The pace was changed from Learn's nudge (Settings shows it). */
  paceChanged?(): void
  /** Tajweed check (Quran Lab, src/tajweed/ql.ts): a tap for one take, or null when the check is off or not ready.
   * Its feedback is shown in purple beside Tilawa's coral marks and never changes whether a take passes. */
  tajweedTap?(startsAt: { surah: number; ayah: number; word: number }, wordCount: (surah: number, ayah: number) => number | undefined): TajTap | null
}
export interface TajTap {
  push(pcm: Float32Array, rate: number): void
  place(w: { surah: number; ayah: number; word: number }, timeMs: number, spanStart?: { surah: number; ayah: number; word: number } | null, basmala?: boolean): void
  end(): Promise<{ surah: number; ayah: number; marks: { surah: number; ayah: number; word: number; cls: string; heard: string; expected: string }[] }[]>
  cancel(): void
  unchecked: number
}

const NOTE = "Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher."
const KIDS = "Not yet tested with children's voices."
const LEVELS = ['Listen', 'Read', 'Hints', 'Memory']
const DROP_AFTER = 3 // slips at one level before going back one level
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
  <p class="lr-intro" id="lrIntro"></p>
  <div id="lrNudge" class="lr-nudge" hidden><p id="lrNudgeText"></p><div class="lr-nudge-btns"><button id="lrNudgeYes" class="pill ok"></button><button id="lrNudgeNo" class="pill">Keep my pace</button></div></div>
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
    <h3>Reviews</h3>
    <div id="lrDue"></div>
  </div>
  <p class="lr-warn">${NOTE}</p>
  <p class="lr-kids">${KIDS}</p>
</div>
<div id="lrRun" class="lr-run" hidden>
  <div class="lr-top">
    <button id="lrX" class="iconbtn small" aria-label="Stop learning">✕</button>
    <div class="lr-where"><b id="lrTitle"></b><small id="lrSub"></small></div>
  </div>
  <div id="lrTurnBox" class="turn-box"></div>
  <ol id="lrLevels" class="lr-levels" aria-label="Levels">${LEVELS.map((l, i) => `<li data-l="${i}">${l}</li>`).join('')}</ol>
  <p id="lrCtx" class="lr-ctx" dir="rtl" lang="ar" aria-hidden="true"></p>
  <div id="lrStep" class="lr-step" dir="rtl" lang="ar"></div>
  <p id="lrSay" class="lr-say" role="status" aria-live="polite"></p>
  <p id="lrTj" class="lr-tj" aria-live="polite" hidden></p>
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
  const pill = new TurnPill()
  pill.el.id = 'lrTurn'
  q('#lrTurnBox').append(pill.el)
  const okBtn = q<HTMLButtonElement>('#lrOk')
  const la = new Audio()
  la.preload = 'auto'

  let open = false
  let running = false
  let mic: OpenMic | null = null
  let activity: 'listen' | 'recite' | null = null
  let turn = 0 // takes opened so far (for tests and the screen)
  const plays: { key: string; from: number; to: number }[] = [] // what Listen played (ms in each ayah's file), for tests
  const order: string[] = [] // the tasks run, by unit ("step 1", "pair 12", "cum 123"), for tests
  const takesLog: unknown[] = [] // every take (target, kind, cues shown, clean), for tests
  let P: PaceSpec = PACES[settings.pace]
  let paceName: Pace = settings.pace
  ;(window as any).__learn = { plays, el, store, order, takes: takesLog, plan: (sp: LSession) => planTasks(sp).map((t) => taskLabel(sp, t)) }

  // ---------- start screen ----------
  function fillSurahs() {
    if (surahSel.options.length) return
    surahSel.innerHTML = deps.chapters().map((c) => `<option value="${c.id}">${c.id}. ${c.name}</option>`).join('')
  }
  function intro() {
    const p = PACES[settings.pace]
    q('#lrIntro').innerHTML = ''
    q('#lrIntro').append(`Memorize a few lines at a time, ayah by ayah: each ayah alone, then joined to the one before, then from the start. Pace: `,
      Object.assign(document.createElement('b'), { textContent: PACE_NAME[settings.pace] }),
      ` (listen ×${p.listens}, ${p.single} clean take${p.single > 1 ? 's' : ''} a level${p.hints ? '' : ', no hints level'}), change it in Settings. It moves on by itself.`)
  }
  function defaults() {
    intro()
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
      const ss = planSessions(await loadPortion(sp), undefined, PACES[settings.pace])
      if (seq !== previewSeq) return
      const steps = ss.reduce((n, s) => n + s.steps.length, 0)
      out.textContent = ss.length
        ? `${ss.length === 1 ? 'One session' : `${ss.length} sessions`} of up to 6 lines · ${steps} step${steps === 1 ? '' : 's'}${ss.length > 1 ? ` · first: ayahs ${ss[0].fromAyah}–${ss[0].toAyah}` : ''}`
        : 'No ayahs found there.'
    } catch (e) { if (seq === previewSeq) out.textContent = (e as Error).message }
  }

  function renderDue() {
    // reviews of what you learned are Daily's cards (FSRS) since v1.7
    const box = q('#lrDue')
    const n = deps.dueDaily()
    box.innerHTML = `<p class="lr-none">Finished portions come back as short cards in Daily, timed so you review them just before you would forget.</p>`
    const b = document.createElement('button')
    b.className = 'lr-due-item'
    b.id = 'lrToDaily'
    b.innerHTML = '<b>Open Daily</b><small></small>'
    b.querySelector('small')!.textContent = n ? `${n} card${n === 1 ? '' : 's'} today` : 'Nothing due today'
    b.onclick = () => deps.openDaily()
    box.append(b)
  }
  const label = (p: { surah: number; fromAyah: number; toAyah: number }) => {
    const ch = deps.chapter(p.surah)
    return `${ch ? ch.name : `Surah ${p.surah}`} ${p.fromAyah}${p.toAyah !== p.fromAyah ? `–${p.toAyah}` : ''}`
  }

  q('#lrGo').onclick = () => { const sp = spec(); if (typeof sp === 'string') { q('#lrPlan').textContent = sp; return } void start(sp) }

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
  function setMic(on: boolean) { el.dataset.mic = on ? '1' : '0' }
  function setLevel(level: number | null, labelText?: string) {
    q<HTMLElement>('#lrLevels li[data-l="2"]').hidden = !P.hints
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
  function clearWordState() {
    for (const e of wordEls.values()) { e.classList.remove('now', 'done', 'rv', 'mk', 'mk-missed', 'mk-different', 'mk-extra', 'mk-skipped', 'lit', 'sus', 'sus-faint', 'tj'); e.removeAttribute('data-tj') }
  }
  // ---------- Tajweed check (purple): Quran Lab's feedback on the same take, shown beside Tilawa's coral marks ----------
  const TJ_TEXT: Record<string, string> = {
    vowel_sub: 'a different vowel', vowel_del: 'a vowel left out', vowel_ins: 'an added vowel', short_to_long: 'a short vowel heard long',
    long_to_short: 'a long vowel heard short', cons_sub: 'a different letter', cons_del: 'a letter left out', word: 'a different sound in this word',
  }
  const tjLog: unknown[] = []
  function showTajweed(checks: Awaited<ReturnType<TajTap['end']>>, unchecked: number) {
    const line = q('#lrTj')
    const marks = checks.flatMap((c) => c.marks)
    for (const m of marks) {
      const e = wordEls.get(wk(m.ayah, m.word))
      if (!e) continue
      e.classList.add('tj')
      e.dataset.tj = `${TJ_TEXT[m.cls] ?? m.cls}${m.heard ? `: heard ${m.heard} where the ayah has ${m.expected}` : ''}`
    }
    if (!checks.length && !unchecked) { line.hidden = true; return }
    line.hidden = false
    line.textContent = !checks.length
      ? 'Tajweed check: this take was not checked (each ayah needs to be recited whole, with a pause at its end).'
      : marks.length
        ? `Tajweed check (purple): ${marks.map((m) => `${m.ayah}:${m.word} ${TJ_TEXT[m.cls] ?? m.cls}${m.heard ? ` (heard ${m.heard}, the ayah has ${m.expected})` : ''}`).join('; ')}. Automatic tajweed feedback can be wrong.`
        : `Tajweed check: nothing to show on ${checks.length === 1 ? 'this ayah' : `these ${checks.length} ayahs`}.`
    tjLog.push({ turn, checked: checks.map((c) => `${c.surah}:${c.ayah}`), unchecked, marks: marks.map((m) => `${m.cls}@${m.ayah}:${m.word}`) })
    el.dataset.tjLog = JSON.stringify(tjLog.slice(-40))
  }

  // vanishing first-word cues (pair and cumulative takes): the first word of each ayah shows at first and fades after
  // a clean take; a slip at an ayah brings its cue back. Kept for the whole session (ayah numbers whose cue faded).
  let cueFaded = new Set<number>()
  function applyCues(t: Target) {
    const shown: number[] = []
    for (let a = t.from.ayah; a <= t.to.ayah; a++) {
      const e = wordEls.get(wk(a, 1))
      if (!e || (a === t.from.ayah && t.from.word > 1)) continue
      e.classList.remove('cue', 'cue-fade')
      if (!cueFaded.has(a)) { e.classList.add('cue'); shown.push(a) }
    }
    el.dataset.cues = shown.join(',')
    return shown
  }
  function fadeCues(t: Target) {
    for (let a = t.from.ayah; a <= t.to.ayah; a++) {
      if (cueFaded.has(a)) continue
      cueFaded.add(a)
      wordEls.get(wk(a, 1))?.classList.add('cue-fade')
    }
    el.dataset.cues = ''
  }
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
    void pill.set('listen')
    try {
      const map = await audioFor(t.surah)
      for (let ay = t.from.ayah; ay <= t.to.ayah; ay++) {
        guard()
        const key = `${t.surah}:${ay}`
        const raw = map.get(key)
        const a = sess!.ayahs.find((x) => x.ayah === ay)
        if (!raw || !a) throw new Error(`No audio for ${key} from this reciter.`)
        // reciters without word timings: aligned with Tilawa (the model is loaded for Learn anyway), or estimated
        const info = raw.approx ? await timed(raw, tilawa ?? await ensureModel().catch(() => null)) : raw
        guard()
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
    const before = sayEl.textContent ?? ''
    say('Opening the recitation model…')
    tilawa = await deps.loadModel()
    deps.status('')
    say(before)
    return tilawa
  }

  async function take(t: Target, maxMs: number, joins = false): Promise<TakeResult> {
    const tw = await ensureModel()
    guard()
    // whose turn: the chime plays before the microphone opens (it is never part of the take)
    setPhase('cue')
    await pill.set('turn')
    guard()
    const id = `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const s = tw.startMemorization({ surah: t.surah, fromAyah: t.from.ayah, toAyah: t.to.ayah })
    const tap = deps.tajweedTap?.({ surah: t.surah, ayah: t.from.ayah, word: t.from.word }, (su, ay) => (su === t.surah ? sess?.ayahs.find((a) => a.ayah === ay)?.words.length : undefined)) ?? null
    q('#lrTj').hidden = true
    const confirmed = new Map<string, CheckerEvent>()
    let furthest: Ref | null = null
    let reachedAt = 0
    let heard = false
    let lastSpeech = 0
    const off = s.subscribe((e) => {
      if (e.type === 'checker') {
        if (!inTarget(t, e.location) || !KIND[e.errorClass]) return
        if (e.state === 'confirmed') { const fresh = !confirmed.has(e.id); confirmed.set(e.id, e); unshowSus(e); showMark(e); if (fresh) void sound('beep') }
        else if (e.state === 'suspected') showSus(e)
        else if (e.state === 'resolved' || e.state === 'uncertain') { unshowSus(e); if (confirmed.delete(e.id)) unshowMark(e) }
        return
      }
      if (e.type !== 'position' || e.state !== 'locked') return
      const best = e.observed[0]?.word
      if (best && tap) tap.place(best, e.timeMs, e.observed[0].span?.start ?? null, e.observed[0].prefix === 'basmala')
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
    mic!.target = (pcm, rate) => { void s.pushAudio(pcm, rate).catch(() => {}); tap?.push(pcm, rate) }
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
      off(); s.dispose(); tap?.cancel()
      throw e
    }
    mic!.target = null
    mic!.onLevel = null
    setMic(false)
    activity = null
    setPhase('judging')
    void pill.set('wait')
    try { await Promise.race([s.end(), new Promise((r) => setTimeout(r, 6000))]) } catch { /* ended */ }
    off(); s.dispose()
    if (tap) {
      // Quran Lab's check of the same take: shown in purple; it never changes whether the take passes
      const checks = await Promise.race([tap.end(), new Promise<null>((r) => setTimeout(() => r(null), 10000))])
      if (checks) showTajweed(checks, tap.unchecked); else tap.cancel()
    }
    const marks = [...confirmed.values()]
    const reached = !!furthest && cmp(furthest, t.to) >= 0
    const override = ended === 'ok'
    const r: TakeResult = { id, clean: override || (reached && marks.length === 0), override, reached, heard, marks, furthest, ended }
    el.dataset.lastTake = JSON.stringify({ id, clean: r.clean, reached, heard, ended, marks: marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`), furthest })
    takesLog.push({ turn, target: t.id, task: el.dataset.task, level: el.dataset.level, cues: el.dataset.cues ?? '', clean: r.clean, reached, heard, ended, marks: marks.map((m) => `${m.errorClass}@${m.location.ayah}:${m.location.word}`) })
    // a broken join (pair, cumulative, recall): the reader stopped at an ayah's end and did not go on into the next
    // ayah. It is kept as a slip at that ayah's first word, so Daily makes a Link card for it.
    if (joins && !r.clean && heard) {
      const b = breakAt(t, r)
      if (b && b.word === 1 && b.ayah > t.from.ayah && !marks.some((m) => m.location.ayah === b.ayah && m.location.word === 1)) {
        store.addSlips([{ id: `${id}:join`, t: Date.now(), mode: 'learn', surah: t.surah, ayah: b.ayah, word: 1, kind: 'missed', portion: sess!.id, step: t.id, take: id }])
      }
    }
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
  // strictness (Settings): Relaxed = confirmed marks only; Normal = a faint hint on a suspected word; Strict = a
  // suspected word marked at once in a light colour. Only Tilawa's own states; the take is still judged on confirmed.
  function showSus(e: CheckerEvent) {
    const st = settings.strict
    if (st === 'relaxed') return
    wordEls.get(wk(e.location.ayah, e.location.word))?.classList.add(st === 'strict' ? 'sus' : 'sus-faint')
  }
  function unshowSus(e: CheckerEvent) { wordEls.get(wk(e.location.ayah, e.location.word))?.classList.remove('sus', 'sus-faint') }
  /** Where a take broke: its first confirmed mark, or the first word the place did not reach. */
  function breakAt(t: Target, r: TakeResult): Ref | null {
    if (r.marks.length) {
      const m = [...r.marks].sort((a, b) => cmp(a.location, b.location))[0]
      return { ayah: m.location.ayah, word: m.location.word }
    }
    return nextWord(t, r.furthest)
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

  // counts for the adaptive nudge (Learning pace): passes and slips over this run
  let passes = 0, slipCount = 0

  type PractiseOpts = { cues?: boolean; joins?: boolean; breakOut?: boolean }
  type PractiseRes = { res: 'pass' | 'drop' | 'broke'; slips: number; at?: Ref | null }
  /** Takes at one level until `need` clean in a row; 'drop' after `dropAfter` slips (0: never); with breakOut, the
   * first slip returns 'broke' with where it broke (a cumulative run goes back to that pair). */
  async function practise(t: Target, level: number, need: number, dropAfter: number, title?: string, o: PractiseOpts = {}): Promise<PractiseRes> {
    let clean = 0, miss = 0, slipsSeen = 0, quiet = 0
    const maxMs = await maxMsFor(t)
    for (;;) {
      setPhase('prep')
      setLevel(title ? null : level, title)
      render(t, level)
      if (o.cues && level === 3) applyCues(t); else el.dataset.cues = ''
      setTakes(clean, need)
      say(level === 1 ? 'Recite it with the words.' : level === 2 ? 'Recite it with the first letters.' : o.cues && el.dataset.cues ? 'Recite it from memory. The first word of each ayah is shown.' : 'Recite it from memory.')
      const r = await take(t, maxMs, !!o.joins)
      if (!r.heard && !r.marks.length && !r.override) {
        quiet++
        if (quiet >= 2) { await pill.set('wait'); await waitContinue('I didn’t hear anything. Tap Continue when you are ready.'); quiet = 0 }
        continue
      }
      quiet = 0
      if (r.clean) {
        clean++
        setTakes(clean, need)
        if (o.cues && level === 3) fadeCues(t)
        if (clean >= need) {
          passes++
          setPhase('pass'); say(title ? 'Well done.' : `Well done. ${level < 3 ? 'On to the next level.' : 'This part is done.'}`)
          await pill.set('pass'); await sleep(800); return { res: 'pass', slips: slipsSeen }
        }
        setPhase('again'); say(o.cues && level === 3 ? 'Good. Once more, without the first words.' : 'Good. Once more.')
        await pill.set('pass'); await sleep(700)
        continue
      }
      const before = clean
      clean = 0; miss++; slipsSeen++; slipCount++
      setTakes(0, need)
      const at = breakAt(t, r)
      if (o.cues && at) { cueFaded.delete(at.ayah) }
      try {
        setPhase('slip')
        void pill.set('slip')
        // show the word: a marked word, or (when the place did not reach the end) the first word not reached
        if (r.marks.length) {
          const kinds = [...new Set(r.marks.map((m) => KIND[m.errorClass]))]
          say(`That looks like ${kinds.map((k) => KIND_SAY[k]).join(' and ')}. Here it is.`)
        } else {
          if (at) wordEls.get(wk(at.ayah, at.word))?.classList.add('rv', 'mk', 'mk-missed')
          say(at && at.word === 1 && at.ayah > t.from.ayah ? 'The next ayah did not come. Here is how it starts.' : 'I didn’t hear the end of it. Here is the next word.')
        }
        await sleep(1800)
        if (o.breakOut) return { res: 'broke', slips: slipsSeen, at }
        if (dropAfter && miss >= dropAfter) { say('Let’s go back one level.'); await sleep(1200); return { res: 'drop', slips: slipsSeen } }
        setPhase('replay')
        say('Listen again.')
        await playTarget(t, 'lit')
        await sleep(400)
      } catch (e) {
        if (e instanceof Interrupt && e.why === 'ok') {
          why = null
          store.removeTake(r.id)
          miss--; slipsSeen--; slipCount--
          clean = before + 1
          if (o.cues && level === 3) fadeCues(t)
          if (clean >= need) { passes++; setPhase('pass'); say('Counted as right.'); await pill.set('pass'); await sleep(900); return { res: 'pass', slips: slipsSeen } }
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
    for (let n = 1; n <= P.listens; n++) {
      setPhase('listen')
      el.dataset.listen = String(n)
      say(P.listens > 1 ? `Listen (${n} of ${P.listens})` : 'Listen')
      clearWordState()
      await playTarget(t, 'lit')
      await sleep(700)
    }
    clearWordState()
  }

  const nextLevel = (l: number) => (l === 1 && !P.hints ? 3 : l + 1)
  const prevLevel = (l: number) => (l === 3 && !P.hints ? 1 : l - 1)
  let units: Unit[] = []
  const unitTarget = (k: number) => mkTarget(sess!.surah, units[Math.max(0, k - 1)].from, units[k].to)

  async function runTask(task: Task) {
    const s = sess!
    order.push(taskLabel(s, task))
    if (task.kind === 'step') {
      q('#lrSub').textContent = `Step ${task.index + 1}/${s.steps.length} · ${rangeText(task.t)}`
      let level = 0
      while (level <= 3) {
        if (level === 0) { await listenLevel(task.t); level = 1; continue }
        const r = await practise(task.t, level, P.single, DROP_AFTER)
        level = r.res === 'pass' ? nextLevel(level) : prevLevel(level)
      }
      return
    }
    if (task.kind === 'chain') {
      q('#lrSub').textContent = `Joining · ${rangeText(task.t)}`
      const r = await practise(task.t, 3, 1, DROP_AFTER, 'Joining')
      if (r.res === 'drop') await practise(task.t, 1, 1, 0, 'Joining')
      return
    }
    if (task.kind === 'pair') {
      q('#lrSub').textContent = `Pair · ${rangeText(task.t)}`
      await pairTask(task.t)
      return
    }
    if (task.kind === 'cum') {
      q('#lrSub').textContent = `From the start · ${rangeText(task.t)}`
      let broke = 0
      cueFaded = new Set() // each run starts with the first word of every ayah shown
      for (;;) {
        const r = await practise(task.t, 3, P.cum, 0, 'From the start', { cues: true, joins: true, breakOut: true })
        if (r.res === 'pass') return
        broke++
        // back to the pair where it broke (the first unit: that ayah alone), then the run from the start again
        const k = Math.max(0, unitOf(units, r.at ?? task.t.from))
        const pt = unitTarget(k)
        say(k >= 1 ? 'Let’s practise that join again.' : 'Let’s practise that ayah again.')
        await sleep(1000)
        order.push(`back ${taskLabel(s, { kind: 'pair', t: pt, unit: k })}`)
        q('#lrSub').textContent = `${k >= 1 ? 'Pair' : 'Ayah'} · ${rangeText(pt)}`
        const keepFaded = new Set(cueFaded)
        await pairTask(pt)
        cueFaded = keepFaded // back in the run: its own cues, with the one where it broke shown again
        if (r.at) cueFaded.delete(r.at.ayah)
        if (broke >= 3) { await practise(task.t, 1, 1, 0, 'From the start'); broke = 0 }
        q('#lrSub').textContent = `From the start · ${rangeText(task.t)}`
      }
    }
  }
  async function pairTask(t: Target) {
    cueFaded = new Set() // a pair starts with the first word of both ayahs shown
    const r = await practise(t, 3, P.pair, DROP_AFTER, 'Pair', { cues: true, joins: true })
    if (r.res === 'drop') { await practise(t, 1, 1, 0, 'Pair'); await practise(t, 3, P.pair, 0, 'Pair', { cues: true, joins: true }) }
  }
  const rangeText = (t: Target) => t.from.ayah === t.to.ayah
    ? `ayah ${t.from.ayah}${t.from.word === 1 && t.to.word === sess!.ayahs.find((a) => a.ayah === t.to.ayah)!.words.length ? '' : `, words ${t.from.word}–${t.to.word}`}`
    : `ayahs ${t.from.ayah}–${t.to.ayah}`

  async function runSession(s: LSession, idx: number, total: number) {
    sess = s
    units = planUnits(s)
    cueFaded = new Set()
    const ch = deps.chapter(s.surah)
    q('#lrTitle').textContent = `${ch ? ch.name : `Surah ${s.surah}`} ${s.fromAyah}–${s.toAyah}${total > 1 ? ` · session ${idx + 1} of ${total}` : ''}`
    el.dataset.session = s.id
    const tasks = planTasks(s)
    el.dataset.plan = tasks.map((t) => taskLabel(s, t)).join(' | ')
    let i = 0
    let skipped = false
    while (i < tasks.length) {
      el.dataset.task = `${tasks[i].kind}:${tasks[i].t.id}`
      try { await runTask(tasks[i]); i++ } catch (e) {
        if (!(e instanceof Interrupt) || e.why === 'stop') throw e
        const w = e.why
        why = null
        stopAudio()
        if (w === 'skip') { if (i === tasks.length - 1 && tasks.length > 1) skipped = true; i++ }
        else if (w === 'back') {
          let j = tasks[i].kind === 'step' ? i - 1 : i
          while (j > 0 && tasks[j].kind !== 'step') j--
          i = Math.max(0, j)
        }
      }
    }
    if (!skipped) { store.learned(s.id, s.surah, s.fromAyah, s.toAyah); return true }
    return false
  }

  /** The next day: the last portion learned before today, recited once from memory before anything new. */
  async function recall(sp: Spec) {
    const p = store.toRecall()
    if (!p) return
    // not when today's portion is that same portion again (it is learned again anyway)
    if (sp.kind === 'range' && sp.surah === p.surah && sp.from === p.fromAyah && sp.to === p.toAyah) return
    const ayahs = await loadPortion({ kind: 'range', surah: p.surah, from: p.fromAyah, to: p.toAyah })
    const ss = planSessions(ayahs, 99, PACES[settings.pace])
    if (!ss.length) return
    sess = ss[0]
    units = planUnits(sess)
    cueFaded = new Set(sess.ayahs.map((a) => a.ayah)) // no cues: this is the check from memory
    const t = mkTarget(p.surah, { ayah: p.fromAyah, word: 1 }, { ayah: p.toAyah, word: sess.ayahs[sess.ayahs.length - 1].words.length })
    q('#lrTitle').textContent = `Before anything new · ${label(p)}`
    q('#lrSub').textContent = 'Recite your last portion once, from memory'
    el.dataset.task = `recall:${t.id}`
    el.dataset.session = sess.id
    order.push(`recall ${p.id}`)
    setLevel(null, 'Recall')
    try {
      for (let tries = 0; tries < 2; tries++) {
        setPhase('prep')
        render(t, 3)
        el.dataset.cues = ''
        setTakes(0, 1)
        say('First, recite your last portion once from memory.')
        const r = await take(t, await maxMsFor(t), true)
        if (!r.heard && !r.override && !r.marks.length) continue
        if (r.clean) { setTakes(1, 1); setPhase('pass'); say('Well remembered.'); await pill.set('pass'); await sleep(1100) }
        else {
          setPhase('slip')
          void pill.set('slip')
          const at = breakAt(t, r)
          if (at) wordEls.get(wk(at.ayah, at.word))?.classList.add('rv', 'mk', 'mk-missed')
          say('Here is where it slipped. It will come back in Daily.')
          for (const e of wordEls.values()) e.classList.add('rv')
          await sleep(2600)
        }
        break
      }
      store.recalled(p.id)
    } catch (e) {
      if (e instanceof Interrupt && e.why === 'skip') { why = null; stopAudio(); store.recalled(p.id); return }
      if (e instanceof Interrupt && e.why === 'back') { why = null; stopAudio(); return }
      throw e
    }
  }

  // ---------- Learning pace nudge: offers a change, never makes it ----------
  function nudge() {
    const cur = settings.pace
    let to: Pace | null = null, text = ''
    if (passes >= 3 && slipCount >= passes && cur !== 'gentle') { to = cur === 'fast' ? 'standard' : 'gentle'; text = `That took a few tries. Would a ${PACE_NAME[to]} pace (more listening, more practice) suit you better?` }
    else if (passes >= 4 && slipCount === 0 && cur !== 'fast') { to = cur === 'gentle' ? 'standard' : 'fast'; text = `No slips at all. Would you like a ${PACE_NAME[to]} pace (fewer repetitions)?` }
    const box = q('#lrNudge')
    const day = store.localDay()
    if (!to || localStorage.getItem('qp.paceNudge') === `${day}:${to}`) { box.hidden = true; return }
    q('#lrNudgeText').textContent = text
    q('#lrNudgeYes').textContent = `Switch to ${PACE_NAME[to]}`
    box.hidden = false
    box.dataset.to = to
    q('#lrNudgeYes').onclick = () => { settings.pace = to!; box.hidden = true; intro(); deps.paceChanged?.(); void preview() }
    q('#lrNudgeNo').onclick = () => { localStorage.setItem('qp.paceNudge', `${day}:${to}`); box.hidden = true }
  }

  // ---------- start and stop ----------
  async function start(sp: Spec) {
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
    paceName = settings.pace
    P = PACES[paceName]
    passes = 0; slipCount = 0
    order.length = 0
    q('#lrNudge').hidden = true
    setLevel(0)
    setPhase('loading')
    say('Getting ready…')
    void pill.set('wait')
    unlockSound()
    // la.play() is first called after awaits: unlock it now, inside the tap
    la.muted = true; void la.play().catch(() => {}).finally(() => { la.pause(); la.muted = false })
    try {
      await m.start()
      await recall(sp)
      const ayahs = await loadPortion(sp)
      const sessions = planSessions(ayahs, undefined, P)
      if (!sessions.length) throw new Error('No ayahs found there.')
      const done: string[] = []
      for (let i = 0; i < sessions.length; i++) {
        if (await runSession(sessions[i], i, sessions.length)) done.push(sessions[i].id)
      }
      stopRun()
      nudge()
      showStart(done.length ? `Learned ${done.length === 1 ? 'this portion' : `${done.length} sessions`}. Its first cards come in Daily from tomorrow.` : 'Finished.')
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
    void pill.set('off')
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
    /** Settings changed the pace: the start screen's text and plan follow. */
    refresh() { if (open && !running) { intro(); void preview() } },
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
    /** Open Learn with one ayah chosen (from Daily's "Relearn in Learn"). */
    showAt(surah: number, ayah: number) {
      this.show()
      if (running) return
      q<HTMLInputElement>('#lrKindRange').checked = true
      fillSurahs()
      surahSel.value = String(surah)
      fromIn.value = String(ayah)
      toIn.value = String(ayah)
      syncKind()
      deps.status(`Relearn ${label({ surah, fromAyah: ayah, toAyah: ayah })}: tap Start learning.`)
    },
    hide() {
      if (running) interrupt('stop')
      open = false
      el.hidden = true
      deps.shown(false)
    },
  }
}
