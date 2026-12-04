import './style.css'
import {
  loadChapters, loadReciters, loadSurahAudio, loadPage, pageOfAyah, loadPageTranslations, TRANSLATIONS,
  type Chapter, type AyahAudio, type PWord,
} from './quran.ts'
import {
  buildPage, justify, loadPageFont, loadCommonFonts, bismillahFrom, PAGE_W, PAGE_H, type BuiltPage,
} from './mushaf.ts'
import type * as engine from './engine.ts'
import type * as TJ from './tajweed/ql.ts'
import { OpenMic } from './mic.ts'
import * as stats from './stats.ts'
import * as slipStore from './slips.ts'
import { initLearn } from './learn.ts'
import { initDaily } from './daily.ts'
import * as cards from './cards.ts'
import { EVERYAYAH, isEveryAyah, reciterName } from './reciters.ts'
import { timed } from './timing.ts'
import { settings as cueSet, TurnPill, sound, unlockSound, PACES, PACE_NAME, type Pace, type Strictness } from './cues.ts'

// Tilawa (src/engine.ts) hears the recitation on this device and says where the reader is, and which words it
// thinks were missed, changed, added or skipped. The page lights the reader's place and marks only the mistakes
// Tilawa has confirmed (and an omission it flags as still owed), and takes a mark down when Tilawa withdraws it.
// The reciter playback ("Listen") lights words by Quran.com's own audio timings and never runs while the
// microphone is listening.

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
  reciter: localStorage.getItem('qp.reciter') || '7', // Quran.com id ("7") or "ea:<everyayah subfolder>" (src/reciters.ts)
  // 'page': the 15-line mushaf page; 'flow': ayah by ayah in large text with inline translation
  view: (localStorage.getItem('qp.view') === 'flow' ? 'flow' : 'page') as 'page' | 'flow',
  size: store.num('qp.size', innerWidth < 520 ? 40 : 52), // flowing view text size, px
  // 'pick': the reader picks a passage (a Tilawa memorization session); 'find': Tilawa finds the place from anywhere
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
  tajweed: ico('<path d="M3 12h1.5M6.5 8.5v7M10 5v14M13.5 8v8M17 10.5v3"/><path d="M19.5 7.5l1 1 2-2" stroke-width="1.8"/>', 24),
  chart: ico('<path d="M4 20h16"/><rect x="5.5" y="12" width="3" height="6" rx="1"/><rect x="10.5" y="7" width="3" height="11" rx="1"/><rect x="15.5" y="3.5" width="3" height="14.5" rx="1"/>', 24),
  revise: ico('<path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z"/><path d="M4 20 20 4"/>'),
  daily: ico('<rect x="3.5" y="4.5" width="17" height="16" rx="2.5"/><path d="M3.5 9.5h17M8 3v3M16 3v3"/><path d="M8.5 14.5l2.2 2.2 4.8-4.8"/>'),
  learn: ico('<path d="M3 5.5A2.5 2.5 0 0 1 5.5 3H11v17H5.5A2.5 2.5 0 0 1 3 17.5z"/><path d="M21 5.5A2.5 2.5 0 0 0 18.5 3H13v17h5.5a2.5 2.5 0 0 0 2.5-2.5z"/>'),
  chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
}
const NOTE = "Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher."

