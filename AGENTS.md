# Quran Prompter: notes for coding assistants

Quran Prompter follows the reader's place on the mushaf and gently marks word mistakes. One engine does all the listening: Tilawa (`@tilawa/core`, https://tilawa.dev, code MIT, models CC BY 4.0), on the device. Quran text, page layout, translations and reciter audio come from the Quran.com API, never from memory. The app has no keys or secrets.

## Engine (src/engine.ts)

- Read Tilawa's own README, quickstart, API reference and CHANGELOG for the installed version before changing anything here; never guess the API. Upgrade to the npm `latest` tag deliberately and re-test.
- The engine module (code only) loads shortly after start-up so the first Recite tap can open the microphone inside the gesture (iOS); the model downloads only on the first Recite, with a one-time progress bar, and is then served from the browser's Cache API. `tier` is left to the SDK (`auto`: Lite on phones).
- **Pick a passage** = `tilawa.startMemorization({ surah, fromAyah, toAyah })` from the reader's place to the end of that surah. When the reader finishes the surah, the take rolls on to the next surah with a new session; when the reader clearly recites elsewhere (another surah, or before the passage), or turns the page during a take, a new session starts at the new place.
- **Find my place** = `tilawa.startFreeRecitation()`.
- A take (Recite to Stop) is one session, or a few when it rolls on. `Take.stop()` stops the microphone and ends the session so the last open mistakes are decided before the list is shown.
- Listen (reciter playback) never runs while a microphone take is open.

## Mistake marks (src/main.ts, "mistake marks")

- Only Tilawa's `checker` states decide what shows: `confirmed` gets a mark; a `suspected` omission sent with `due: true` gets a very faint dotted hint (a word still owed); `resolved` and `uncertain` take a mark down; plain `suspected` shows nothing. Never add thresholds, re-judging, scores or a second model of our own.
- Kinds: `omitted_word` = coral outline + "missed" label; `wrong_word` = coral underline ("different"); `added_word` = a small dot between words ("extra"); `skipped_passage` = a soft coral bar from the first skipped word to the end of its ayah, and on through following ayahs none of whose words were heard ("skipped").
- Marks are kept by Tilawa word reference (`{surah, ayah, word}`, 1-based) and repainted on both views whenever the run of pages changes. In Revise a marked word is shown. After Stop, "Mistakes this take" lists them (tap to go to the word) with "Clear marks". A new Recite starts with no marks.
- Tone: gentle, no scores, no religious-ruling language. The disclaimer (Settings and the one-time note): "Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher." Stats never count correctness.

## Learn mode (src/learn.ts, src/learnplan.ts, src/mic.ts)

- Bottom bar: Listen · Learn · Recite (big, highlighted) · Revise. Learn opens its own screen (the mushaf is hidden); the bar hides while a session runs.
- Portion: a surah + ayah range, or a mushaf page (the ayahs whose first word is on it). `planSessions` cuts it into sessions of one surah and at most `MAX_LINES` (6) mushaf lines (by the words' own page:line); one longer ayah is a session alone.
- Steps (`planSteps`): an ayah of at most 10 words is one step; ayahs of at most 4 words are joined while the step stays at most 8 words; a longer ayah is split ONLY after a word whose Uthmani text carries a waqf mark (U+06D6..U+06DC: ۖ ۗ ۘ ۙ ۚ ۛ ۜ), and a piece under 3 words joins its neighbour. Al-Mulk 67:1-3 = one session (4 lines): 67:1 | 67:2 w1-8 | w9-11 | 67:3 w1-5 | w6-12 | w13-18.
- Each step: Listen ×3 (the reciter plays only the step: from the first word's segment start to the last word's segment end, Quran.com timings; mic gated off) → Read along → First-letter hints → From memory. A level passes after 2 clean takes in a row. Clean = no Tilawa-`confirmed` mark on the take's own words (marks outside the target are ignored) AND the tracked place reached the target's last word. Slip: show the word (a marked word, or the first word not reached), replay the target, retry; 3 slips at one level → back one level (to Listen ×3 from Read). "I said it right" counts the take clean and removes its slips from the store; Skip / Back move between steps.
- Tasks (`planTasks`): each step; after a step that does not start its ayah, a chain from the ayah's word 1 through that step, hidden, 1 clean take (at an ayah's last step that chain IS the whole ayah, so there is no separate whole-ayah check); at the end the whole session hidden, 2 clean takes. Then the session is stored as a learned portion.
- Hands-free: one microphone stream for the whole session (`OpenMic`, opened inside the Start tap; AudioWorklet tap). Each take is a new `tilawa.startMemorization({surah, fromAyah, toAyah})` session fed with `session.pushAudio(samples, ctx.sampleRate)` only while the take is open (never while the reciter plays). A take ends when the place reached the last word ≥1.2 s ago and the input has been quiet 0.7 s (at most 4 s after reaching it), or after 2.5 s of quiet following speech, or a time cap; then `session.end()` decides open mistakes and the take is judged. Two silent takes in a row pause with a Continue button. Do not judge anything ourselves beyond "confirmed mark in range" and "place reached the end".
- Review (minimal; a Daily/FSRS mode will replace it): learned → due next day; a clean review moves through 1/3/7/14/30 days, any slip goes back to 1 day. The Learn start screen shows "Due today" grouped New (never reviewed) / Recent (learned in the last 7 days) / Old. Stats show portions learned, ayahs learned and the due count, never a score.
- Learn shows the disclaimer and "Not yet tested with children's voices."

