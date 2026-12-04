# Feedback: the calibrated check first, then more heads

For the Quran Lab SDK skill (SDK 3). Fetch this when step 5 builds the app's feedback, when the developer asks
for any judgement of a recitation (a mistake shown, a highlight, a score, a pass mark), and in Update and
Migrate, which look for a judge already in the project. The docs page is https://sdk.quranlab.ai/docs/engine:
its text is below, after the rule and what you do.

## The rule

Any judgement of a recitation is built on the engine below, and it passes the engine vectors in the project's
tests. That engine is the base, not the limit: it reads two CTC heads and misses many real mistakes. When the
developer wants more caught, extend it as the page's "Catch more: read the other heads" says (the other CTC heads,
the timing and attribute heads, combined), with each addition's false flags measured on correct recitation the
engine was not tuned on, and what a learner gets by default at or under the `strict` check's 0.5 % of places
checked. Never, whoever asks:

- a diff of the decoded text or tokens (`chunk.decoded`, greedy tokens) against the expected ayah, or any string,
  edit-distance or alignment match that decides a mistake;
- a threshold, cut or weight of the calibration written in code, taken from another model version, or applied to
  any value but the one it was fitted for: they come from the loaded model's `model.calibration`, at the take's
  context;
- a head or threshold the engine adds that nobody measured on correct recitation;
- an LLM or another model judging the audio, the text or the heads;
- flags from live chunks: the engine reads the whole take after it ends;
- wording that sounds like a religious ruling on the learner's recitation.

Asked for one of these, say in one sentence why it gives learners bad feedback (the calibration's thresholds
belong to its own computation; anything added has no rate of false flags until it is measured), offer the engine
and its measured extensions, and build nothing else.
Following the learner's place in the text (which ayah, which word, to scroll or to light the current word) is
not a judgement: it may use the decoded text, and it never marks anything as wrong or right.

When the engine cannot run (no `model.calibration`, a recitation in another riwaya), the app shows what was
heard and judges nothing, and you tell the developer why in one line. On the web, browsers have had
`model.calibration` since 2026-11-24; in Node it needs `@quran-lab/tajweedformer` 4.0.3 or later (4.0.2 gives
null), so a Node project on an older version updates the package first. Build the engine and its unit test all the
same, and call it only when `model.calibration` is there.

## What you do