$('#app').innerHTML = `
<header id="top" class="chrome top">
  <div class="bar">
    <img class="logo" src="${import.meta.env.BASE_URL}icon-192.png" alt="" width="30" height="30">
    <button id="where" class="where" aria-haspopup="dialog" aria-controls="pickSheet" disabled>
      <span class="where-main"><b id="whereName">Loading…</b>${ICON.chevron}</span>
      <span id="whereSub" class="where-sub">Quran Prompter</span>
    </button>
    <span id="modeTitle" class="mode-title" aria-hidden="true"></span>
    <button id="tajBtn" class="iconbtn taj-btn" aria-haspopup="dialog" aria-controls="tajSheet" aria-label="Tajweed check" title="Tajweed check" aria-pressed="false">${ICON.tajweed}</button>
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

<section id="slips" class="slips" aria-labelledby="slipsTitle" hidden>
  <div class="slips-head">
    <h2 id="slipsTitle">Mistakes this take</h2>
    <button id="slipsClear" class="pill small">Clear marks</button>
    <button id="slipsX" class="iconbtn small" aria-label="Close the list (the marks stay)">✕</button>
  </div>
  <ul id="slipsList" class="slips-list" role="list"></ul>
  <div id="tjBlock" class="tj-block" hidden>
    <h3 class="tj-title">Tajweed check <small>Quran Lab, purple</small></h3>
    <ul id="tjList" class="slips-list" role="list"></ul>
    <p id="tjSummary" class="tj-summary"></p>
  </div>
</section>

<nav id="dock" class="chrome dock" aria-label="Prompter controls">
  <div class="controls">
    <button id="dailyBtn" class="ctl" disabled aria-pressed="false" aria-label="Daily review cards">${ICON.daily}<span>Daily</span><i id="dailyBadge" class="badge" hidden></i></button>
    <button id="learnBtn" class="ctl" disabled aria-pressed="false" aria-label="Learn: memorize step by step">${ICON.learn}<span>Learn</span></button>
    <button id="start" class="ctl main" disabled aria-label="Recite" aria-keyshortcuts="Space">${ICON.mic}<span>Recite</span></button>
    <button id="play" class="ctl" disabled aria-label="Listen to a reciter" aria-keyshortcuts="L">${ICON.listen}<span>Listen</span></button>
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
      <label class="opt"><input type="radio" name="src" value="pick" id="srcPick"><span><b>Follow the passage I picked</b><small>Choose a surah and ayah (top of the screen), then recite on from there to the end of the surah.</small></span></label>
      <label class="opt"><input type="radio" name="src" value="find" id="srcFind"><span><b>Find my place</b><small>Start anywhere in the Quran; the page finds you.</small></span></label>
    </div>
    <div class="toggles">
      <label class="toggle"><span>English translation<small id="tlWhere">the current ayah, under the page</small></span><input id="tl" type="checkbox" role="switch"></label>
      <label class="toggle"><span>Transliteration<small id="translitWhere">the current ayah, under the page</small></span><input id="translit" type="checkbox" role="switch"></label>
      <label class="toggle" id="fsRow"><span>Full screen</span><input id="fs" type="checkbox" role="switch"></label>
    </div>
    <label class="field"><span>Translation</span><select id="tlId">${TRANSLATIONS.map((t) => `<option value="${t.id}">${t.name}</option>`).join('')}</select></label>
    <label class="field"><span>Reciter for Listen (also Learn and Daily cues)</span><select id="reciter"><option value="7">Loading…</option></select></label>
    <p class="hint-note" id="reciterNote">Word-timed reciters light each word with Quran.com's own timings. The others have no word timings: the app works them out on this device, so the lit word can run a little early or late.</p>
    <div class="seg-group" role="radiogroup" aria-labelledby="paceTitle">
      <h3 id="paceTitle">Learning pace</h3>
      <div class="segs three">
        ${(['gentle', 'standard', 'fast'] as Pace[]).map((k) => `<label class="segopt"><input type="radio" name="pace" value="${k}" id="pace_${k}"><span>${PACE_NAME[k]}<small>${k === 'gentle' ? 'listen ×5 · 3 takes' : k === 'standard' ? 'listen ×3 · 2 takes' : 'listen ×1 · 1 take'}</small></span></label>`).join('')}
      </div>
      <p class="hint-note" id="paceNote"></p>
    </div>
    <div class="choice" role="radiogroup" aria-labelledby="strictTitle">
      <h3 id="strictTitle">Mistake marks</h3>
      <label class="opt"><input type="radio" name="strict" value="relaxed" id="strict_relaxed"><span><b>Relaxed</b><small>Only marks the model is sure of.</small></span></label>
      <label class="opt"><input type="radio" name="strict" value="normal" id="strict_normal"><span><b>Normal</b><small>Sure marks, plus a faint dotted hint where it suspects a slip.</small></span></label>
      <label class="opt"><input type="radio" name="strict" value="strict" id="strict_strict"><span><b>Strict</b><small>Suspected slips show at once in a light colour; sure ones turn coral.</small></span></label>
      <p class="hint-note">A sure mark waits a moment (until the next word or so is heard) so that a pause or a self-correction is not marked by mistake. Strict shows the early guess straight away, so some light marks will disappear again.</p>
    </div>
    <div class="toggles">
      <label class="toggle"><span>Sounds<small>a soft chime when it is your turn, and a gentle tone after each try</small></span><input id="sounds" type="checkbox" role="switch"></label>
      <label class="toggle"><span>Beep on a mistake<small>a short soft beep when a mark is sure</small></span><input id="beep" type="checkbox" role="switch"></label>
    </div>
    <div class="daily-set">
      <h3>Daily</h3>
      <label class="field"><span>Desired retention <output id="dRetOut"></output></span><input id="dRet" type="range" min="0.80" max="0.95" step="0.01"></label>
      <div class="lr-row">
        <label class="field"><span>Minutes a day</span><input id="dMin" type="number" inputmode="numeric" min="3" max="120"></label>
        <label class="field"><span>Reviews a day</span><input id="dMax" type="number" inputmode="numeric" min="5" max="300"></label>
      </div>
      <label class="field"><span>New cards a day</span><input id="dNew" type="number" inputmode="numeric" min="0" max="100"></label>
      <p class="hint-note">Higher retention means more reviews. Daily stops at whichever limit comes first.</p>
    </div>
    <div class="about">
      <h3>How it works</h3>
      <p>Tap <b>Recite</b> and read aloud: the word you are on lights up and the page turns (or scrolls) by itself. <b>Listen</b> plays a reciter. <b>Revise</b> hides the words until your place reaches them, for memorizing: turn it on, then tap Recite. <b>Learn</b> teaches a portion step by step: listen, read along, first letters, then from memory. <b>Daily</b> brings back short recall cards from what you learned and where you slipped: the reciter gives a cue and you carry on; it grades from your voice (you can change the grade with one tap) and plans the next review. Turn pages by swiping, with the arrow keys, or the arrows beside the page. Tap a word to start from it.</p>
      <p>While you recite, a word you seem to have missed or said differently gets a soft coral mark, an extra word a small dot, and a skipped ayah a bar. A mark goes away if you correct yourself. After Stop, the list shows the marks of that take; tap one to go to the word. In Revise, a marked word shows so you can see it. The recitation model downloads once, the first time you tap Recite.</p>
      <p class="warn">${NOTE}</p>
      <h3>Add to your home screen</h3>
      <p id="installHint">iPhone or iPad: tap Share, then Add to Home Screen. Android: open the browser menu and choose Install app.</p>
      <button id="installBtn" class="pill" hidden>Install app</button>
      <h3>Credits</h3>
      <p>Text, page layout, translation, word-timed reciters and audio timing from Quran.com. More reciters: per-ayah audio from <a href="https://everyayah.com" target="_blank" rel="noopener">everyayah.com</a> (word timing worked out on this device). Quran fonts provided by <a href="https://quran.foundation/" target="_blank" rel="noopener">Quran Foundation</a> (King Fahd Complex QCF V2). Listening, following and mistake marks: <a href="https://tilawa.dev" target="_blank" rel="noopener">Tilawa (tilawa.dev)</a>, on this device; models <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a> (trained on Tarteel's tlog, CC BY 4.0, and other open data), code MIT. Daily review scheduling: <a href="https://github.com/open-spaced-repetition/ts-fsrs" target="_blank" rel="noopener">ts-fsrs</a> (FSRS, Open Spaced Repetition), MIT. Tajweed check (optional): <a href="https://sdk.quranlab.ai" target="_blank" rel="noopener">Quran Lab's TajweedFormer</a>, on this device, NPL-1.3.</p>
      <p><a href="${import.meta.env.BASE_URL}privacy.html" target="_blank" rel="noopener">Privacy policy</a></p>
    </div>
  </div>
</section>

<section id="tajSheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="tajTitle" hidden>
  <div class="grab" aria-hidden="true"></div>
  <div class="sheet-head">
    <span></span>
    <h2 id="tajTitle">Tajweed check</h2>
    <button class="done" data-close>Done</button>
  </div>
  <div class="sheet-body settings taj">
    <div class="toggles">
      <label class="toggle"><span>Tajweed check<small>Recite and Learn: after each ayah, its letters, vowels and vowel lengths are checked</small></span><input id="tajOn" type="checkbox" role="switch"></label>
    </div>
    <p id="tajState" class="taj-state" role="status" aria-live="polite"></p>
    <div id="tajProgress" class="progress inline" hidden><div></div></div>
    <div class="taj-key">
      <p><span class="key-swatch coral"></span><b>Word marks</b> (coral) come from Tilawa: a missed, different, extra or skipped word.</p>
      <p><span class="key-swatch purple"></span><b>Tajweed feedback</b> (purple) comes from Quran Lab's TajweedFormer: where the model heard a different letter or vowel, a vowel held long or cut short, or a different sound in a word, against what the ayah has.</p>
      <p>They come from two different models and are shown side by side. They are never added together into one score.</p>
    </div>
    <h3>What it checks</h3>
    <p>Each ayah you recite whole, from its start to its stop, with a short pause at its end. An ayah joined to the next without a pause, recited only in part, or begun with the basmala is not checked. Only the checks Quran Lab has validated are shown, at its strictest setting (fewest false flags), so it will miss many real mistakes. Madd counts, shadda, qalqalah, ghunna and tafkheem are not checked.</p>
    <p class="warn">Automatic tajweed feedback can be wrong. It does not replace a qualified teacher.</p>
    <h3>Your privacy</h3>
    <ul class="taj-priv">
      <li><b>On your device.</b> Quran Lab's model runs in this browser. Your voice is not sent to a server to be checked.</li>
      <li><b>One download.</b> The first time you turn it on, the model downloads from Quran Lab: about 55 MB, once (about 68 MB stored in the browser).</li>
      <li><b>Sharing is your choice.</b> After a few sessions, Quran Lab's own sheet may ask whether you would like to share recordings of your recitation with Quran Lab to help improve its free, open models. Nothing is recorded for sharing unless you say yes. You can say Not now, turn sharing off, or delete what you shared at any time, below.</li>
      <li><b>Analytics are always on.</b> While the check is on, Quran Lab's SDK sends anonymous daily counts and durations, and reports of errors. Never audio, text, names or device identifiers. This app cannot turn them off.</li>
    </ul>
    <p><a href="${import.meta.env.BASE_URL}privacy.html" target="_blank" rel="noopener">Privacy policy</a> · <a href="https://sdk.quranlab.ai/privacy" target="_blank" rel="noopener">Quran Lab's privacy page</a></p>
    <div id="tajSharing" class="taj-sharing"></div>
    <p class="hint-note">Quran Lab's TajweedFormer (Quran Lab, a waqf), free, licence NPL-1.3. It hears the recitation and reports what it heard; this app's feedback is built on that with Quran Lab's documented engine.</p>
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
reciterSel.onchange = () => { prefs.reciter = reciterSel.value; store.set('qp.reciter', prefs.reciter) }
{
  // Learning pace, strictness and sounds (src/cues.ts)
  const paceNote = () => {
    const p = PACES[cueSet.pace]
    $('#paceNote').textContent = `${PACE_NAME[cueSet.pace]}: each step plays ${p.listens === 1 ? 'once' : `${p.listens} times`}; ${p.single} clean take${p.single > 1 ? 's' : ''} per level, ${p.pair} for a pair, ${p.cum} for the run from the start; ${p.hints ? 'with a first-letters level' : 'no first-letters level'}; ${Number.isFinite(p.maxWords) ? `long ayahs split at pause marks into steps of up to about ${p.maxWords} words` : 'whole ayahs'}.`
  }
  const showPace = () => { ($(`#pace_${cueSet.pace}`) as HTMLInputElement).checked = true; paceNote() }
  showPace()
  for (const k of ['gentle', 'standard', 'fast'] as Pace[]) $(`#pace_${k}`).onchange = () => { cueSet.pace = k; paceNote(); learn.refresh() }
  ;($(`#strict_${cueSet.strict}`) as HTMLInputElement).checked = true
  for (const k of ['relaxed', 'normal', 'strict'] as Strictness[]) $(`#strict_${k}`).onchange = () => { cueSet.strict = k; paintSlips() }
  const snd = $<HTMLInputElement>('#sounds'), bp = $<HTMLInputElement>('#beep')
  snd.checked = cueSet.sounds; bp.checked = cueSet.beep
  snd.onchange = () => { cueSet.sounds = snd.checked; unlockSound(); if (snd.checked) void sound('turn') }
  bp.onchange = () => { cueSet.beep = bp.checked; unlockSound(); if (bp.checked) void sound('beep') }
  ;(window as any).__showPace = showPace
}
{
  const ret = $<HTMLInputElement>('#dRet'), mins = $<HTMLInputElement>('#dMin'), max = $<HTMLInputElement>('#dMax'), nw = $<HTMLInputElement>('#dNew')
  const show = () => { ret.value = String(cards.settings.retention); $('#dRetOut').textContent = `${Math.round(cards.settings.retention * 100)}%`; mins.value = String(cards.settings.minutes); max.value = String(cards.settings.reviews); nw.value = String(cards.settings.newPerDay) }
  show()
  ret.oninput = () => { cards.settings.set('retention', Number(ret.value)); $('#dRetOut').textContent = `${Math.round(Number(ret.value) * 100)}%` }
  mins.onchange = () => { cards.settings.set('minutes', Math.round(Number(mins.value))); show() }
  max.onchange = () => { cards.settings.set('reviews', Math.round(Number(max.value))); show(); updateBadge() }
  nw.onchange = () => { cards.settings.set('newPerDay', Math.round(Number(nw.value))); show(); updateBadge() }
}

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
$('#tajBtn').onclick = () => { renderTaj(); showSheet($('#tajSheet')) }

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
  if (learn.running) { setStatus('Stop Learn first to choose another passage.'); return }
  if (learn.open) learn.hide()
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
  paintSlips()
  paintTj()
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
  audioRun = -1
  return true
}

