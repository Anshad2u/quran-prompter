# Quran Prompter

Recite, and the mushaf page follows along. Each page is drawn like the printed Madani mushaf: 15 lines, the King Fahd Complex QCF V2 glyphs with their waqf marks, ayah-end markers with the ayah number, surah headers and the bismillah in their places, fixed page proportions that scale down on small phones instead of reflowing. The word you are on lights up, the words you have recited turn a quieter colour, and the page turns by itself when you reach the next one. While it listens the controls fade away (tap the page to bring them back) and the screen stays awake.

Two views, chosen in Settings and remembered: **Page** (the 15-line mushaf page above) and **Flowing** (ayah by ayah in large text, with transliteration under each word and the translation under each ayah, a text-size slider, and the current line kept centred as you go).

Controls, kept minimal: the surah/ayah picker at the top left, **Stats** and **Settings** at the top right, and a bottom bar with **Listen**, a big **Recite/Stop**, and **Revise**. Turn pages by swiping (touch), with the ← → arrow keys, or the arrows beside the page (mouse).

Live: https://anshad2u.github.io/quran-prompter/

## Modes

Choose the mode in Settings ("When I tap Recite"); the line under the surah name says "Find my place" when that mode is on.

- **Follow the passage I picked**: choose a surah and a starting ayah (or turn to a page, or tap a word), tap **Recite** and read aloud. Quran Lab's TajweedFormer SDK listens on your device; the app follows your place across the pages. When you pause it goes back to listening by itself.
- **Find my place**: tap **Recite** and start anywhere in the Quran. [Tilawa](https://tilawa.dev) listens on your device, finds the surah and ayah, and the page jumps there and follows word by word. Its model (about 25 to 68 MB) downloads only the first time you choose this mode.
- **▶ Listen**: a reciter from Quran.com (Mishari al-Afasy, al-Husary, Abdul Basit and others) plays the ayahs and the words light up with the audio, using Quran.com's word timings. The microphone is never on while audio plays.

- **Revise** (bottom bar): one tap turns memorization on or off; it does not start the microphone. While it is on, words are placeholders and appear as your place reaches them (position only, no correctness marks); tap Recite to begin.

**Stats** (chart button): practice time today and over the last 7 days with a 7-day bar chart, the day streak (a day counts after a minute of Recite or Listen), ayahs and pages your place reached while reciting, surahs practised with the last date, total Listen time and Revise sessions. Kept only in this browser, with a Reset button. It counts time and position only, never how well you recited.

Settings: the view, the Recite mode, **English translation** and **transliteration** (page view: the current ayah in a small panel under the page; flowing view: inline) (Saheeh International or Abdel Haleem), an optional **Full screen** switch (never turned on by itself), and the reciter. Your last page, surah and ayah and your settings are kept in this browser, and the app opens where you stopped.

- Runs in the browser, with no account. Both listening engines run on your device; this app sends no audio to a server.
- It follows your place only. It does not mark mistakes or score a recitation. Automatic following can be wrong and doesn't replace a qualified teacher.
- Quran text, page layout, translations, transliteration, reciters and audio timings come from the public [Quran.com API](https://api-docs.quran.com/); the mushaf fonts from Quran Foundation's font CDN.

## Develop

```sh
npm install
echo "VITE_QURANLAB_KEY=<development web key>" > .env.development.local   # git-ignored
npm run dev
```

The production build reads `VITE_QURANLAB_KEY` from `.env.production.local` locally, or from the repository's Actions secret `VITE_QURANLAB_KEY` in the GitHub Pages workflow. `?quranlab-sample` (dev server only) runs the SDK's sample clip and prints `client.diagnose()`; `?quranlab-sample=follow` plays it through the follow screen.

## Credits

- [Quran Lab's TajweedFormer SDK](https://sdk.quranlab.ai) (NPL-1.3), for Pick a passage. The SDK hears the recitation and reports what it heard; Quran Prompter uses that only to follow the reader's place.
- [Tilawa](https://github.com/yazinsai/tilawa) (`@tilawa/core`, MIT code; models CC BY 4.0, trained on Tarteel's tlog, CC BY 4.0, and other open data listed in its NOTICE), for Find my place. Only its position events are used.
- [Quran.com API](https://api-docs.quran.com/) for text, page and line layout, translations and recitations. Quran fonts provided by [Quran Foundation](https://quran.foundation/) (QCF V2 page fonts, Uthmanic Hafs, surah names), loaded from their documented font CDN.
