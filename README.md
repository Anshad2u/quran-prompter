# Quran Prompter

Recite, and the page follows along. A full black screen with very large Arabic text: the word you are on lights up, the words you have recited turn a quieter colour, and the page glides so the current line stays in the middle. While it listens the controls fade away (tap the text to bring them back) and the screen stays awake.

Live: https://anshad2u.github.io/quran-prompter/

## Modes

- **Pick a passage**: choose a surah and a starting ayah, tap **Recite** and read aloud. Quran Lab's TajweedFormer SDK listens on your device; the app follows your place in that passage. When you pause it goes back to listening by itself; at the end of the surah it returns to the top and keeps listening.
- **Find my place**: tap **Recite** and start anywhere in the Quran. [Tilawa](https://tilawa.dev) listens on your device, finds the surah and ayah, and the page jumps there and follows word by word. Its model (about 25 to 68 MB) downloads only the first time you choose this mode.
- **▶ Listen**: a reciter from Quran.com (Mishari al-Afasy, al-Husary, Abdul Basit and others) plays the ayahs and the words light up with the audio, using Quran.com's word timings. The microphone is never on while audio plays.

Settings: text size, **Memorization** (words are blank placeholders and appear as your place reaches them; position only, no correctness marks), **English translation** under each ayah (Saheeh International or Abdel Haleem), transliteration, and the reciter. Your last surah and ayah and your settings are kept in this browser, and the page offers **Continue where you stopped** when you come back.

- Runs in the browser, with no account. Both listening engines run on your device; this app sends no audio to a server.
- It follows your place only. It does not mark mistakes or score a recitation. Automatic following can be wrong and doesn't replace a qualified teacher.
- Quran text, translations, transliteration, reciters and audio timings come from the public [Quran.com API](https://api-docs.quran.com/).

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
- [Quran.com API](https://api-docs.quran.com/) for text, translations and recitations.
