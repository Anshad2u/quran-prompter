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

## Pages and views

- Mushaf page view (src/mushaf.ts): pages come from Quran.com `verses/by_page/{n}?mushaf=1` (code_v2, line_number, page_number) and are drawn with each page's QCF V2 font from Quran Foundation's font CDN (verses.quran.foundation/fonts/quran/hafs/v2/woff2/p{n}.woff2), ayah-end markers in Uthmanic Hafs, surah names in the surah-names font, empty lines filled with surah name / bismillah as Quran Foundation's page-layout docs describe. Never hand-write glyphs or layout. The page is laid out at a fixed size and scaled as a whole (no reflow); marks must not change layout (outline, box-shadow, background, absolutely placed labels only).
- Following works on a "run" of consecutive pages (src/main.ts); Tilawa positions map to the run's ayahs by surah and ayah; the page turns when the place moves to another page.
- Flowing view: the same run's words mirrored as large Uthmani text (`fflat[i]` is the flowing twin of `flat[i]`), so following, marks, Listen, Revise and resume drive both views. The view choice is saved (`qp.view`).
- Stats (src/stats.ts): localStorage only (`qp.stats`). Time with Recite/Listen on, ayahs/pages the place reached, surahs practised, Revise sessions. Never correctness, accuracy or scores.
- Phone-app shell: header (surah/ayah picker; Stats and Settings top right), bottom bar Listen, Recite/Stop, Revise (toggles memorization; does not start the mic); page turning by swipe, arrow keys, edge arrows; full screen only from its Settings switch. The service worker (public/sw.js) caches only this site's page and its /assets/ scripts, styles and images; never models, .wasm, audio, fonts or Quran.com data.

## Credits

Footer/Settings: Quran.com (text, layout, translations, audio timing), Quran Foundation (QCF V2 fonts), "Tilawa (tilawa.dev)" models CC BY 4.0, code MIT.