/** Load the next page onto the end of the run. */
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
    // a picked-passage take goes on from the new page
    if (mode === 'recite' && prefs.source === 'pick' && take) void restartTake()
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

// whose turn (src/cues.ts): Listen = headphones, mic muted; Recite = your turn (no chime here: the microphone is
// already open, and a tone must not be heard as recitation)
const mainPill = new TurnPill('turn-float')
mainPill.el.id = 'mainTurn'
$('#app').append(mainPill.el)
function setMode(m: Mode) {
  mode = m
  void mainPill.set(m === 'play' ? 'listen' : m === 'recite' ? 'wait' : 'off', m === 'recite' ? 'Wait' : undefined, true)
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

// ---------- the engine (Tilawa): its code loads at start-up, its model on the first Recite ----------
type Eng = typeof engine
let eng: Eng | null = null
let engLoad: Promise<Eng> | null = null
function engineMod(): Promise<Eng> {
  engLoad ??= import('./engine.ts').then((m) => (eng = m)).catch((e) => { engLoad = null; throw e })
  return engLoad
}

function friendly(e: any): string {
  if (eng && (e?.reason || /Tilawa|Model/.test(e?.name ?? ''))) return eng.engineError(e)
  return (e?.message as string) || 'Something went wrong. Try again later.'
}

/** The model, downloaded once with progress (later loads come from this browser's cache). */
let warming: Promise<engine.Tilawa> | null = null
async function loadModel(): Promise<engine.Tilawa> {
  const m = eng ?? (await engineMod())
  if (m.engineLoaded()) return m.loadEngine(() => {})
  if (warming) {
    setStatus('Opening the recitation model…')
    try { return await warming } catch { warming = null }
  }
  progress.hidden = false
  const bar = progress.firstElementChild as HTMLElement
  let cached = true
  try {
    return await m.loadEngine((stage, f, fromCache) => {
      if (stage === 'model' && !fromCache) cached = false
      bar.style.width = `${Math.round(f * 100)}%`
      if (stage === 'warmup') setStatus(cached ? 'Opening the recitation model…' : 'Preparing the recitation model…')
      else if (stage === 'model') setStatus(fromCache ? 'Opening the recitation model…' : `Downloading the recitation model (only this once): ${Math.round(f * 100)}%`)
      else if (!fromCache) setStatus(`Downloading the Quran reference (only this once): ${Math.round(f * 100)}%`)
    }).then((t) => { store.set('qp.model', true); return t })
  } finally { progress.hidden = true }
}
/** Once the model has been downloaded on this device, open it from the cache in the background so Recite starts at once. */
function warmModel() {
  if (!store.bool('qp.model', false) || warming || eng?.engineLoaded()) return
  warming = engineMod().then((m) => m.loadEngine(() => {}))
  warming.catch(() => { warming = null })
}

// ---------- reciting: one take from Recite to Stop (one Tilawa session, or a few when it rolls on to the next surah) ----------
let take: engine.Take | null = null
let takeSeq = 0
let takeState = ''
let resumeOnShow = false
let pending: engine.WordRef | null = null
let jumping = false
let rollTimer = 0
let restarting: Promise<void> | null = null
const heard = new Set<string>() // "s:a:w" of every word the place reached in this take (for the length of a skip)
const wkey = (s: number, a: number, w: number) => `${s}:${a}:${w}`

function surahName(n: number) { const c = chapterById.get(n); return c ? c.name : `surah ${n}` }

/** Pick a passage: from the reader's place to the end of its surah. */
function passageHere(): engine.MemorizationPassage | null {
  const at = place ?? firstOnPage(shownPage)
  if (!at || !ayahs[at.a]) return null
  const a = ayahs[at.a]
  const ch = chapterById.get(a.surah)
  return { surah: a.surah, fromAyah: a.number, toAyah: Math.max(a.number, ch?.verses ?? a.number) }
}

async function openTake(prepared: engine.Prepared | null) {
  const t = await loadModel()
  if (modeNow() !== 'recite') { prepared?.release(); return }
  const passage = prefs.source === 'pick' ? passageHere() : null
  if (prefs.source === 'pick' && !passage) throw new Error('The page is still loading. Tap Recite again in a moment.')
  const m = eng ?? (await engineMod())
  const seq = ++takeSeq
  const tk = new m.Take(t, passage, {
    place: (w, e) => { tjTap?.place(w, e.timeMs, e.observed[0]?.span?.start ?? null, e.observed[0]?.prefix === 'basmala'); if (seq === takeSeq) { noteDrift(w, e); onTakePlace(w) } },
    state: (s) => { if (seq === takeSeq) onTakeState(s) },
    // the last decisions of a take that is closing still count
    checker: (e) => onChecker(e),
    withdrawn: (ws) => { if (seq === takeSeq) onWithdrawn(ws) },
  })
  take = tk
  takeState = ''
  onTakeState('acquiring')
  try {
    // Tajweed check on: the app's one microphone stream feeds Tilawa and Quran Lab's SDK the same samples
    if (rmic) { prepared?.release(); tjTap?.sessionStarted(); tk.startPushed(rmic, (pcm, rate) => tjTap?.push(pcm, rate)) }
    else await tk.start(prepared)
  } catch (e) { if (take === tk) take = null; void tk.stop(); throw e }
  if (take !== tk || modeNow() !== 'recite') { void tk.stop(); return }
  void mainPill.set('turn', undefined, true)
  setStatus(passage
    ? `Listening… recite ${surahName(passage.surah)} from ayah ${passage.fromAyah}.`
    : 'Listening… start reciting anywhere. The page will find you.')
}

/** End the open take and start another from the place (another page, the next surah). The microphone stays allowed. */
function restartTake(): Promise<void> {
  restarting ??= (async () => {
    clearTimeout(rollTimer)
    const old = take
    take = null
    takeSeq++
    pending = null
    await old?.stop()
    if (modeNow() !== 'recite') return
    try { await openTake(null) } catch (e) { setStatus(friendly(e)); if (modeNow() === 'recite') setMode('idle') }
  })().finally(() => { restarting = null })
  return restarting
}

async function startRecite() {
  if (mode === 'recite') return stopRecite()
  if (mode === 'play') stopPlay()
  hideFirstNote()
  // the microphone has to be asked inside the tap on iOS
  const withTj = tajOn && tajReady()
  if (tajOn && !tajReady()) tajStart()
  let prepared: engine.Prepared | null = null
  if (withTj) { try { rmic = new OpenMic() } catch { rmic = null } }
  if (!rmic) prepared = eng ? eng.prepareMic() : null
  setMode('recite')
  clearSlips()
  clearTj()
  if (rmic) {
    const ps = prefs.source === 'pick' ? passageHere() : null
    const startsAt = ps && place ? { surah: ps.surah, ayah: ps.fromAyah, word: place.w + 1 } : ps ? { surah: ps.surah, ayah: ps.fromAyah, word: 1 } : null
    tjTap = newTap(startsAt, quranComWords, (c) => { tjChecks.push(c); paintTj() })
    try { await rmic.start() } catch (e) { rmic.close(); rmic = null; tjTap?.cancel(); tjTap = null; setStatus(friendly(e)); setMode('idle'); return }
  } else if (tajOn && TJ_KEY) setStatus('The tajweed model is still getting ready; this take is followed without it.')
  heard.clear()
  lastLocked = null
  lockedRun = 0
  try {
    await openTake(prepared)
  } catch (e) {
    prepared?.release()
    rmic?.close(); rmic = null; tjTap?.cancel(); tjTap = null
    take = null
    setStatus(friendly(e))
    if (modeNow() === 'recite') setMode('idle')
  }
}

async function stopRecite() {
  clearTimeout(rollTimer)
  const wasOpen = !!take
  setMode('idle')
  setStatus('Stopped.')
  const t = take
  take = null
  takeSeq++
  pending = null
  await restarting
  await t?.stop()
  const mic = rmic, tap = tjTap
  rmic = null; tjTap = null
  mic?.close()
  if (wasOpen) { recordSlips(t); updateBadge(true) }
  if (tap) {
    if (wasOpen) setStatus('Stopped. Finishing the tajweed check…')
    // Quran Lab's check of the last ayah (shown in purple); Tilawa's word marks are already decided
    const done = await Promise.race([tap.end().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 12000))])
    if (!done) tap.cancel()
    tjUnchecked = tap.unchecked
    paintTj()
  }
  if (wasOpen && modeNow() === 'idle') {
    const n = confirmedSlips().length
    const tm = tjChecks.reduce((k, c) => k + c.marks.length, 0)
    setStatus(n || tm ? 'Stopped. Marks are on the words.' : tap ? `Stopped. No word mistakes were marked this take. ${tjChecks.length ? 'Tajweed check: nothing to show.' : 'No ayah was tajweed-checked.'}` : 'Stopped. No word mistakes were marked this take.')
    if (n || tap) showSlips()
  }
}

