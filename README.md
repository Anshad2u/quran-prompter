# Quran Prompter

Recite, and the mushaf page follows along, gently marking words you may have missed or changed. Each page is drawn like the printed Madani mushaf: 15 lines, the King Fahd Complex QCF V2 glyphs with their waqf marks, ayah-end markers with the ayah number, surah headers and the bismillah in their places, fixed page proportions that scale down on small phones instead of reflowing. The word you are on lights up, the words you have recited turn a quieter colour, and the page turns by itself when you reach the next one. While it listens the controls fade away (tap the page to bring them back) and the screen stays awake.

Two views, chosen in Settings and remembered: **Page** (the 15-line mushaf page above) and **Flowing** (ayah by ayah in large text, with transliteration under each word and the translation under each ayah, a text-size slider, and the current line kept centred as you go).

Controls, kept minimal: the surah/ayah picker at the top left, **Stats** and **Settings** at the top right, and a bottom bar with **Daily** (with a small badge for the cards due), **Learn**, a big **Recite/Stop** in the centre, **Listen** and **Revise**. Turn pages by swiping (touch), with the ← → arrow keys, or the arrows beside the page (mouse).

Live: https://anshad2u.github.io/quran-prompter/

## Modes

Choose the mode in Settings ("When I tap Recite"); the line under the surah name says "Find my place" when that mode is on. Both modes listen with [Tilawa](https://tilawa.dev), on your device. Its model (about 25 MB on phones, 68 MB on computers) downloads once, the first time you tap Recite, with a progress bar.

- **Follow the passage I picked**: choose a surah and a starting ayah (or turn to a page, or tap a word), tap **Recite** and read aloud. The app follows your place across the pages to the end of the surah, then goes on with the next one.
- **Find my place**: tap **Recite** and start anywhere in the Quran. The page finds the surah and ayah, jumps there and follows word by word.
- **▶ Listen**: a reciter from Quran.com (Mishari al-Afasy, al-Husary, Abdul Basit and others) plays the ayahs and the words light up with the audio, using Quran.com's word timings. The microphone is never on while audio plays.
- **Revise** (bottom bar): one tap turns memorization on or off; it does not start the microphone. While it is on, words are placeholders and appear as your place reaches them; a word with a mistake mark shows so you can see the word that was meant.

## Learn

**Learn** memorizes a portion step by step, hands-free. Choose a surah and an ayah range, or a page; it is split into sessions of at most 6 mushaf lines. Short ayahs are one step, very short ones are joined, and long ayahs are split only at their waqf (pause) marks. The current step shows large, the rest of the session faded. Each step goes through four levels: **Listen** (the reciter plays only that step three times, the words light up, the microphone is off), **Read** along, **Hints** (first letters only) and **Memory**. Two clean takes in a row pass a level. On a slip the word is shown, the step plays again and you try again; after three slips the step goes back one level. **I said it right**, **Skip** and **Back** are always there. After each step the ayah so far is joined from memory, and at the end the whole session is recited from memory twice.

Finished portions come back in **Daily** (below). Every confirmed slip (from Learn, Recite and Revise) is kept in this browser and becomes a Daily card. Not yet tested with children's voices.

## Daily

**Daily** is a few minutes of recall cards a day, answered by reciting and scheduled with FSRS ([ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), MIT). Cards come from portions you finished in Learn and from the words marked while you recite (Learn, Recite and Revise); a slip at the same spot again updates the same card instead of adding another.

- **Link**: the reciter plays the last few words of the ayah before, and you carry on into the ayah (a forgotten ayah start, a missed ayah end, a skipped ayah). Each ayah transition inside a learned portion also becomes a link card, two new ones a day.
- **Cold start**: only the surah name and ayah number show (surah and page starts, the first ayah of a learned portion, and a skipped ayah's own card).
- **Gap**: the reciter plays up to just before the slipped word, and you say the next few words.
- **Twin** (mutashabihat): when you drifted into a similar passage elsewhere, both places are tested and then the words that differ are highlighted.

Grading listens to you: a confirmed mark on the answer, no answer or not reaching its end is **Again**; a slow start (over about 2.5 s after the cue) or using the hint is **Hard**; a normal start is **Good**; a quick (under 1 s) and fluent answer is **Easy**. After 3 s of quiet the first letter of the next word shows as a hint. After each card the right text shows with a one-tap **Again / Hard / Good / Easy** to change the grade. Then one **page-flow** card (a learned page from memory, in rotation) and a short summary (cards done, how many were remembered per surah, and how many are due tomorrow). A card that keeps slipping (8 lapses) is set aside with **Relearn in Learn**, which opens Learn on that ayah.

Settings: desired retention (90% by default), the daily limit (15 minutes or 30 reviews, whichever comes first) and new cards a day (10). Everything stays in this browser. Not yet tested with children's voices.

## Mistake marks

While you recite, Tilawa checks the words (not tajweed). Only mistakes it has confirmed are marked, gently, in both views: a missed word gets a soft coral outline and a small "missed" label, a different word a coral underline, an extra word a small dot between words, a skipped ayah a soft bar. A mark goes away if you correct yourself. After **Stop**, "Mistakes this take" lists the marks (tap one to go to the word), with **Clear marks**. No scores.

Mistake marks are automatic and can be wrong. They check words, not tajweed, and don't replace a qualified teacher.

## Stats and settings

**Stats** (chart button): portions and ayahs learned, Daily cards (due today and tomorrow, reviews in the last 7 days, cards set aside to relearn) as a learning aid, practice time today and over the last 7 days with a 7-day bar chart, the day streak (a day counts after a minute of Recite or Listen), ayahs and pages your place reached while reciting, surahs practised with the last date, total Listen time and Revise sessions. Kept only in this browser, with a Reset button. It never counts how well you recited.

Settings: the view, the Recite mode, **English translation** and **transliteration** (page view: the current ayah in a small panel under the page; flowing view: inline) (Saheeh International or Abdel Haleem), an optional **Full screen** switch (never turned on by itself), the reciter (also used for Learn and the Daily cues) and the Daily limits. Your last page, surah and ayah and your settings are kept in this browser, and the app opens where you stopped.

- Runs in the browser, with no account and no keys. Listening runs on your device; this app sends no audio to a server.
- Quran text, page layout, translations, transliteration, reciters and audio timings come from the public [Quran.com API](https://api-docs.quran.com/); the mushaf fonts from Quran Foundation's font CDN.

## Pages

Each page is built from the words' own page and line numbers (Quran.com's by_page lists use older page boundaries for 25 pages), so every ayah appears exactly once, on the page of the printed mushaf.

## Develop

```sh
npm install
npm run dev
```

## Credits

- [Tilawa (tilawa.dev)](https://tilawa.dev) (`@tilawa/core`, code MIT; models CC BY 4.0, trained on Tarteel's tlog, CC BY 4.0, and other open data listed in its NOTICE): listening, following and mistake marks.
- [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) (MIT, Open Spaced Repetition): Daily's review scheduling (FSRS).
- [Quran.com API](https://api-docs.quran.com/) for text, page and line layout, translations and recitations. Quran fonts provided by [Quran Foundation](https://quran.foundation/) (QCF V2 page fonts, Uthmanic Hafs, surah names), loaded from their documented font CDN.