## Slip store (src/slips.ts) — read by the coming Daily mode

localStorage key `qp.slips` = `{ v: 1, slips: SlipRecord[], portions: Record<string, Portion> }` (slips capped at 20000, oldest dropped).

- `SlipRecord`: `id` (`<take>:<tilawa checker id>`), `t` (ms epoch), `mode` (`learn` | `recite` | `revise`), `surah`, `ayah`, `word` (1-based within the ayah, Tilawa's count, ayah-end markers excluded), `kind` (`missed` | `different` | `extra` | `skipped` (skipped passage; located at its first word) | `hesitation` — reserved, Tilawa 2.1.0 does not report it, nothing writes it), `portion` (`"67:1-3"`: Learn session, or the Recite/Revise take's declared passage; `null` in Find my place), `step` (Learn target `"67:2:1-2:8"` = surah:ayah:word-ayah:word; `null` otherwise), `take` (one id per take), optional `expected` (Tilawa's expected token, its phoneme spelling, not Arabic text).
- Written only from Tilawa `confirmed` checker events: Learn writes a take's in-range confirmed marks when the take is not clean; Recite/Revise write the take's confirmed marks after Stop (mode `revise` when Revise was on).
- `Portion`: `id` (`"67:1-3"`), `surah`, `fromAyah`, `toAyah`, `learnedAt`, `lastLearnedAt` (ms epoch), `stage` (index into REVIEW_DAYS [1,3,7,14,30]), `due` (local date YYYY-MM-DD), `reviews` (`{t, clean}[]`).
- Stats never count slips.

## Pages and views

- Page N is built from Quran.com by_page N-1, N and N+1, keeping the words whose own `page_number` is N (src/quran.ts `loadPage`): by_page uses older boundaries (25 pages differ, e.g. 70:40). Translations by page merge N-1..N+1 the same way; `pageOfAyah` uses the word's page_number only. Never draw a page straight from by_page N.

- Mushaf page view (src/mushaf.ts): pages come from Quran.com `verses/by_page/{n}?mushaf=1` (code_v2, line_number, page_number) and are drawn with each page's QCF V2 font from Quran Foundation's font CDN (verses.quran.foundation/fonts/quran/hafs/v2/woff2/p{n}.woff2), ayah-end markers in Uthmanic Hafs, surah names in the surah-names font, empty lines filled with surah name / bismillah as Quran Foundation's page-layout docs describe. Never hand-write glyphs or layout. The page is laid out at a fixed size and scaled as a whole (no reflow); marks must not change layout (outline, box-shadow, background, absolutely placed labels only).
- Following works on a "run" of consecutive pages (src/main.ts); Tilawa positions map to the run's ayahs by surah and ayah; the page turns when the place moves to another page.
- Flowing view: the same run's words mirrored as large Uthmani text (`fflat[i]` is the flowing twin of `flat[i]`), so following, marks, Listen, Revise and resume drive both views. The view choice is saved (`qp.view`).
- Stats (src/stats.ts): localStorage only (`qp.stats`). Time with Recite/Listen on (Learn counts its reciter playback as Listen and its takes as Recite), ayahs/pages the place reached, surahs practised, Revise sessions, plus learned portions / ayahs / due count from the slip store. Never correctness, accuracy or scores.
- Phone-app shell: header (surah/ayah picker; Stats and Settings top right), bottom bar Listen, Learn, Recite/Stop (big), Revise (toggles memorization; does not start the mic); page turning by swipe, arrow keys, edge arrows; full screen only from its Settings switch. The service worker (public/sw.js) caches only this site's page and its /assets/ scripts, styles and images; never models, .wasm, audio, fonts or Quran.com data.

## Credits

Footer/Settings: Quran.com (text, layout, translations, audio timing), Quran Foundation (QCF V2 fonts), "Tilawa (tilawa.dev)" models CC BY 4.0, code MIT.