function onTakeState(st: string) {
  if (st === takeState) return
  takeState = st
  live.querySelector('span')!.textContent =
    st === 'locked' ? 'Following' : st === 'ambiguous' ? 'Narrowing down…' : st === 'acquiring' ? (prefs.source === 'find' ? 'Finding your place…' : 'Listening') : 'Listening'
}

// ---------- drifts into a similar passage (mutashabihat), for Daily's Twin cards ----------
// Tilawa's own `relocated` (a slot-differing parallel span read as the other copy) is recorded as it is. A jump of the
// locked place elsewhere (another surah, or more than an ayah away) after at least two words at the old place is
// recorded only when the two ayahs share a run of 3+ words on Quran.com's text (cards.similar); otherwise it was a move.
let lastLocked: engine.WordRef | null = null
let lockedRun = 0
function noteDrift(w: engine.WordRef, e: engine.PositionEvent) {
  const dmode = prefs.memorize ? 'revise' as const : 'recite' as const
  const rl = e.relocated
  if (rl && (rl.from.surah !== rl.to.surah || rl.from.ayah !== rl.to.ayah)) {
    slipStore.addDrift({ id: `R${Date.now().toString(36)}:${rl.from.surah}:${rl.from.ayah}:${rl.to.surah}:${rl.to.ayah}`, t: Date.now(), mode: dmode, from: { ...rl.from }, to: { ...rl.to }, source: 'relocated' })
  }
  const last = lastLocked
  lastLocked = { ...w }
  if (!last) { lockedRun = 1; return }
  const near = w.surah === last.surah && w.ayah >= last.ayah - 0 && w.ayah <= last.ayah + 1
  if (near) { lockedRun++; return }
  const run = lockedRun
  lockedRun = 1
  if (run < 2) return
  const from = { ...last }, to = { ...w }, t = Date.now()
  void cards.similar(from, to).then((r) => {
    if (r.ok) slipStore.addDrift({ id: `J${t.toString(36)}:${from.surah}:${from.ayah}:${to.surah}:${to.ayah}`, t, mode: dmode, from, to, source: 'jump' })
  }).catch(() => {})
}

