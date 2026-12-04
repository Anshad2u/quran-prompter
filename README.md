# Quran Prompter

Recite, and the page follows along. Pick a surah and a starting ayah, tap **Start**, and recite: the current word is highlighted and the page scrolls with you, ayah after ayah. Large Arabic text on a dark background, with optional English transliteration under each word.

Live: https://anshad2u.github.io/quran-prompter/

- Runs in the browser, with no account. The recitation model runs on your device through Quran Lab's TajweedFormer SDK; audio is not sent to a server by this app.
- It follows your place only. It does not mark mistakes or score a recitation. Automatic following can be wrong and doesn't replace a qualified teacher.
- Quran text and word-by-word transliteration come from the public [Quran.com API](https://api-docs.quran.com/).

## Develop

```sh
npm install
echo "VITE_QURANLAB_KEY=<development web key>" > .env.development.local   # git-ignored
npm run dev
```

The production build reads `VITE_QURANLAB_KEY` from `.env.production.local` locally, or from the repository's Actions secret `VITE_QURANLAB_KEY` in the GitHub Pages workflow.

Built with [Quran Lab's TajweedFormer SDK](https://sdk.quranlab.ai) (NPL-1.3). The SDK hears the recitation and reports what it heard; Quran Prompter uses that only to follow the reader's place.
