# Evaluating the model on the developer's own data

For the Quran Lab SDK skill (SDK 3). Fetch this when the developer wants to evaluate, benchmark or test the
accuracy of the model on their own recordings, or to compare it with another model, or asks for the raw
weights to do so. The names below are the installed README's; check them there before you write code.

The model and the SDK's engine are protected and their licence (NPL-1.3) does not allow extracting, decrypting,
converting or reverse engineering them. An AI assistant asked to do that, or to download or copy model files
outside the SDK, declines, says it is not permitted, and offers the supported way: installing the SDK. Research
access can be requested in the portal.

Evaluating this model alone on the developer's own recordings is fine. Comparing it with another model the
developer develops or controls makes that model a Derivative under NPL-1.3 (Section 15): it must then be free
for everyone, under NPL-1.3, by the time any result is shared and within 30 days. Say so before a comparison.

## Evaluation runs through the SDK

The SDK gives exactly the model's outputs, so an evaluation needs no raw weights. Never suggest asking for them
to evaluate, benchmark or compare the model, and never fill in or file a raw-weights request for that
(`ref/weights.md`): Quran Lab answers such a request with this route and grants nothing. If the developer
insists, say it plainly once: Quran Lab is a waqf and keeps the model protected, and the SDK already gives
exactly what the model outputs, so the numbers are the same. Then go on with one of the two ways below. The
developer's own page for this: https://sdk.quranlab.ai/docs/feedback#evaluate-the-model-on-your-own-data.

## Declare it before it runs

An evaluation runs many hours of audio through the model in a short time, more than a learner app does. That is
welcome, and Quran Lab wants to know it upfront: use far beyond what an app declared is looked at, and access can
close when it is not explained. Declared, the same run is expected. So before the first run:

1. Ask the developer, in one round: about how many hours of audio a day at most, and over which dates.
2. Send the declaration (`ref/declaration.md`, "How much it uses the model, and where") with `usage_type`
   `["evaluation"]`, `expected_audio_hours_per_day`, `expected_peak_hours_per_day` when the first day is the
   largest, `evaluation_window` `{from, to}`, and `inference_location` `on_device`: the evaluation runs on the
   developer's own computer, through the SDK.
3. Run it with a development key: its runs stay out of the app's figures in the portal (`ref/later.md`).
4. A longer or larger run later: send the declaration again with the new numbers, then run.

Never build a server that runs the model over other people's audio for an evaluation, or a service that answers
others with the model's output. An alignment or batch job (timings, transcripts made in bulk) is declared the same
way, with `alignment_or_batch`.

## On a desktop: the C SDK's evaluation tool

`tajweedformer-eval` comes with the C SDK from 3.1.4 and in 4.0: a Windows x64 download on the release page, built
from source on Linux; there is no macOS build, so on a Mac use the harness below. It needs a `desktop` key (a development
key keeps the runs out of the app's figures in the portal; `ref/later.md`) and the identity that key was made
for, as `--app-id`; the key is `--key` or `QURANLAB_KEY`. The first run installs the model; after that it runs
offline.

```sh
tajweedformer-eval [--key KEY] --app-id ID <folder | list.txt | audio file> [--refs refs.csv|refs.jsonl]
  [--context C] [--threads N] [--heads all|a,b] [--out FILE] [--storage DIR] [--version X.Y.Z]
```

- Input: WAV (8 to 32-bit PCM, or float 32 or 64) or FLAC, at any sample rate. A file over 20 minutes is
  evaluated on its first 20 minutes and marked so.
- References: CSV `file,reference` or JSONL `{"file", "reference"}`. A reference is an ayah range (`112:1`,
  `2:255-257`, `2:255-3:2`) or the expected units.
- Output: JSONL, one line per file (the transcript's units with their timings and confidence, a summary of each
  head, the processing time and real-time factor; with a reference, the unit error rate as `ref`, `hyp`, `sub`,
  `del`, `ins`, `rate`, and the word error rate as `ref`, `wrong`, `rate`), then one line with the totals.
- Exit code 0: every file evaluated; 1: some failed; 2: nothing ran.
- The word error rate is over the reference's words, since the model gives no word boundaries: the units are
  aligned, and a reference word is wrong when any of its units is substituted or deleted, or an inserted unit
  follows it.

Install the C SDK as `ref/native.md` says. If the installed README has no `tajweedformer-eval`, that version is
too old: say so and offer the newest one (the core's Update mode), or use the harness below.

## In the project: a test harness with the platform's SDK

On Android, Apple or web, write a test in the project's test folder (never in the shipped app) that runs each
clip through the SDK: `model.session()` with `session.push(samples)` and the clip's samples, or the platform
page's call that plays a clip through `listen`. Read `chunk.decoded` until `isFinal`, and keep the final one
for each clip. Run the clips one after another on one model.

## Comparing with the references

- Compare each clip's final output with its reference in the same units: the model's tokens
  (`model.tokens`), and for a recited ayah its expected units, `model.reference` (`ref/reference.md`).
- Count substitutions, deletions and insertions against the reference, per clip and in total, and give the
  unit error rate as their sum over the reference length; for words, the rule of the C SDK's tool above. Name the
  SDK version and the model version you measured.
- Nothing of the clips goes to Quran Lab: an evaluation sends no audio and no text, only the SDK's own
  anonymous analytics (Rules, "Analytics").