function onTakePlace(p: engine.WordRef) {
  heard.add(wkey(p.surah, p.ayah, p.word))
  pending = p
  if (!jumping) void jump()
  const ps = take?.passage
  if (!ps) return
  clearTimeout(rollTimer)
  if (p.surah === ps.surah && p.ayah === ps.toAyah) {
    // the last ayah of the surah: once its last word is said and a moment passes, go on with the next surah
    const ai = ayahs.findIndex((a) => a.surah === p.surah && a.number === p.ayah)
    if (ai >= 0 && p.word >= ayahs[ai].words.length) rollTimer = window.setTimeout(() => void rollOn(ps.surah), 3500)
  } else if (p.surah !== ps.surah || p.ayah < ps.fromAyah) {
    // the reader is clearly somewhere else: follow there with a passage of its own
    rollTimer = window.setTimeout(() => { if (take?.passage === ps) void restartTake() }, 1500)
  }
}

async function rollOn(surah: number) {
  if (modeNow() !== 'recite') return
  if (surah >= 114) { setStatus('You reached the end of the Quran. May Allah accept it.'); await stopRecite(); return }
  if (!(await openAt(surah + 1, 1))) return
  setStatus(`On to ${surahName(surah + 1)}.`)
  await restartTake()
}

function onWithdrawn(ws: engine.WordRef[]) {
  for (const w of ws) {
    heard.delete(wkey(w.surah, w.ayah, w.word))
    const f = flatOf(w)
    if (f >= 0 && f < cur) { flat[f].classList.remove('done'); fflat[f]?.classList.remove('done') }
  }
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
        if (prefs.source === 'find') setStatus(`Found you in ${surahName(p.surah)}, ayah ${p.ayah}.`)
      }
    }
  } catch (e) {
    setStatus(friendly(e))
  } finally { jumping = false }
}

// ---------- mistake marks: only what Tilawa confirmed (or an omission it says is still owed) ----------
type SlipKind = 'missed' | 'wrong' | 'added' | 'skip'
// due: a suspected mark shown before Tilawa is sure (Settings, Mistake marks): Normal = a faint dotted hint,
// Strict = the mark itself in a light colour; Relaxed shows none. Only confirmed marks are listed or stored.
interface Slip { id: string; kind: SlipKind; at: engine.WordRef; due: boolean }
const slips = new Map<string, Slip>()
let painted: HTMLElement[] = []
const KIND: Record<string, SlipKind> = { omitted_word: 'missed', wrong_word: 'wrong', added_word: 'added', skipped_passage: 'skip' }
const KIND_LABEL: Record<SlipKind, string> = { missed: 'missed', wrong: 'different word', added: 'extra word', skip: 'skipped' }

function onChecker(e: engine.CheckerEvent) {
  const kind = KIND[e.errorClass]
  if (!kind) return
  if (e.state === 'confirmed') { const was = slips.get(e.id); slips.set(e.id, { id: e.id, kind, at: e.location, due: false }); if (!was || was.due) void sound('beep') }
  else if (e.state === 'suspected') { if (cueSet.strict === 'relaxed') return; if (!slips.has(e.id)) slips.set(e.id, { id: e.id, kind, at: e.location, due: true }) }
  else if (e.state === 'resolved' || e.state === 'uncertain') { if (!slips.delete(e.id)) return }
  else return
  paintSlips()
  if (!$('#slips').hidden) renderSlips()
}
const confirmedSlips = () => [...slips.values()].filter((s) => !s.due)
const STORE_KIND: Record<SlipKind, slipStore.SlipKindRec> = { missed: 'missed', wrong: 'different', added: 'extra', skip: 'skipped' }
/** Every confirmed mark of a finished Recite/Revise take goes into the local slip store (src/slips.ts). */
function recordSlips(t: engine.Take | null) {
  const list = confirmedSlips()
  if (!list.length) return
  const take = `R${Date.now().toString(36)}`
  const ps = t?.passage
  slipStore.addSlips(list.map((s) => ({
    id: `${take}:${s.id}`, t: Date.now(), mode: prefs.memorize ? 'revise' : 'recite', surah: s.at.surah, ayah: s.at.ayah, word: s.at.word,
    kind: STORE_KIND[s.kind], portion: ps ? `${ps.surah}:${ps.fromAyah}-${ps.toAyah}` : null, step: null, take,
  })))
}

/** flat index of a Tilawa word (1-based word), -1 when it is not in the run. */
function flatOf(w: engine.WordRef): number {
  const ai = ayahs.findIndex((a) => a.surah === w.surah && a.number === w.ayah)
  if (ai < 0 || !ayahs[ai].words.length) return -1
  return flatStart[ai] + Math.max(0, Math.min(ayahs[ai].words.length - 1, w.word - 1))
}

/** The words a skip covers: from its first word to the end of that ayah, and on through whole ayahs never heard. */
function skipSpan(w: engine.WordRef): number[] {
  const ai = ayahs.findIndex((a) => a.surah === w.surah && a.number === w.ayah)
  if (ai < 0) return []
  const out: number[] = []
  const f0 = flatOf(w)
  for (let f = f0; f < flatStart[ai] + ayahs[ai].words.length; f++) out.push(f)
  for (let j = ai + 1; j < ayahs.length && j < ai + 20 && ayahs[j].surah === w.surah; j++) {
    const a = ayahs[j]
    if (a.words.some((_, i) => heard.has(wkey(a.surah, a.number, i + 1)))) break
    for (let i = 0; i < a.words.length; i++) out.push(flatStart[j] + i)
  }
  return out
}

function paintSlips() {
  for (const el of painted) el.classList.remove('mk', 'mk-missed', 'mk-wrong', 'mk-added', 'mk-skip', 'mk-due', 'mk-skip-first', 'mk-sus')
  painted = []
  const add = (f: number, ...cls: string[]) => {
    for (const el of [flat[f], fflat[f]]) if (el) { el.classList.add(...cls); painted.push(el) }
  }
  for (const s of slips.values()) {
    if (s.due) {
      const st = cueSet.strict
      if (st === 'relaxed') continue
      const f = flatOf(s.at)
      if (f >= 0) { if (st === 'strict') add(f, 'mk-sus', `mk-${s.kind === 'skip' ? 'missed' : s.kind}`); else add(f, 'mk-due') }
      continue
    }
    if (s.kind === 'skip') { skipSpan(s.at).forEach((f, i) => (i ? add(f, 'mk', 'mk-skip') : add(f, 'mk', 'mk-skip', 'mk-skip-first'))); continue }
    const f = flatOf(s.at)
    if (f >= 0) add(f, 'mk', `mk-${s.kind}`)
  }
}

