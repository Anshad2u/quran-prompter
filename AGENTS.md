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

- Bottom bar (the owner's order): Daily · Learn · Recite (big, highlighted, centre) · Listen · Revise. Daily carries a small badge with the number of cards today's Daily session would show. Learn and Daily open their own screens (the mushaf is hidden); the bar hides while a session runs.
- Portion: a surah + ayah range, or a mushaf page (the ayahs whose first word is on it). `planSessions` cuts it into sessions of one surah and at most `MAX_LINES` (6) mushaf lines (by the words' own page:line); one longer ayah is a session alone.
- Steps (`planSteps`): an ayah of at most 10 words is one step; ayahs of at most 4 words are joined while the step stays at most 8 words; a longer ayah is split ONLY after a word whose Uthmani text carries a waqf mark (U+06D6..U+06DC: ۖ ۗ ۘ ۙ ۚ ۛ ۜ), and a piece under 3 words joins its neighbour. Al-Mulk 67:1-3 = one session (4 lines): 67:1 | 67:2 w1-8 | w9-11 | 67:3 w1-5 | w6-12 | w13-18.
- Each step: Listen ×3 (the reciter plays only the step: from the first word's segment start to the last word's segment end, Quran.com timings; mic gated off) → Read along → First-letter hints → From memory. A level passes after 2 clean takes in a row. Clean = no Tilawa-`confirmed` mark on the take's own words (marks outside the target are ignored) AND the tracked place reached the target's last word. Slip: show the word (a marked word, or the first word not reached), replay the target, retry; 3 slips at one level → back one level (to Listen ×3 from Read). "I said it right" counts the take clean and removes its slips from the store; Skip / Back move between steps.
- Tasks (`planTasks`): each step; after a step that does not start its ayah, a chain from the ayah's word 1 through that step, hidden, 1 clean take (at an ayah's last step that chain IS the whole ayah, so there is no separate whole-ayah check); at the end the whole session hidden, 2 clean takes. Then the session is stored as a learned portion.
- Hands-free: one microphone stream for the whole session (`OpenMic`, opened inside the Start tap; AudioWorklet tap). The take-end constants are shared with Daily in src/takeend.ts. Each take is a new `tilawa.startMemorization({surah, fromAyah, toAyah})` session fed with `session.pushAudio(samples, ctx.sampleRate)` only while the take is open (never while the reciter plays). A take ends when the place reached the last word ≥1.2 s ago and the input has been quiet 0.7 s (at most 4 s after reaching it), or after 2.5 s of quiet following speech, or a time cap; then `session.end()` decides open mistakes and the take is judged. Two silent takes in a row pause with a Continue button. Do not judge anything ourselves beyond "confirmed mark in range" and "place reached the end".
- Review: since v1.7 a finished session becomes Daily cards (FSRS, below); the old 1/3/7/14/30 review is gone (its stored `stage`/`due`/`reviews` are read once to migrate). The Learn start screen points to Daily with the count due. `learn.showAt(surah, ayah)` opens Learn on one ayah (Daily's "Relearn in Learn").
- Learn shows the disclaimer and "Not yet tested with children's voices."

## Slip store (src/slips.ts) — read by Daily

localStorage key `qp.slips` = `{ v: 1, slips: SlipRecord[], portions: Record<string, Portion> }` (slips capped at 20000, oldest dropped).

- `SlipRecord`: `id` (`<take>:<tilawa checker id>`), `t` (ms epoch), `mode` (`learn` | `recite` | `revise` | `daily` (marks of Daily's page-flow card)), `surah`, `ayah`, `word` (1-based within the ayah, Tilawa's count, ayah-end markers excluded), `kind` (`missed` | `different` | `extra` | `skipped` (skipped passage; located at its first word) | `hesitation` — reserved, Tilawa 2.1.0 does not report it, nothing writes it), `portion` (`"67:1-3"`: Learn session, or the Recite/Revise take's declared passage; `null` in Find my place), `step` (Learn target `"67:2:1-2:8"` = surah:ayah:word-ayah:word; `null` otherwise), `take` (one id per take), optional `expected` (Tilawa's expected token, its phoneme spelling, not Arabic text).
- Written only from Tilawa `confirmed` checker events: Learn writes a take's in-range confirmed marks when the take is not clean; Recite/Revise write the take's confirmed marks after Stop (mode `revise` when Revise was on).
- `Portion`: `id` (`"67:1-3"`), `surah`, `fromAyah`, `toAyah`, `learnedAt`, `lastLearnedAt` (ms epoch), and the v1.6 review fields `stage`, `due` (local date), `reviews` (`{t, clean}[]`), now only read once by Daily's migration.
- `drifts` (optional array, still `v: 1`): `DriftRecord` `{ id, t, mode, from: WordRef, to: WordRef, source }` = the reader drifted from `from` (the last word tracked at the intended place) to `to` (a similar passage elsewhere). `source: 'relocated'` = Tilawa's own `PositionEvent.relocated` with different ayahs (a slot-differing parallel span read as the other copy); `source: 'jump'` = the locked place jumped to another surah or more than one ayah away after ≥2 words at the old place AND the two ayahs share a run of ≥3 words (or ≥60% of words in order) in Quran.com's text (`cards.similar`). Written by Recite/Revise (src/main.ts `noteDrift`) and Daily takes (relocated only).
- Stats never count slips.

## Daily mode (src/daily.ts, src/cards.ts)

FSRS recall cards answered by voice. Scheduling: ts-fsrs (npm `ts-fsrs` 6.x, MIT, https://github.com/open-spaced-repetition/ts-fsrs), `DefaultScheduler({ desiredRetention, enableFuzz: false, enableShortTerm: true, learningSteps: [], relearningSteps: [] })` (FSRS-7 default model). Read the ts-fsrs README before changing the call; v6 is async (`await DefaultScheduler()`), cards' `dueAt`/`lastReviewAt` are Dates (stored as ms).

### Card store: localStorage `qp.daily`

`{ v: 1, cards: Record<id, DCard>, seen: { t, ids[] }, portions: Record<portionId, lastLearnedAt>, pages: Record<page, PageFlow>, days: Record<YYYY-MM-DD, { n, r, sec }> }`
- `DCard`: `id`, `type` (`link` | `cold` | `gap` | `twin`), `surah`, `ayah`, `word`, `answer` (Span: `{surah, from: {ayah, word}, to: {ayah, word}}`, the words the reader says), `prompt` (Span the reciter plays, or null for cold start), `twin?` (`{a, b}`: each `{prompt, answer}`), `sources` (`portion:<id>` / `slip:<id>` / `drift:<id>`, last 20), `created`, `availableFrom` (local day; gradual introduction), `fsrs` (the ts-fsrs card, Dates as ms), `due` (ms; = max(FSRS dueAt, start of the next local day): Daily is once a day, so an Again comes back tomorrow), `reps`, `lapses` (Again grades + repeat slips), `leech` (ms flagged, or null), `log` (last 30 `{t, g, auto, lat, why}`; `auto` = the voice grade, `g` = the kept grade after any override).
- Card ids (one per spot; a repeat slip at the same spot updates the same card as a lapse: FSRS Again at the slip's time if it was reviewed before, else `lapses++`, never a duplicate): `link:S:A` (transition into ayah A), `cold:S:A`, `gap:S:A:W`, `twin:<s:a:w>|<s:a:w>` (sorted).
- `seen`: slips/drifts already turned into cards (by time, then id at the edge), so sync is idempotent. A card whose only sources were slips that were taken back ("I said it right") and that was never reviewed is removed on sync.
- Settings keys: `qp.dRet` (desired retention, 0.9), `qp.dMin` (minutes/day, 15), `qp.dMax` (reviews/day, 30), `qp.dNew` (new cards/day, 10).

### From slips and portions to cards (`cards.sync`)
- Learned portion: `cold` for its first ayah (available the day after learning) + a `link` for each transition inside it, two new ones a day after that. v1.6 portions with `reviews` are migrated: the reviews are replayed through FSRS on the cold card (clean → Good, slip → Again); with no reviews, the old `due` date is kept as `availableFrom`.
- Slip at word 1 of ayah A (forgotten start): `cold` at a surah or page start (page start = its first word on another QCF page than the previous ayah's last word), else `link:S:A`.
- `skipped` at word 1 (a skipped ayah): `link:S:A` and its own `cold:S:A`. Skipped from a later word: `gap`.
- Slip on one of the last 2 words of an ayah of ≥4 words (missed ayah end, not `extra`): `link:S:A+1` whose answer starts at the missed word and whose prompt is the words before it (a `gap` at the surah's last ayah).
- Any other slip: `gap:S:A:W` — prompt up to 6 words before W, answer W and 3 more (running into the next ayah when W is the ayah's last word).
- Drift: `twin` only when the two ayahs are similar (`cards.similar`); each side = the words before where they part (prompt) + the next words (answer); after grading the words not in the LCS of the two ayahs are highlighted. LIMIT: Tilawa reports where the reader went only through `relocated` (parallel spans) and the tracked place; a `wrong_word` alone carries no location of the other passage (its `observed` is phonemes), so no twin is made from it. A deliberate move to a passage that shares 3 words is indistinguishable from a drift.

### Session
- Queue (`cards.queue`): due reviews (oldest due first) + new cards available today (slip cards first, then portion cards in reading order) up to the new-per-day limit, interleaved round-robin across surahs, cut to the reviews-per-day room left. Leech cards are not shown. The badge and Daily's count are this queue's length. The session also stops drawing cards when today's Daily minutes reach the limit.
- Each card: the cue (Quran.com segments of the Listen reciter, only the prompt words; mic gated off), then at once a take: a new `tilawa.startMemorization({surah, fromAyah: answer.from.ayah, toAyah: answer.to.ayah})` fed from the one open mic stream; it ends like Learn's takes (src/takeend.ts). Twin = two takes (grade = the weaker). Then one page-flow card: the learned ayahs of the learned page done longest ago, recited hidden, graded the same way, kept in `pages` (not FSRS); its confirmed marks go to the slip store as mode `daily`. Then the summary (cards done, remembered per surah = graded Hard/Good/Easy, due tomorrow).

### Grading from voice (src/daily.ts `grade`) — do not add other judgments
- Latency is on Tilawa's session clock (0 = end of the cue = take open): the onset of the stretch of speech (input above -45 dBFS, gaps < 250 ms) in which the first answer word was tracked (first `locked` position whose `observed[0].word` is in the answer). The tracked event's own `timeMs` is also recorded (`trackMs`); it lags speech by the tracker's evidence window, so it is not used for the thresholds.
- Again: a Tilawa-`confirmed` mark on an answer word; or nothing heard by 5 s; or no answer word tracked by 5 s (speech that began < 2.5 s earlier gets until 8 s); or the place did not reach the answer's last word.
- Hard: right, but latency > 2.5 s, or the hint was shown. Good: right otherwise. Easy: right, latency < 1 s and fluent (no gap over 3 s between tracked advances).
- Hint: after 3 s of quiet (from the cue's end or the last speech) the next unrecited answer word shows its first letter.
- After grading the answer is shown with Again/Hard/Good/Easy (the voice grade preselected; Next after 6 s keeps it; a tap overrides). Both the voice grade and the kept grade are logged.
- Leech: `lapses` ≥ 8 → set aside ("Relearn in Learn" list on Daily's home; the button opens Learn on that ayah). Learning a portion containing the ayah again (newer `lastLearnedAt`) lifts the flag and resets lapses.
- Daily shows the disclaimer and "Not yet tested with children's voices." Stats show Daily as a learning aid (cards, due today/tomorrow, reviews in 7 days, set aside), never a score.

## Pages and views

- Page N is built from Quran.com by_page N-1, N and N+1, keeping the words whose own `page_number` is N (src/quran.ts `loadPage`): by_page uses older boundaries (25 pages differ, e.g. 70:40). Translations by page merge N-1..N+1 the same way; `pageOfAyah` uses the word's page_number only. Never draw a page straight from by_page N.

- Mushaf page view (src/mushaf.ts): pages come from Quran.com `verses/by_page/{n}?mushaf=1` (code_v2, line_number, page_number) and are drawn with each page's QCF V2 font from Quran Foundation's font CDN (verses.quran.foundation/fonts/quran/hafs/v2/woff2/p{n}.woff2), ayah-end markers in Uthmanic Hafs, surah names in the surah-names font, empty lines filled with surah name / bismillah as Quran Foundation's page-layout docs describe. Never hand-write glyphs or layout. The page is laid out at a fixed size and scaled as a whole (no reflow); marks must not change layout (outline, box-shadow, background, absolutely placed labels only).
- Following works on a "run" of consecutive pages (src/main.ts); Tilawa positions map to the run's ayahs by surah and ayah; the page turns when the place moves to another page.
- Flowing view: the same run's words mirrored as large Uthmani text (`fflat[i]` is the flowing twin of `flat[i]`), so following, marks, Listen, Revise and resume drive both views. The view choice is saved (`qp.view`).
- Stats (src/stats.ts): localStorage only (`qp.stats`). Time with Recite/Listen on (Learn and Daily count their reciter playback as Listen and their takes as Recite), ayahs/pages the place reached, surahs practised, Revise sessions, learned portions / ayahs from the slip store, and a Daily section (src/cards.ts `summary`). Never correctness, accuracy or scores.
- Phone-app shell: header (surah/ayah picker; Stats and Settings top right), bottom bar Daily, Learn, Recite/Stop (big), Listen, Revise (toggles memorization; does not start the mic); page turning by swipe, arrow keys, edge arrows; full screen only from its Settings switch. The service worker (public/sw.js) caches only this site's page and its /assets/ scripts, styles and images; never models, .wasm, audio, fonts or Quran.com data.

## Credits

Footer/Settings: Quran.com (text, layout, translations, audio timing), Quran Foundation (QCF V2 fonts), "Tilawa (tilawa.dev)" models CC BY 4.0, code MIT, ts-fsrs (FSRS scheduling) MIT.