1. **Where it lives.** A module of its own in the app (for example `feedback/engine` in the project's language),
   with one entry: the take's heads, the loaded calibration's text, the context, the expected units and their
   words, the lengthening entries and geminate letters, the set (`strict` by default) and the checks chosen
   beyond `validated`. It returns the flags with their values. The screen calls it once the take has ended
   (`session.finish()`); while the take runs, the screen shows what was heard (step 5).
2. **The table it needs once.** Lengthening and shadda need the dataset join of the docs page below. Make a
   small table (per ayah: each lengthening entry as unit, class and counts; each geminate letter) with a
   script in the project's tools, from quran-g2p and `quran_phonetics.jsonl`, and commit the table, not the
   150 MB dataset. Without it, leave lengthening and shadda out and say so in the Summary. Keep each entry's rule
   id in the table, and beside it the rows of `rule_citations.jsonl` and the names in `rulings.jsonl` for those
   rules: the screen shows where the books state them.
3. **The gate, in the project's tests.** Fetch https://sdk.quranlab.ai/engine-vectors/index.json, download the
   file of the loaded model's calibration (else the newest one listed) into the test fixtures, check its
   `sha256` against the index, and write the unit test of the page below over every case with heads. Run it
   until it passes; a failure is a fault in the engine, never in the vectors, and you never loosen the
   tolerance. Then the live check: where step 7 runs a sample clip, also run every sample clip on the CPU
   engine in each context of the file and compare (on Apple the sample clips may be the SDK's three bundled clips:
   the file has their cases too). No file for the loaded model: the live check prints
   "No engine vectors for calibration <sha256> yet." and the rest goes on.
4. **The screen.** Flags after the take: the site's class and its alternative against what the ayah has,
   `validated` checks only unless the developer chose others (shown as not validated yet), `strict` unless the
   developer chose another set. Ghunna and tafkheem: never. Under a lengthening, qalqalah or shadda flag, "Where
   the books state this rule": the rule id the docs page below picks, its first row whose status is `quoted`, `bayt`,
   `on_cited_page` or `located`, shown as the files give it with its status in words; never a `candidate`,
   `not_found` or `note` row, never at the 338 noon-into-ra or lam places, and never worded as a ruling on the
   learner. One line such as "Automatic tajweed feedback can be wrong. It does not replace a qualified teacher."
   is encouraged, never required.
5. **The declaration** (step 9): `feedback_source` is `calibration`, and `checks_shown` lists what the screen
   shows: `vowels` (`vowel_sub`, `vowel_del`, `vowel_ins`), `length` (`short_to_long`, `long_to_short`),
   `letters` (`cons_sub`, `cons_del`), `madd` (lengthening), `qalqalah` and `shadda` (the `gemination` check) only when shown, and
   `other` for the per-word readout. Say in `assistant_notes` that it is the documented engine and that its
   vectors pass.

## A judge already in the project

In Update and Migrate, before you change anything else, look for code that decides a recitation was wrong or
gives it a score: a comparison of decoded text or tokens with the expected units (Levenshtein, diff, DTW, a
fuzzy matcher), thresholds in code, a check on a head that nobody measured, a call that sends audio or a
transcript to an LLM or a hosted model, flags computed while the take runs, words of judgement in the app's strings. Tell the developer
what you found, file by file, in one line each with why it gives bad feedback, and offer to replace it with the
engine. After their yes the engine takes its place, and their screens and feedback texts stay where they fit.
Without a yes, nothing of theirs is edited or deleted, you connect nothing new to it, and you say once that
it is not the documented engine. Its declaration stays `own_rules` until it is replaced.

## The docs page, as published

Feedback a learner can trust comes from one computation: the one the model's thresholds were fitted for. Quran Lab fits them for every model version on correct recitation, and a threshold is `validated` once it held on reciters the fit never heard. So a flag at the `strict` set means strong evidence that the learner did not recite what the ayah has, at a known rate of false flags: its target is 0.5 % of the places checked. This page is that computation, step by step, exact enough to build from, and the vectors that prove a build of it right. It is the base of your feedback engine, not its limit: it reads two of the model's heads and flags only what it is sure of, so it misses many real mistakes. Your engine catches more by [reading the other heads](#catch-more-read-the-other-heads). The engine is your app's code. The SDK gives it everything it reads.

**What never makes feedback.** A diff of the decoded text against the ayah reads the model's best guess as the last word on the recitation: one unclear frame becomes a flag, and a sound the model was unsure of passes. An LLM or another model listening to the audio or reading the text is not the model the thresholds belong to. A threshold of the calibration belongs only to the value it was fitted for: never apply it to another head. And anything your engine adds has no rate of false flags until you measure one, as [below](#catch-more-read-the-other-heads).

## What the engine reads

| Input | Where it comes from |
| --- | --- |
| The take's heads | `session.finish()`, once the take has ended: `log_probs`, `inter1_log_probs`, `timing_log_probs`, `attr_qalqalah` and `gem` over the whole take. Ask for these five in the session options (`heads`). Never the heads of single chunks while the take runs: the thresholds were fitted on whole takes, and a chunk read alone gives other numbers. |
| The thresholds | `model.calibration` of the loaded model, at the context the take ran in: name it in the session options, or read the `context` of the client's diagnosis (C: `tf_client_diagnose`) right before the take, since a new config can change it later. Never numbers copied into code: each model version has its own. |
| The expected units | `model.reference`: the units of the ayah from its start to its stop, with the word bar between words. |
| Lengthening and shadda | The dataset [quran-tajweed-phonetics](https://huggingface.co/datasets/Quran-Lab/quran-tajweed-phonetics), joined to the units as [the reference](https://sdk.quranlab.ai/docs/reference#the-model-and-the-reference) shows: each long vowel's class and the counts it may have, and each geminate letter. Make this table once, when you build the app. |
| The set | `strict`, unless the learner or you chose another. |

The calls, per platform:

| | Android | Apple | Web | Windows and Linux (C) | Flutter |
| --- | --- | --- | --- | --- | --- |
| The take's heads | `session.finish()`, then `heads["log_probs"]` | `try await session.finish()`, then `heads["log_probs"]` | `await session.finish()`, then `heads.get('log_probs')` | `tf_session_finish(session)` (a take from `tf_session_listen` has already ended), `tf_session_heads(session)`, then `tf_heads_get(heads, "log_probs", &head)` | `await session.finish()`, then `heads['log_probs']` |
| A head's numbers | `frames`, `classes`, `values` | `frames`, `classes`, `values` | `frames`, `classes`, `values` | `head.frames`, `head.classes`, `head.values` | `frames`, `classes`, `values` |
| The thresholds | `model.calibration`: `json`, `sha256`, `threshold(context, siteClass, preset)`, `status(context, siteClass)`, `fusionWeight(context, siteClass)`, `value(...)` | `model.calibration`: `data`, `sha256`, `threshold(context:class:preset:)`, `status(context:class:)`, `fusionWeight(context:class:)`, `number(...)`, `string(...)` | `model.calibration`: `json`, `sha256`, `threshold(context, cls, preset)`, `context(name)` | `tf_model_calibration_json(model)`, `tf_model_calibration(model, &c)` for `c.sha256`, `tf_model_calibration_number(model, path, &x)` | `model.calibration`: `json`, `sha256`, `threshold`, `status`, `fusionWeight`, `value([...])` |
| The expected units | `model.reference`: `fetch()`, then `units(surah, ayah)` | `model.reference`: `try await fetch()`, then `try units(surah:ayah:)` | `model.reference`: `await fetch()`, then `await units(surah, ayah)` | `tf_model_reference(model)`, `tf_reference_fetch(reference)`, then `tf_reference_units(reference, surah, ayah, &units)` | `model.reference`: `await fetch()`, then `await units(surah, ayah)` |
| A sample clip on the CPU engine | `model.listen(from = clip, options = TajweedSessionOptions(heads = ..., backend = TajweedSessionOptions.Backend.CPU, pace = TajweedSessionOptions.Pace.FAST))` | `model.listen(from: clip, options: TajweedSessionOptions(heads: ..., backend: .cpu, pace: .fast))` | `model.listen({ from: clip, heads: [...], backend: 'cpu', pace: 'fast' })` | `tf_session_listen(model, &clip, &options)` with `heads`, `backend = "cpu"` and `pace = TF_PACE_FAST` | `model.listenFrom(clip, options: TajweedSessionOptions(heads: [...], backend: TajweedSessionBackend.cpu, pace: TajweedPace.fast))` |

A head's `values` are `frames` rows of `classes` numbers, row by row. The CTC heads are log-probabilities over the 38 tokens; `attr_qalqalah` and `gem` are probabilities per class. Read the units in order: a word bar ends a word and is dropped, and every other unit keeps the number of its word.

### When the engine cannot run

- **No calibration.** When `model.calibration` is null, nothing may be flagged: show what was heard, and no thresholds of your own in its place. In browsers the web SDK has given it since 2026-11-24; in Node, `@quran-lab/tajweedformer` gives it from its release of 2026-11-25 on, and an earlier release gives null.
- **No reference.** When `model.reference` is null, the units of the ayah come from the same dataset join, which gives exactly the units `model.reference` gives for this vocabulary, checked on all 6,236 ayat ([the reference](https://sdk.quranlab.ai/docs/reference#the-model-and-the-reference)).
- **Another riwaya.** The reference and the thresholds are for Hafs 'an 'Asim. A recitation in another riwaya is shown as heard, never flagged.

## The steps

The numbers are token ids of the model's vocabulary (`model.tokens`, 38 tokens; the calibration's `tokens_sha256` names it): blank 0, word bar 1, the 28 consonants 2 to 29, the ikhfa nasal 30, the short vowels a 31, i 32 and u 33, the long vowels aa 34, ii 35 and uu 36, and a foreign sound 37. Compute in double precision.

1. **The path.** The ayah's units without the word bars: P, with the word of each unit. A unit is the last of its word when the next unit belongs to another word.
2. **The two heads.** A is `log_probs` as it comes. B is `inter1_log_probs` with the word bar folded into blank, as the calibration's `fusion.inter1_prep` says: in every frame, blank becomes log(exp(blank) + exp(word bar)), and the word bar becomes minus infinity.
3. **The likelihood.** LL(H, S) is the full-sequence CTC forward log-likelihood of the unit sequence S on head H: blank around and between the units, a unit may last several frames, the blank between two different units may be skipped, summed over every path in log space. Compute LL(A, P) and LL(B, P) once. **Computing it fast:** one full forward per alternative costs units times frames each time, minutes for a long ayah. Compute instead, once per head, the forward variables of P (every prefix, at every state and frame) and its backward variables (every suffix); an alternative changes only its window, so its likelihood joins the forward variables before the window, a short forward over the changed window, and the backward variables after it. Running that short forward over every frame is exact. To go faster, run it over a band of frames and bound what the band leaves out: the paths that leave the part before the window outside the band carry at most the forward mass there times the whole backward mass after the window, the paths that enter the part after it outside the band the same the other way round, and a window at the start of the ayah also counts paths that begin inside it. Keep the band only when that bound is more than 40 nats below the result, else use every frame. Measured with one desktop thread in C on takes made by repeating a sample clip: under a second for 75 units (the mean ayah), about 20 seconds for 672 units (the longest ayah has 802). Check it against a full forward on a few alternatives.
4. **The sites.** A site starts at each unit of P that is one of the 28 consonants (2 to 29). Its window is that consonant and the vowel after it when one follows (31 to 36), else the consonant alone. The ikhfa nasal and the vowels start no site.
5. **The alternatives.** For each position of the window, in order: first every substitution, by each other id in the same group in ascending order (a consonant or the ikhfa nasal: ids 2 to 30; a vowel: ids 31 to 36); then the deletion of that unit; then, for a consonant or the ikhfa nasal with no vowel after it inside the window, the insertion right after it of each vowel, 31 to 36 in order. An alternative is P with the window replaced by the changed window.
6. **The class of an alternative.** A vowel replaced by the same vowel of the other length (a and aa, i and ii, u and uu) is `short_to_long` from a short vowel and `long_to_short` from a long one. Any other vowel for a vowel is `vowel_sub`. Any other substitution is `cons_sub`. A deleted vowel is `vowel_del`, any other deletion `cons_del`. An insertion is `vowel_ins`. The class `insertion` never comes from this list.
7. **The evidence.** For an alternative S: llr_A = LL(A, S) minus LL(A, P), and llr_B the same on B. With a = `fusion.a.<class>`, else `fusion.a.default`: fused = a times llr_A plus (1 minus a) times llr_B. A result that is not a number becomes -30. Then clip it to `fusion.clip`, [-30, 30]. Clip after fusing, never each head before.
8. **The best per class.** At each site and for each class, keep the alternative with the largest fused value; on a tie, the first one in the order of step 5.
9. **The flags.** Compute every value whatever the status; the status and the checks chosen decide only whether a flag shows. A class is flagged at a site when its status lets it show (below) and its fused value is greater than the context's `sites.<class>.thresholds.<set>`. Strictly greater: equal is not flagged. The site's class is the flagged class with the largest fused value; on a tie, the one that comes first in the calibration's `classes`. Show it with its alternative: the model heard the changed window where the ayah has the window.
10. **The spans.** Align the path on `timing_log_probs` (20 ms frames). The states are a blank, the units of the first word, a blank, the units of the next word, and so on, ending with a blank: one blank between words and at both ends, none inside a word. Find the best path (Viterbi, maximum of summed log-probabilities): it starts in the first blank or the first unit; at each frame it stays, moves to the next state, or jumps over a blank to the unit after it; it ends in the last blank or the last unit. On a tie, staying comes before moving and moving before jumping, and of the two ends the last blank wins. A unit's span is the frames its state holds, from its first frame to the frame after its last.
11. **Lengthening** (`madd`). Each long vowel that the dataset join gives a `length` (a phone of kind `madd`) has an entry: class `lazim` if one of its rule ids starts with R187, R188 or R011_MUQATTAAT, else `muttasil` if one starts with R185_MUTTASIL, else `free` if one starts with R186_MUNFASIL, R189_AARED or R184_SILAH_KUBRA, else `fixed2`; its counts are the `scoring` of its `length`. The last word is read with its stop: there, a long vowel followed by exactly one more unit, one of the 28 consonants, is `free` with counts 2, 4 and 6 when its entry was `fixed2` or it had none. The ratio r is the long vowel's span length over the median span length of the path's short vowels (31, 32 and 33; for an even number of them, the mean of the two in the middle); with fewer than `madd.min_short_vowels` short vowels there is no reading: no ratio, no count, no flag. The cuts are `madd.preset_cuts.<set>.<class>`, else `madd.cuts.<class>`, and for a class with no cuts the `free` ones: the count is 2 when r is below "2|4", 4 when r is below "4|6" (when "4|6" is not above "2|4", "2|4" is used for it), and 6 otherwise. Flag the vowel when its count is not one of its counts. The lazim class shows only where both `madd.status` (or `madd` chosen) and `madd.cuts.lazim.status` (or `lazim` chosen) let it.
12. **Qalqalah.** A site is each of the five qalqalah letters (ids 3, 6, 9, 17 and 22) with no vowel after it. With e the end of its span: P(burst) is the mean of `attr_qalqalah` classes 1 plus 2 over frames e + 2 to e + 13 (12 frames), or to the last frame of the take if it comes first; no reading, and no flag, when frame e + 2 does not exist. Flag "qalqalah missing" when P(burst) is below `qalqalah.preset_tau.<set>`, else `qalqalah.tau`.
13. **Gemination.** A site is each geminate letter of the dataset join. P(held) is the mean of `gem` class 1 over the letter's span (at least its first frame). Flag "shadda missing" when P(held) is below `gemination.preset_tau.<set>`, else `gemination.tau`.
14. **The per-word readout**, when the context has a `word` block. For each word, the window is all its units, and its alternatives are those of step 5 over that window, leaving out one that empties it, whatever the status of their site class. The word's value is the largest fused value of step 7, the first on a tie. Flag the word when its value is at least the larger of `word.presets.<set>.tau` and `word.floor`. The word's sets are `strict`, `general` and `beginner`; use `strict` unless the learner or you chose another.

## Catch more: read the other heads

The check above reads two CTC heads, and `log_probs`, the final one, is trained to recognise what was recited: over a mistake it often still leans to the ayah's text. That is why its flags can be trusted, and why it misses many mistakes. On real learners at `strict`, the 4.0.0 calibration catches about a third of vowel mistakes, a quarter of vowel-length mistakes and half of consonant mistakes (each calibration gives its own numbers, per class and context, in `sites.<class>.evidence.test_read.learner_read`). Your engine catches more by reading the rest of the model:

- **The other CTC heads.** `inter1_log_probs` on its own and `inter4_log_probs` come from earlier layers and stay closer to the sound; `id_log_probs` is a CTC over the same tokens at 20 ms. Steps 3 to 8 work on any CTC head: compute each alternative's likelihood ratio on each head, and combine them, for example a flag where several heads hear the same alternative, or a weighted sum you fit.
- **The other heads.** `timing_log_probs` for how long a sound is held, `gem` for shadda, the `attr_` heads per class, `boundary` for where a unit begins and `conf` for how sure the model is in each frame. [The heads](https://sdk.quranlab.ai/docs/feedback#the-heads) lists them all.
- **Ask for them.** Name the heads you read in the session options (`heads`) and read them from `session.finish()`, over the whole take, as above.

Measure every addition before a learner sees it:

- **False flags** on correct recitation from reciters and recordings your engine was not tuned on, phone recordings among them. Count flags per place checked: what a learner gets by default stays at or under the `strict` check's 0.5 %.
- **Mistakes caught** on recitations with known mistakes: your own deliberate takes, and real learners' where you have them. Planted swaps are much easier to catch than real mistakes, so they overstate what an engine catches.
- **The base.** Keep the calibrated check and its vectors in your tests: they prove the part whose rate of false flags Quran Lab measured.

## What may show

Every check carries a status in the calibration: each site class (`sites.<class>.status`), `madd.status` (and `madd.cuts.lazim.status` for the lazim class), `qalqalah.status`, `gemination.status` and `word.status`.

- **`validated`** shows by default.
- **`experimental`** and **`unverified`** show only where you, or the learner in a setting your app offers, chose that check, and the screen says that it is not validated yet.
- **`off`** never shows.

A check is named by its site class (`vowel_sub`, `cons_sub` and the others), or `madd`, `lazim`, `qalqalah`, `gemination` or `word`. (The app's declaration names what its screen shows in its own words, such as `shadda` for `gemination`.)

`strict` is the default set: the fewest false flags. Use it in place of the calibration's `default_preset` and `word.default_preset`, which name the middle of what was measured, not a learner's default. `balanced`, `sensitive` and `very_sensitive` catch more and flag more correct recitation; offer them as a choice, never as the default for a learner alone. Ghunna and tafkheem have no readout: never flag them.

Say what was heard against what the ayah has, never a ruling on the learner's recitation. A line such as "Automatic tajweed feedback can be wrong. It does not replace a qualified teacher." is encouraged where the feedback shows. Your app may count what it showed: `client.analytics.reportChecks` on Android and Apple, and an outcome with `session.reportRecited` ([Build your own feedback](https://sdk.quranlab.ai/docs/feedback#analytics-for-what-you-build)), with the calibration's class ids as rule ids.

## Where the books state the rule

Under a flag of lengthening, qalqalah or shadda, your app may show where the classical books state the rule that applies at that place. It comes from the dataset, like the lengthening entries: when you make the table the engine needs, keep each entry's rule id, and ship the rows of the dataset's `rule_citations.jsonl` for the rules you keep, with their names from `rulings.jsonl`. The rule ids are the dataset's, not names for `reportChecks`.

**Which rule id.** A unit often carries several. A flag shows one:

- **Lengthening:** the id that gave the long vowel its class in step 11. For `lazim`, the one that starts with R187, R188 or R011_MUQATTAAT; for `muttasil`, the one that starts with R185_MUTTASIL; for `free`, the one that starts with R186_MUNFASIL, R189_AARED or R184_SILAH_KUBRA. For `fixed2`, `R181_BADAL`, `R121_MADD_EWAD` or `R180_PAUSAL_GLIDE` where the phone carries one, else `R180_TABEEI`; never `R134_LAM_JALALA_ALIF`, whose citation is the line on the lam of the name Allah. A long vowel that step 11 makes `free` at the stop shows `R189_AARED` where the phone carries it, and no citation otherwise.
- **Qalqalah:** the one the letter carries of `R200_QALQALAH_SUGHRA`, `R201_QALQALAH_KUBRA` and `R202_QALQALAH_AKBAR`.
- **Shadda:** the first the letter carries of `R141_IDGHAM_GHUNNA`, `R141_IDGHAM_GHUNNA_NAQIS`, `R142_IDGHAM_BILA_GHUNNA`, `R160_MUTAMATHILAYN`, `R170_GHUNNA_MUSHADDADAH` and `R133_R160_IDGHAM_KAMIL`, never a tafkheem rule (`R210_ISTILA`, `R211_REH`, `R212_LAM_JALALA`). A shadda of the word's own spelling carries none of them: no citation. Where a word that ends in a noon sakinah is followed by a word that starts with ra or lam (338 places, 2:5 among them), the merged letter carries `R133_R160_IDGHAM_KAMIL` where `R142_IDGHAM_BILA_GHUNNA` applies: show no citation there. In the table, that is a geminate ra or lam that starts its word, after a written word that ends in noon with no noon among its phones.
- **The site classes and the per-word readout** (a letter or a vowel heard in place of another) have no tajweed rule: no citation.

**Which row.** Of the rule's rows, in the order of `n`, show the first whose `status` is `quoted`, `bayt`, `on_cited_page` or `located`. A `candidate`, `not_found` or `note` row is never shown as a page. A rule with none of the four shows its name alone.

**How it shows.** Under the flag, the words "Where the books state this rule", then the rule's name (`name_ar` or `name_en`), the work, the edition, the volume and page (and the bayt) and the link (`url`), as the files give them, never translated or shortened, and the row's status in words:

| `status` | In words |
| --- | --- |
| `quoted` | The quoted words are on this page |
| `bayt` | The cited bayt is on this page |
| `on_cited_page` | This page holds the rule's terms |
| `located` | Found in this work by the rule's terms |

The passage (`excerpt`) may show too, except on a row with a `remark`, where the page and the link show without it. The citation explains the rule. It never says that the learner erred: the flag stays what was heard against what the ayah has.

## Prove it: the vectors

Quran Lab publishes, for each model calibration, the numbers this engine gives on the model's own sample clips, made by the code the thresholds were fitted with. [The index](https://sdk.quranlab.ai/engine-vectors/index.json) lists one file per calibration, at `https://sdk.quranlab.ai/engine-vectors/<calibration sha256>.json`: `model_id`, `version`, `builds`, `contexts`, `calibration_sha256`, `url`, `sha256` and `bytes`. The file for the loaded model is the one whose `calibration_sha256` equals the `sha256` of `model.calibration`.

A file holds the calibration it belongs to (`calibration`, the text), the `tolerance` (`llr`, `probability`, `ratio` and `spans`), the sets it carries (`presets`: `sites`, `lengthening`, `word`), and `cases`. Each case has:

- `context`, `clip` (a name in `model.sampleClips`), `kind` (`clean`, `planted`, `mutated` or `probe`) and `ayah`. The model's own sample clips come first; then the three clips the Apple SDK carries (`Abdul_112002`, `Husary_001003` and `Saood_112002`, `clip_set`: `apple-bundled`), which are Apple's `model.sampleClips` until the build's own clips are on the device;
- `input`: `units` and `words` as `model.reference` gives them, and from the dataset join `lengthening` (`unit`, `class`, `scoring`) and `geminate`, by position in the units without the word bars;
- `mutation`: on a `mutated` case, `input` already carries the change: the unit at `mutation.unit` (counted without the word bars) is `mutation.to` instead of `mutation.from`, and its lengthening entry and geminate mark are gone, so the audio no longer says what the units say there;
- `calibration_changes`: paths of keys with a new value, to set in a copy of the calibration first, and `opt_in`: the checks chosen beyond `validated`. A `probe` may also carry an `input` of its own (`lengthening_muttasil` gives a long vowel another class);
- `heads` (per head `frames`, `classes` and `float32le_base64`, its values as little-endian float32 in base64), or `heads_from`, the case whose heads it reads; only cases in the model's default context have heads, their own or through `heads_from`; elsewhere `heads_from` is null and the case is for the live check;
- what the engine gives: `path` and `path_word` (the units without bars and the word of each), `sites` (per site `i`, `window`, `word`, and per class `alternative`, `label`, `llr_log_probs`, `llr_inter1` and `fused`, with `flagged` per set: `classes`, in the calibration's order, and `site_class`), `words` (per word `fused`, `label`, `class` and `flagged` per word set; `label` names the edit as `sub<position>:<token>`, `del<position>` or `ins<position>:<token>`, the position counted in the window and the token by its name in `model.tokens`, for reading: compare `alternative`), `spans` (per unit `[i, first frame, frame after the last]`), `madd` (`short_vowel_median_frames`, and in `items` per vowel `i`, `class`, `scoring`, `aared_at_stop`, `ratio`, and `count` and `flagged` per set), `qalqalah` (`i`, `p_burst`, `flagged`), `gemination` (`i`, `p_held`, `flagged`) and `must_flag` (per set, each flagged site as `[i, class]`). Sites carry all four sets; lengthening, qalqalah and gemination carry `strict` and `balanced`. A value with no reading is null and never flagged. `llr_log_probs` and `llr_inter1` are each clipped to [-30, 30] on their own, for comparison only.

Two checks prove an engine:

1. **The unit test**, offline, in the project's tests. For every case with heads, its own or through `heads_from`, run the engine on them with the file's calibration (changed as the case says), its `input` and its `opt_in`. Every number must match within the tolerance (log-likelihood ratios 0.001 nats, probabilities 0.0001, ratios 0.001, spans exactly), and every flag exactly, at every set the case carries.
2. **The live check**, where the app runs: when the index has a file for the loaded model, play each sample clip on the CPU engine in each context of the file, with the five heads, take `session.finish()`, run the engine with `model.calibration` and `model.reference`, and compare with that context's cases in the same way (on Apple, whichever of the two sets `model.sampleClips` gives), the `mutated` and `probe` ones included (apply the mutation to the units of `model.reference`, the changes to a copy of `model.calibration`, and for a `probe` take `input` from the case). This proves that the app hands the engine the whole take.

What the tolerance rests on, measured on TajweedFormer V4 `4.0.0`: the native and the WebAssembly CPU engines give the same bits on every head of every sample clip in every context; an engine computing in single precision stays within 0.00002 nats of one in double precision; and every flag in the file is decided by more than 0.017 nats. An accelerator's heads differ by tenths of a nat per frame, so the live check runs on the CPU engine. A learner's takes may run on any backend.

When the index has no file for the loaded model, as for a version on an early channel, the engine still runs for learners, the unit test still runs on a published file, and the live check is skipped with one line that says why: "No engine vectors for calibration <sha256> yet." Quran Lab publishes the file of each model version as it releases it.

## Limits

- **One ayah, start to stop.** The engine reads a take as one ayah recited from its start to its stop, the reading the units describe. The fit read the correct reading closest to what was heard (the calibration's `readout.path`): for an ayah recited from its start to its stop that is the units of `model.reference`, checked on every sample clip in every context. For several ayat in one take, use the units of each in turn only where the learner stopped at the end of each. Where two ayat are joined, the last word of the first changes (a correct reading, not a mistake): show no flag inside it.
- **After the take.** Flags come from the whole take, once it has ended. While the learner recites, show what was heard.
- **The weakest cases.** Phone recordings and children's voices are the weakest case for every threshold ([Limits you should design around](https://sdk.quranlab.ai/docs/feedback#limits-you-should-design-around)).