function clearSlips() {
  slips.clear()
  paintSlips()
  $('#slips').hidden = true
  document.body.classList.remove('slips-open')
}

function renderSlips() {
  const list = $('#slipsList')
  list.innerHTML = ''
  const items = confirmedSlips().sort((x, y) => x.at.surah - y.at.surah || x.at.ayah - y.at.ayah || x.at.word - y.at.word)
  if (!items.length) { if ($('#tjBlock').hidden) { $('#slips').hidden = true; document.body.classList.remove('slips-open') } return }
  for (const s of items) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = `slip slip-${s.kind}`
    const f = flatOf(s.at)
    const word = f >= 0 ? (fflat[f]?.querySelector('.ar')?.textContent ?? '') : ''
    const where = s.kind === 'skip' ? `${s.at.surah}:${s.at.ayah}` : `${s.at.surah}:${s.at.ayah} · word ${s.at.word}`
    b.innerHTML = `<span class="slip-ar" lang="ar" dir="rtl"></span><span class="slip-where"></span><span class="slip-kind"></span>`
    b.querySelector('.slip-ar')!.textContent = s.kind === 'skip' ? '' : word
    b.querySelector('.slip-where')!.textContent = where
    b.querySelector('.slip-kind')!.textContent = KIND_LABEL[s.kind]
    b.onclick = () => void goToSlip(s)
    li.append(b)
    list.append(li)
  }
}
function showSlips() {
  renderSlips()
  const tj = renderTj()
  const any = confirmedSlips().length > 0
  $('#slipsTitle').hidden = !any
  $('#slipsList').hidden = !any
  if (any || tj) { $('#slips').hidden = false; document.body.classList.add('slips-open') }
}

async function goToSlip(s: Slip, label?: string) {
  if (mode !== 'idle') return
  if (!(await openAt(s.at.surah, s.at.ayah, s.at.word - 1))) return
  const f = flatOf(s.at)
  const el = prefs.view === 'flow' ? fflat[f] : flat[f]
  if (prefs.view === 'flow') centerOn(el, true)
  el?.classList.remove('mk-flash'); void el?.offsetWidth; el?.classList.add('mk-flash')
  setStatus(`${s.at.surah}:${s.at.ayah}${s.kind === 'skip' ? '' : `, word ${s.at.word}`} · ${label ?? KIND_LABEL[s.kind]}`)
}
$('#slipsX').onclick = () => { $('#slips').hidden = true; document.body.classList.remove('slips-open') }
$('#slipsClear').onclick = () => { clearSlips(); clearTj(); setStatus('Marks cleared.') }

function hideFirstNote() {
  if (!firstNote.hidden) { firstNote.hidden = true; store.set('qp.noteSeen', true) }
}

// ---------- Tajweed check (Quran Lab, src/tajweed/ql.ts): purple feedback beside Tilawa's coral word marks ----------
// Off by default (`qp.tajweed`). When on, Recite and Learn feed one microphone stream to both engines: Tilawa follows
// the place and gives the word marks; Quran Lab's SDK hears the same audio and the documented engine checks each whole
// ayah after it ends. The two are never merged into one result.
const TJ_KEY = !!import.meta.env.VITE_QURANLAB_KEY
let tjm: typeof TJ | null = null
let tajOn = TJ_KEY && store.bool('qp.tajweed', false)
let tjLoading: Promise<unknown> | null = null
let tjErr = ''
let tjProg = -1
let tjTap: TJ.TajweedTap | null = null
let rmic: OpenMic | null = null
let tjChecks: TJ.AyahCheck[] = []
let tjUnchecked = 0
let tjPainted: HTMLElement[] = []
const tjMod = () => import('./tajweed/ql.ts').then((m) => (tjm = m))
const tajReady = () => !!tjm?.isReady()
function tajStart() {
  if (tjLoading || tajReady() || !TJ_KEY) return
  tjErr = ''
  tjProg = -1
  tjLoading = tjMod()
    .then((m) => m.loadModel((p) => { tjProg = p.stage === 'download' && p.total ? p.done / p.total : 1; renderTajState() }))
    .then(() => { store.set('qp.tajModel', true); mountSharing() })
    .catch((e) => { tjErr = tjm ? tjm.friendlyError(e) : 'Tajweed check could not start. Try again later.' })
    .finally(() => { tjLoading = null; renderTajState() })
  renderTajState()
}
function renderTajState() {
  const b = $('#tajBtn')
  b.classList.toggle('on', tajOn)
  b.setAttribute('aria-pressed', String(tajOn))
  const st = $('#tajState'), pr = $('#tajProgress')
  pr.hidden = true
  if (!TJ_KEY) st.textContent = 'Tajweed check is not available in this build.'
  else if (!tajOn) st.textContent = 'Off. Turn it on to have each ayah checked after you recite it.'
  else if (tjErr) st.textContent = tjErr
  else if (tjLoading) {
    const pct = Math.round(Math.max(0, tjProg) * 100)
    st.textContent = tjProg >= 0 && tjProg < 1 ? `Downloading the tajweed model (only this once): ${pct}%` : store.bool('qp.tajModel', false) ? 'Opening the tajweed model…' : 'Getting the tajweed model ready (the first time it downloads about 55 MB)…'
    if (tjProg >= 0 && tjProg < 1) { pr.hidden = false; (pr.firstElementChild as HTMLElement).style.width = `${pct}%` }
  } else if (tajReady()) st.textContent = `On, for Recite and Learn. The model is ready on this device (TajweedFormer ${tjm!.currentModel()!.version}).`
  else st.textContent = 'On. The model opens the next time you recite.'
}
function mountSharing() {
  const c = tjm?.currentClient()
  const box = $('#tajSharing')
  if (!c || box.firstElementChild) return
  // the SDK's own sharing settings: the learner's switch, "What is shared" and "Delete what I shared"
  const el = document.createElement('quranlab-sharing-settings') as HTMLElement & { client?: unknown }
  el.client = c
  box.append(el)
}
function renderTaj() { ($('#tajOn') as HTMLInputElement).checked = tajOn; renderTajState(); mountSharing() }
$('#tajOn').onchange = () => {
  tajOn = TJ_KEY && ($('#tajOn') as HTMLInputElement).checked
  store.set('qp.tajweed', tajOn)
  if (tajOn) tajStart()
  renderTajState()
}
if (tajOn) setTimeout(tajStart, 1200) // the model is fetched at launch, not at the first recitation
if (import.meta.env.DEV) {
  // development only: a clean recording through the SDK and the engine, for counting false tajweed marks
  ;(window as any).__tjEval = async (url: string, surah: number, ayah: number, words: number) => {
    const m = await tjMod()
    const buf = await (await fetch(url)).arrayBuffer()
    const ac = new OfflineAudioContext(1, 16000, 16000)
    const dec = await ac.decodeAudioData(buf)
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000)
    const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start()
    const pcm = (await off.startRendering()).getChannelData(0)
    const c = await m.checkSamples(pcm, surah, ayah, words)
    return c ? { marks: c.marks, engineMs: c.ms, sdkMs: (c as any).sdkMs, sec: dec.duration, hidden: m.stoppedHidden.slice() } : { unchecked: true, mismatches: m.mismatches }
  }
}
// development only: ?quranlab-sample runs the model's first sample clip and the engine's live check (tests/fixtures)
if (import.meta.env.DEV && new URLSearchParams(location.search).has('quranlab-sample')) {
  void tjMod().then(async (m) => {
    const out = document.createElement('pre'); out.id = 'qlSample'; out.style.cssText = 'position:fixed;inset:auto 0 0 0;z-index:99;max-height:50vh;overflow:auto;background:#111;color:#ddd;font-size:11px;margin:0;padding:8px'
    document.body.append(out)
    try {
      out.textContent = await m.liveCheck()
      const v = await m.liveVectors(import.meta.env.BASE_URL)
      out.textContent += '\n' + v.lines.join('\n') + '\n' + JSON.stringify(m.stats)
      out.dataset.done = v.failures ? 'fail' : 'ok'
    } catch (e: any) { out.textContent += `\nfailed: ${e?.code ?? ''} ${e?.message ?? e}`; out.dataset.done = 'error' }
  })
}
renderTajState()
// read-only numbers for tests and support: timings of the tajweed check on this device (no audio, no text)
;(window as any).__qpTajweed = () => ({ on: tajOn, ready: tajReady(), stats: tjm?.stats ?? null, mismatches: tjm?.mismatches ?? [], checks: tjChecks.map((c) => ({ a: `${c.surah}:${c.ayah}`, marks: c.marks.map((m) => `${m.cls}@${m.word}:${m.heard}/${m.expected}`), ms: Math.round(c.ms) })), unchecked: tjUnchecked, log: tjm?.tapLog() ?? [], stoppedHidden: tjm?.stoppedHidden ?? [] })

const quranComWords = (surah: number, ayah: number) => ayahs.find((a) => a.surah === surah && a.number === ayah)?.words.length
function newTap(startsAt: { surah: number; ayah: number; word: number } | null, wordCount: (s: number, a: number) => number | undefined, onAyah?: (c: TJ.AyahCheck) => void) {
  if (!tajOn || !tajReady() || !tjm) return null
  return new tjm.TajweedTap({ wordCount, startsAt, onAyah })
}
function paintTj() {
  for (const el of tjPainted) { el.classList.remove('tj'); el.removeAttribute('data-tj') }
  tjPainted = []
  for (const c of tjChecks) for (const m of c.marks) {
    const f = flatOf(m)
    if (f < 0) continue
    for (const el of [flat[f], fflat[f]]) if (el) { el.classList.add('tj'); el.dataset.tj = tjm?.CLASS_TEXT[m.cls] ?? m.cls; tjPainted.push(el) }
  }
}
function renderTj() {
  const block = $('#tjBlock'), list = $('#tjList')
  list.innerHTML = ''
  const marks = tjChecks.flatMap((c) => c.marks).sort((x, y) => x.surah - y.surah || x.ayah - y.ayah || x.word - y.word)
  if (!tjChecks.length && !tjUnchecked) { block.hidden = true; return false }
  block.hidden = false
  for (const m of marks) {
    const li = document.createElement('li')
    const b = document.createElement('button')
    b.className = 'slip slip-tj'
    const f = flatOf(m)
    const word = f >= 0 ? (fflat[f]?.querySelector('.ar')?.textContent ?? '') : ''
    b.innerHTML = `<span class="slip-ar" lang="ar" dir="rtl"></span><span class="slip-where"></span><span class="slip-kind"></span><span class="slip-heard" dir="rtl" lang="ar"></span>`
    b.querySelector('.slip-ar')!.textContent = word
    b.querySelector('.slip-where')!.textContent = `${m.surah}:${m.ayah} · word ${m.word}`
    b.querySelector('.slip-kind')!.textContent = `${tjm?.CLASS_TEXT[m.cls] ?? m.cls}${m.more ? ` (+${m.more} more)` : ''}`
    b.querySelector('.slip-heard')!.textContent = m.heard ? `heard ${m.heard} · the ayah has ${m.expected}` : ''
    b.onclick = () => void goToSlip({ id: '', kind: 'wrong', at: { surah: m.surah, ayah: m.ayah, word: m.word }, due: false }, tjm?.CLASS_TEXT[m.cls] ?? m.cls)
    li.append(b)
    list.append(li)
  }
  const n = tjChecks.length
  $('#tjSummary').textContent = `${n ? `${n} ${n === 1 ? 'ayah' : 'ayahs'} checked${marks.length ? '' : ', nothing to show'}.` : 'No ayah was checked.'}${tjUnchecked ? ` ${tjUnchecked} not checked (joined to the next without a pause, recited in part, or begun with the basmala).` : ''} Automatic tajweed feedback can be wrong. It does not replace a qualified teacher.`
  return true
}
function clearTj() { tjChecks = []; tjUnchecked = 0; paintTj(); $('#tjBlock').hidden = true }

// ---------- Listen: a reciter plays the ayahs, the words light up with the audio ----------
// Reciters without word timings (everyayah.com): the ayah's timings are aligned with Tilawa when the model is already
// loaded on this device, or estimated (src/timing.ts); never a download just for Listen.
let quranComReciters: { id: number; name: string }[] = []
// Listen never waits for an alignment: it starts on the quick estimate (or a saved alignment) and, when the model is
// loaded, aligns in the background; `info.words` is updated in place, so the lit word follows the better timings.
async function withTimings(info: AyahAudio): Promise<AyahAudio> {
  if (!info.approx) return info
  const m = eng?.loadedEngine() ?? null
  if (m) void timed(info, m)
  return info.words.length ? info : timed(info, null)
}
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
    const reciter = reciterName(prefs.reciter, quranComReciters)
    setStatus(`Playing ${reciter}${isEveryAyah(prefs.reciter) ? ' (approximate word timing)' : ''}. Tap Stop to end.`)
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
  const raw = map.get(ay.key)
  if (!raw) { setStatus(`No audio for ${ay.key} from this reciter.`); stopPlay(); return }
  const info = await withTimings(raw)
  if (mode !== 'play') return
  playIdx = i
  audioRun = run.version
  stats.practised(ay.surah)
  audio.src = info.url
  const nx = ayahs[i + 1]
  if (nx) void audioFor(nx.surah).then((m2) => { const n2 = m2.get(nx.key); if (n2) { nextAudio.src = n2.url; void withTimings(n2) } }).catch(() => {})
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

// ---------- when I tap Recite: follow the passage I picked, or find my place anywhere ----------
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
}

$('#srcPick').onchange = () => { if (mode === 'idle') setSource('pick') }
$('#srcFind').onchange = () => { if (mode === 'idle') setSource('find') }
setSource(prefs.source, false)

startBtn.onclick = () => { if (learn.open) learn.hide(); if (daily.open) daily.hide(); void startRecite() }
playBtn.onclick = () => { if (learn.open) learn.hide(); if (daily.open) daily.hide(); void startPlay() }

// ---------- Learn: memorize a portion step by step (src/learn.ts) ----------
const learnBtn = $<HTMLButtonElement>('#learnBtn')
const learn = initLearn($('#app'), {
  chapter: (n) => chapterById.get(n),
  chapters: () => chapters,
  reciter: () => prefs.reciter,
  here: () => {
    const a = place ? ayahs[place.a] : null
    return a ? { surah: a.surah, ayah: a.number, page: flatPage[cur] ?? a.page } : { surah: currentSurah(), ayah: 1, page: shownPage || 1 }
  },
  loadModel: async () => {
    const t = await loadModel()
    return t
  },
  status: setStatus,
  tajweedTap: (startsAt, wordCount) => {
    if (tajOn && !tajReady()) tajStart()
    return newTap(startsAt, wordCount)
  },
  beforeOpen: async () => { if (mode === 'play') stopPlay(); else if (mode === 'recite') await stopRecite() },
  shown: (on) => {
    document.body.classList.toggle('learn-open', on)
    $('#modeTitle').textContent = on ? 'Learn' : ''
    learnBtn.classList.toggle('on', on)
    learnBtn.setAttribute('aria-pressed', String(on))
    if (!on) { fit(); if (prefs.view === 'flow') recenter() }
  },
  running: (on) => {
    document.body.classList.toggle('learning', on)
    void keepAwake(on)
    if (!on) { stats.save(); updateBadge(true) }
  },
  openDaily: () => { void openDaily() },
  dueDaily: () => cards.dueCount(),
  paceChanged: () => (window as any).__showPace?.(),
})
learnBtn.onclick = async () => {
  if (learn.open) { learn.hide(); setStatus(''); return }
  if (daily.running) return
  if (mode === 'play') stopPlay(); else if (mode === 'recite') await stopRecite()
  if (daily.open) daily.hide()
  hideFirstNote()
  closeSheet()
  learn.show()
}

// ---------- Daily: FSRS recall cards from learned portions and slips (src/daily.ts, src/cards.ts) ----------
const dailyBtn = $<HTMLButtonElement>('#dailyBtn')
const daily = initDaily($('#app'), {
  chapter: (n) => chapterById.get(n),
  reciter: () => prefs.reciter,
  loadModel: () => loadModel(),
  status: setStatus,
  shown: (on) => {
    document.body.classList.toggle('learn-open', on)
    $('#modeTitle').textContent = on ? 'Daily' : ''
    dailyBtn.classList.toggle('on', on)
    dailyBtn.setAttribute('aria-pressed', String(on))
    if (!on) { fit(); if (prefs.view === 'flow') recenter() }
  },
  running: (on) => {
    document.body.classList.toggle('learning', on)
    void keepAwake(on)
    if (!on) stats.save()
  },
  openLearn: (surah, ayah) => {
    daily.hide()
    learn.showAt(surah, ayah)
  },
  changed: () => updateBadge(),
})
/** The Daily badge: how many cards today's session would show. */
function updateBadge(resync = false) {
  const paint = () => {
    const n = cards.dueCount()
    const b = $('#dailyBadge')
    b.hidden = n === 0
    b.textContent = n > 99 ? '99+' : String(n)
    dailyBtn.setAttribute('aria-label', n ? `Daily review cards, ${n} due` : 'Daily review cards')
  }
  paint()
  if (resync) void cards.sync().then(paint).catch(() => {})
}
async function openDaily() {
  if (learn.running) return
  if (mode === 'play') stopPlay(); else if (mode === 'recite') await stopRecite()
  if (learn.open) learn.hide()
  hideFirstNote()
  closeSheet()
  daily.show()
}
dailyBtn.onclick = () => { if (daily.open) { daily.hide(); setStatus(''); return } void openDaily() }

// ---------- Revise: words stay hidden until the reader's place reaches them (memorization) ----------
// One tap arms it (or turns it off); it does not start the microphone. Recite then follows as usual.
let reviseCounted = false
function countRevise() { if (!reviseCounted) { reviseCounted = true; stats.reviseSession() } }
reviseBtn.onclick = () => {
  if (learn.running || daily.running) return
  if (learn.open) learn.hide()
  if (daily.open) daily.hide()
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
  else if (mode === 'recite' && take) stats.addTime('recite', sec)
  else if (learn.running) { const a = learn.activity(); if (a) stats.addTime(a, sec) }
  else if (daily.running) { const a = daily.activity(); if (a) stats.addTime(a, sec) }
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
  const d = cards.summary()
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
      <div><span>Portions learned (Learn)</span><b>${slipStore.portions().length}</b></div>
      <div><span>Ayahs learned</span><b>${slipStore.portions().reduce((n, p) => n + p.toAyah - p.fromAyah + 1, 0)}</b></div>
    </div>
    <h3>Daily</h3>
    <div class="facts">
      <div><span>Cards</span><b>${d.cards}</b></div>
      <div><span>Due today</span><b>${d.due}</b></div>
      <div><span>Due tomorrow</span><b>${d.tomorrow}</b></div>
      <div><span>Reviews, last 7 days</span><b>${d.reviewsWeek}</b></div>
      <div><span>Not yet started</span><b>${d.newCards}</b></div>
      <div><span>Set aside to relearn in Learn</span><b>${d.leeches}</b></div>
      <div><span>Pages recited in Daily</span><b>${d.pages}</b></div>
    </div>
    <p class="stats-note">A learning aid: what is due and when, so reviews come at the right time. It does not score you.</p>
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
  if (openSheet || e.ctrlKey || e.metaKey || e.altKey || learn.open || daily.open) return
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
    learnBtn.disabled = false
    dailyBtn.disabled = false
    updateBadge(true)
    if (prefs.view === 'flow') recenter()
  } catch (e) {
    frame.innerHTML = `<p class="loading" dir="ltr"></p>`
    frame.querySelector('p')!.textContent = `${(e as Error).message}. Check your connection and reload.`
    setStatus(`${(e as Error).message}. Check your connection and reload.`)
  }
  fit()
  // the picker: Quran.com's word-timed reciters first (preferred), then everyayah.com's (approximate timing)
  const fillReciters = (rs: { id: number; name: string }[]) => {
    quranComReciters = rs
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
    reciterSel.innerHTML = `<optgroup label="Word-timed">${rs.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</optgroup>`
      + `<optgroup label="More reciters (approximate timing)">${EVERYAYAH.map(([sub, name]) => `<option value="ea:${esc(sub)}">${esc(name)} · approximate timing</option>`).join('')}</optgroup>`
    const ok = [...reciterSel.options].some((o) => o.value === prefs.reciter)
    reciterSel.value = ok ? prefs.reciter : String(rs[0]?.id ?? 7)
  }
  loadReciters().then(fillReciters).catch(() => fillReciters([{ id: 7, name: 'Mishari Rashid al-`Afasy' }]))
  // the engine's code is small and loads now (so the first tap can open the microphone); its model waits for Recite
  window.setTimeout(() => { void engineMod().then(warmModel).catch(() => {}) }, 1200)
  if (!last || (last.surah === 1 && last.ayah === 1)) setStatus('Ready. Tap Recite and read aloud, or Listen to a reciter.')
  startBtn.disabled = false
}

// app shell for the home-screen app (production only; it never touches models, audio, fonts or Quran.com)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}) })
}

void boot()
